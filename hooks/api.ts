import type { EngineInterface } from 'claude-code'
import type { Item, Task, Timer } from '../types'

// Only these locally authored messages may reach the UI. Never forward a
// transport exception, a response body or request headers to a render hook.
export class Problem extends Error {}
// ClickUp answered with a refusal, so the write certainly did not happen.
// reason is ClickUp's own short text, redacted. Only the chat tool shows it.
export class Refused extends Problem {
  reason = ''
}
function reasonOf(text: string, token: string) {
  try {
    return label(row(JSON.parse(text)).err).replaceAll(token, '[redacted]').replace(/pk_\S+/gi, '[redacted]').slice(0, 200)
  } catch { return '' }
}

type Row = Record<string, unknown>
const invalid = () => new Problem('Unexpected ClickUp response. Refresh before trying again.')
function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid()
  return value as Row
}
function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw invalid()
  return value.map(row)
}
function id(value: unknown, numeric = false) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) throw invalid()
  const s = String(value)
  if (!(numeric ? /^\d{1,25}$/ : /^[a-zA-Z0-9_-]{1,80}$/).test(s)) throw invalid()
  return s
}
function label(value: unknown) {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 256) : ''
}
function item(value: unknown, numeric = true): Item {
  const obj = row(value)
  return { id: id(obj.id, numeric), name: label(obj.name) || String(obj.id) }
}
function task(value: unknown, team: string): Task {
  const t = row(value)
  if (t.team_id != null && String(t.team_id) !== team) throw new Problem('This task belongs to another workspace.')
  const status = typeof t.status === 'object' && t.status ? row(t.status) : { status: t.status }
  return {
    ...item(t, false),
    list: t.list ? item(t.list) : null,
    status: label(status.status),
    ...(t.parent ? { parent: { id: id(t.parent), name: '' } } : {}),
    ...(status.type === 'closed' || status.type === 'done' ? { done: true } : {}),
  }
}
export function timer(data: unknown, team: string): Timer | null {
  if (data === null) return null
  const entry = row(data)
  if (Object.keys(entry).length === 0) return null
  // Missing or malformed data must never be interpreted as permission to start.
  const start = Number(entry.start)
  if (!Number.isSafeInteger(start) || start <= 0 || (entry.duration != null && !(Number(entry.duration) < 0))) throw invalid()
  if (entry.wid != null && String(entry.wid) !== team) throw invalid()
  return { id: id(entry.id), start, task: entry.task ? task(entry.task, team) : null }
}

export function taskRef(text: string, team: string) {
  const s = text.trim()
  const link = /^https:\/\/app\.clickup\.com\/t\/(?:(\d+)\/)?([a-zA-Z0-9_-]+)\/?(?:[?#].*)?$/i.exec(s)
  if (link?.[1] && link[1] !== team) throw new Problem('Choose the workspace in that task link first.')
  const ref = link?.[2] ?? s
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(ref) || /^pk_/i.test(ref)) throw new Problem('Paste a ClickUp task link or task ID.')
  return ref
}

export function listRef(text: string, team: string) {
  const s = text.trim()
  const link = /^https:\/\/app\.clickup\.com\/(\d+)\/(?:v\/)?(?:li|l)\/(?:6-)?(\d+)(?:-[\w-]+)?\/?(?:[?#].*)?$/i.exec(s)
  if (link && link[1] !== team) throw new Problem('Choose the workspace in that list link first.')
  const ref = link?.[2] ?? s
  if (!/^\d{1,25}$/.test(ref)) throw new Problem('Paste a list link or numeric list ID.')
  return ref
}

// An explicit UTC offset is required, so a wall-clock time is never guessed.
export function moment(value: unknown, name: string) {
  const s = typeof value === 'string' ? value.trim() : ''
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?(Z|[+-]\d{2}:\d{2})$/.exec(s)
  const at = m ? Date.parse(m[1] + 'T' + m[2] + ':00' + m[3]) : NaN
  // Date.parse may roll 2026-02-30 over to March. Reject it instead.
  const day = m ? new Date(m[1] + 'T00:00:00Z') : null
  if (!m || !Number.isSafeInteger(at) || !day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== m[1]) {
    throw new Problem('Give the ' + name + ' as YYYY-MM-DDTHH:MM with a UTC offset, such as 2026-01-15T09:00+01:00.')
  }
  return { at, day: m[1]!, time: m[2]!, zone: m[3] === 'Z' ? '+00:00' : m[3]! }
}

export function hasTag(comments: unknown, user: string) {
  return rows(comments).some(c => Array.isArray(c.comment) && c.comment.some(part =>
    part?.type === 'tag' && String(part.user?.id) === user))
}

export function client($: EngineInterface, token: string) {
  async function call(path: string, body?: Row): Promise<Row> {
    const res = await $.http.fetch('https://api.clickup.com/api/v2' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: token, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'manual',
      timeoutMs: 7000,
    }).catch(() => { throw new Problem('ClickUp is unreachable. Refresh to check the result.') })
    if (!res.ok) {
      // The message carries ClickUp's short error code, never the body.
      const found = /"ECODE"\s*:\s*"([A-Z][A-Z_]{1,30}_?\d{1,5})"/.exec(res.text)?.[1]
      const code = found ? ' (ClickUp code ' + found + ')' : ''
      if (res.status === 400) {
        throw Object.assign(new Refused('ClickUp rejected the request details.' + code), { reason: reasonOf(res.text, token) })
      }
      if (res.status === 401) throw new Refused('Check your personal token in the plugin settings.' + code)
      if (res.status === 403) {
        throw Object.assign(new Refused('Access denied. Check workspace permissions and time tracking.' + code),
          { reason: reasonOf(res.text, token) })
      }
      if (res.status === 404) throw new Refused('Item unavailable. Check its ID and workspace.' + code)
      if (res.status === 429) throw new Refused('ClickUp rate limit reached. Wait a minute before refreshing.')
      throw new Problem('ClickUp request failed. Refresh before retrying.')
    }
    let json
    try { json = JSON.parse(res.text.replaceAll(token, '[redacted]')) } catch { throw invalid() }
    const result = row(json)
    if (result.err || result.ECODE) throw invalid()
    return result
  }

  const entries = (team: string) => '/team/' + id(team, true) + '/time_entries/'
  return {
    user: async () => id(row((await call('/user')).user).id, true),
    teams: async () => rows((await call('/team')).teams).map(t => item(t)),
    current: async (team: string) => timer((await call(entries(team) + 'current')).data, team),
    start: async (team: string, taskId: string) => timer((await call(entries(team) + 'start', { tid: id(taskId) })).data, team),
    async stop(team: string, expected: Timer) {
      const data = row((await call(entries(team) + 'stop', {})).data)
      if (id(data.id) !== expected.id || Number(data.duration) < 0) throw invalid()
    },
    async assigned(team: string, user: string) {
      const data = await call('/team/' + id(team, true) + '/task?assignees[]=' + id(user, true) +
        '&include_closed=false&subtasks=true&order_by=updated&page=0')
      return rows(data.tasks).slice(0, 100).map(t => task(t, team))
    },
    async list(team: string, listId: string) {
      const data = await call('/list/' + id(listId, true))
      if (data.team_id != null && String(data.team_id) !== team) throw new Problem('This list belongs to another workspace.')
      if (String(data.id) !== listId || data.archived) throw invalid()
      return item(data)
    },
    async spaces(team: string) {
      return rows((await call('/team/' + id(team, true) + '/space?archived=false')).spaces).map(s => item(s))
    },
    async lists(spaceId: string) {
      const space = '/space/' + id(spaceId, true)
      const folders = rows((await call(space + '/folder?archived=false')).folders)
      const loose = rows((await call(space + '/list?archived=false')).lists)
      return { folders: folders.map(f => item(f)), lists: loose.map(l => item(l)) }
    },
    // Folder responses do not reliably carry their lists, and shared ones never do.
    async folderLists(folderId: string) {
      return rows((await call('/folder/' + id(folderId, true) + '/list?archived=false')).lists).map(l => item(l))
    },
    // Lists and folders shared one by one, outside the spaces the user belongs to.
    async shared(team: string) {
      const data = row((await call('/team/' + id(team, true) + '/shared')).shared)
      return { folders: rows(data.folders ?? []).map(f => item(f)), lists: rows(data.lists ?? []).map(l => item(l)) }
    },
    async statuses(listId: string) {
      const data = await call('/list/' + id(listId, true))
      return Array.isArray(data.statuses) ? rows(data.statuses).map(s => label(s.status)).filter(Boolean) : []
    },
    // A completed entry for the token's own user. It never touches a running timer.
    async log(team: string, entry: { task: string; start: number; end: number; note: string; billable: boolean }) {
      await call(entries(team).slice(0, -1), {
        tid: id(entry.task), start: entry.start, duration: entry.end - entry.start,
        // Marking time billable depends on the plan. Send it only when asked for.
        ...(entry.billable ? { billable: true } : {}), ...(entry.note ? { description: entry.note } : {}),
      })
    },
    async inList(team: string, list: Item, watcher?: string) {
      const filter = watcher ? '&watchers[]=' + id(watcher, true) : ''
      const data = await call('/list/' + id(list.id, true) + '/task?include_closed=false&subtasks=true&order_by=updated&page=0' + filter)
      return rows(data.tasks).slice(0, 100).map(t => task(t, team))
    },
    async tagged(taskId: string, user: string) {
      return hasTag((await call('/task/' + id(taskId) + '/comment')).comments, user)
    },
    async lookup(team: string, ref: string) {
      const custom = /^[a-zA-Z0-9_]+-\d+$/.test(ref)
      const data = await call('/task/' + id(ref) + '?include_markdown_description=true' +
        (custom ? '&custom_task_ids=true&team_id=' + id(team, true) : ''))
      const found = task(data, team)
      if (!custom && found.id !== ref) throw invalid()
      const description = String(data.markdown_description || data.description || '').trim()
      const image = (Array.isArray(data.attachments) && data.attachments.some(a =>
        /^(png|jpe?g|webp|gif|svg|heic|avif)$/i.test(a?.extension) || /^image\//.test(a?.mimetype))) || /!\[[^\]]*\]\(/.test(description)
      const missing = [...(description.length < 30 ? ['a description'] : []), ...(image ? [] : ['images'])]
      const type = data.status && typeof data.status === 'object' ? row(data.status).type : ''
      const open = String(data.team_id) === team && !data.archived && (type === 'open' || type === 'custom')
      return { task: found, missing, open }
    },
    async subtasks(team: string, parentId: string) {
      const data = await call('/task/' + id(parentId) + '?include_subtasks=true')
      const parent = task(data, team)
      if (parent.id !== parentId) throw invalid()
      // Subtasks carry no list of their own in this response.
      const subs = rows(data.subtasks ?? []).slice(0, 100).map(t => {
        const sub = task(t, team)
        return { ...sub, list: sub.list ?? parent.list, parent: { id: sub.parent?.id ?? parent.id, name: sub.parent && sub.parent.id !== parent.id ? '' : parent.name } }
      })
      return { parent, subs }
    },
    async create(team: string, list: Item, name: string, user: string, extra: Row = {}) {
      const assignee = Number(id(user, true))
      if (!Number.isSafeInteger(assignee)) throw invalid()
      const made = task(await call('/list/' + id(list.id, true) + '/task', { name, assignees: [assignee], ...extra }), team)
      if (made.list && made.list.id !== list.id) throw invalid()
      return { ...made, list }
    },
  }
}
