import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'
import type { Item, Mention, Screen, Selection, Snapshot, Task, Timer } from '../types'
import { client, listRef, moment, Problem, Refused, taskRef } from './api'

// Claude validates every engine call statically. Keep the engine parameter
// at this boundary and hand the controller only the operations it needs.
export function services($: EngineInterface, token: string) {
  return {
    api: client($, token),
    get: (k: string) => $.store.get(k),
    set: (k: string, v: unknown) => $.store.set(k, v),
    remove: (k: string) => $.store.delete(k),
    versioned: (k: string) => $.store.get(k, { isVersioned: true }),
    acquire: (k: string, until: number, ifVersion: number) => $.store.set(k, until, { ifVersion }),
    release: (k: string, ifVersion: number) => $.store.delete(k, { ifVersion }),
    now: () => $.clock.now(),
    publish: (value: Screen) => update($, screen, () => value),
    ask: (question: string) => $.ui.ask(question, { header: 'ClickUp', options: ['Add to ClickUp', 'Cancel'] }),
    invalidate: () => $.ui.invalidate('ui.render'),
  }
}
type Host = ReturnType<typeof services>
type Api = ReturnType<typeof client>
type Work = (io: Host, api: Api) => Promise<void>
const minute = 60_000
const blank = (): Screen => ({
  busy: '', error: '', note: '', muted: false, teams: [], team: null, status: null, selected: null,
  recent: [], assigned: null, list: null, checks: [], detail: null, mentionPage: 0, query: '', tab: 'tasks',
  open: null, subs: {}, all: false, picker: null,
})
export function view($: EngineInterface) { return read($, screen) }
const screen = atom({ plugin: 'clickup-timer', key: 'screen' } as const, blank(), { shape: 'screen-3' })
export function unique(tasks: (Task | null | undefined)[]) {
  const seen = new Set<string>()
  return tasks.filter((t): t is Task => {
    if (!t || seen.has(t.id)) return false
    seen.add(t.id)
    return true
  })
}
const same = (a: Timer, b: Timer) => a.id === b.id && a.start === b.start && a.task?.id === b.task?.id
const why = (err: Refused) => err.message + (err.reason ? ' ClickUp\'s stated reason: "' + err.reason + '"' : '')
// A native ID mixes digits in 6+ characters. A custom ID looks like DEV-123.
export const isRef = (q: string) => /^https?:/i.test(q) || /^[a-z0-9]+-\d+$/i.test(q) || /^(?=.*\d)[a-z0-9]{6,12}$/i.test(q)
const conflict = () => new Problem('Another session changed the timer or task. Refresh to see its latest state.')

// The mod host instantiates register once per session. Only small, explicit
// projections cross sessions through $.store. The credential stays in the closure.
export function tracker(token: string, cwd: string) {
  let user = ''
  let s = blank()
  let busy = false
  let first = true
  let pendingPrompt = false
  let pendingPane = false
  let ready = false
  let lastAttempt = -Infinity
  const team = () => {
    if (!s.team) throw new Problem('Choose a workspace first.')
    return s.team.id
  }
  const key = (part: string) => 'cu:' + user + ':' + team() + ':' + part
  const folder = () => key('folder:' + cwd)
  const publish = async (io: Host) => { await io.publish({ ...s }) }

  async function run(io: Host, title: string, work: Work, background = false): Promise<void> {
    if (busy || !token) return
    busy = true
    try {
      s.busy = title
      if (!background) s.note = s.error = ''
      await publish(io)
      if (!/^pk_[^\s]+$/.test(token)) throw new Problem('Check your personal token in the plugin settings.')
      await work(io, io.api)
    } catch (err) {
      s.error = err instanceof Problem ? err.message : 'Unable to sync. Refresh to check ClickUp.'
    } finally {
      s.busy = ''
      await publish(io).catch(() => {})
      busy = false
    }
    if (pendingPrompt && ready) {
      pendingPrompt = false
      await prompt(io)
    }
    if (pendingPane && ready) {
      pendingPane = false
      if (!s.error) await run(io, 'Loading tasks…', loadPane)
    }
  }

  // A versioned lease serializes sessions. Older hosts only offer a plain
  // store. Confirm ownership on acquisition AND before each write there.
  async function locked(io: Host, work: (check: () => Promise<void>) => Promise<void>) {
    const lock = 'cu:' + user + ':lock'
    const old = await io.versioned(lock)
    const modern = typeof old?.version === 'number'
    const now = await io.now()
    if (Number(modern ? old.value : await io.get(lock)) > now) throw conflict()
    const until = now + minute + Math.random()
    const lease = modern ? await io.acquire(lock, until, old.version) : null
    if (modern && !lease?.isSet) throw conflict()
    if (!modern) await io.set(lock, until)
    const check = async () => {
      if (await io.now() >= until || await io.get(lock) !== until) throw conflict()
    }
    try {
      if (!modern) await check()
      await work(check)
    } finally {
      if (lease) await io.release(lock, lease.version)
      else if (await io.get(lock) === until) await io.remove(lock)
    }
  }

  async function saved(io: Host) {
    return (await io.get(folder()) as Selection | undefined) ?? null
  }
  async function remember(io: Host, task: Task, auto = false) {
    s.selected = { task, auto }
    await io.set(folder(), s.selected)
    const prior = await io.get(key('recent')) as Task[] | undefined
    s.recent = unique([task, ...(prior ?? [])]).slice(0, 8)
    await io.set(key('recent'), s.recent)
    s.muted = false
  }
  async function record(io: Host, timer: Timer | null) {
    s.status = { at: await io.now(), timer }
    await io.set(key('current'), s.status)
  }
  async function current(io: Host, api: Api) {
    s.status = null
    const timer = await api.current(team()).catch(async err => {
      await io.remove(key('current'))
      throw err
    })
    await record(io, timer)
    return timer
  }

  async function cached<T>(io: Host, name: string, ttl: number, fetch: () => Promise<T>) {
    const now = await io.now()
    const old = await io.get(name) as { at: number; data: T } | undefined
    if (old && now >= old.at && now - old.at < ttl) return old.data
    const data = await fetch()
    await io.set(name, { at: now, data })
    return data
  }
  async function connect(io: Host, api: Api, refresh = false) {
    if (!user) user = await api.user()
    if (!s.teams.length || (refresh && !s.team)) {
      const teams = await cached(io, 'cu:' + user + ':teams', refresh ? 0 : 720 * minute, api.teams)
      const wanted = await io.get('cu:' + user + ':team')
      const found = teams.length === 1 ? teams[0] : teams.find(t => t.id === wanted)
      if (s.team?.id !== found?.id) s = { ...blank(), busy: s.busy, muted: s.muted }
      s.teams = teams
      s.team = found ?? null
      if (!teams.length) throw new Problem('No accessible workspace found.')
    }
    if (!s.team) return
    s.selected = await saved(io)
    s.recent = (await io.get(key('recent')) as Task[] | undefined) ?? []
    s.checks = (await io.get(key('mentions')) as Mention[] | undefined) ?? []
    s.list ??= (await io.get(key('list:' + cwd)) as Item | undefined) ?? s.selected?.task.list ?? null
    const shared = await io.get(key('current')) as Snapshot | undefined
    const now = await io.now()
    if (!refresh && shared && now >= shared.at && now - shared.at < 30_000) s.status = shared
    else await locked(io, async () => { await current(io, api) })
  }

  async function loadPane(io: Host, api: Api, refresh = false) {
    await connect(io, api, refresh)
    if (!s.team) return
    await publish(io)
    s.assigned = await cached(io, key('assigned'), refresh ? 0 : 5 * minute, () => api.assigned(team(), user))
    if (refresh && s.open) await expand(api, s.open)
  }

  async function expand(api: Api, task: Task) {
    const { parent, subs } = await api.subtasks(team(), task.id)
    s.subs = { ...s.subs, [parent.id]: subs }
    s.open = parent
  }

  async function choose(io: Host, task: Task) {
    await locked(io, async () => {
      const old = await saved(io)
      await remember(io, task, old?.task.id === task.id && old.auto)
    })
    s.list ??= task.list
    if (s.detail?.task.id !== task.id) s.detail = null
    s.note = s.status?.timer ? 'Selection saved. The running timer is unchanged.' : ''
    s.tab = 'tasks'
  }

  // Start never calls stop. Only an explicit press against the same entry
  // may stop it, even if ClickUp shows a different entry on the same task.
  async function start(io: Host, api: Api, task: Task, check: () => Promise<void>) {
    const active = await current(io, api)
    if (active) {
      if (active.task?.id !== task.id) throw new Problem('Another timer is running. Stop it explicitly before switching.')
      return
    }
    s.status = null
    try {
      await check()
      const result = await api.start(team(), task.id)
      if (!result || result.task?.id !== task.id) throw conflict()
      await record(io, result)
    } catch {
      await io.remove(key('current'))
      throw new Problem('Start unconfirmed. Refresh before trying again.')
    }
  }
  const resume = (expected: Task, automatic = false): Work => async (io, api) => locked(io, async check => {
    const pick = await saved(io)
    if (!pick || pick.task.id !== expected.id || (automatic && !pick.auto)) throw conflict()
    if (automatic) {
      const verified = await api.lookup(team(), expected.id)
      if (!verified.open) throw new Problem('Could not confirm an open task here. Auto-start skipped.')
    }
    s.muted = false
    await start(io, api, expected, check)
  })
  const begin = (task: Task): Work => async (io, api) => {
    await choose(io, task)
    await resume(task)(io, api)
  }
  const stop = (expected: Timer): Work => async (io, api) => locked(io, async check => {
    const active = await current(io, api)
    if (!active || !same(expected, active)) throw conflict()
    const pick = await saved(io)
    if (pick?.auto && pick.task.id === active.task?.id) await remember(io, pick.task)
    s.status = null
    try {
      await check()
      await api.stop(team(), active)
      await record(io, null)
    } catch {
      await io.remove(key('current'))
      throw new Problem('Stop unconfirmed. Refresh before trying again.')
    }
    if (!pick && active.task) await remember(io, active.task)
    first = false
  })

  const titled = (title: string) => {
    const name = title.trim()
    if (!name || name.length > 256 || /pk_\S{6,}/i.test(name)) throw new Problem('Enter a short task title without credentials.')
    return name
  }
  const addSub = (parent: Task, title: string): Work => async (io, api) => {
    const name = titled(title)
    const list = parent.list
    if (!list) throw new Problem('The list of this task is unknown. Add the subtask in ClickUp.')
    await locked(io, async check => {
      await check()
      let made: Task
      try { made = await api.create(team(), list, name, user, { parent: parent.id }) }
      catch (err) {
        if (err instanceof Refused) throw new Problem('Subtask not created. ' + err.message)
        throw new Problem('Creation unconfirmed. Refresh before submitting again.')
      }
      made = { ...made, parent: { id: parent.id, name: parent.name } }
      s.subs = { ...s.subs, [parent.id]: [...(s.subs[parent.id] ?? []), made] }
      s.note = 'Added ' + made.name + '.'
      await io.remove(key('assigned'))
    })
  }
  const create = (list: Item, title: string): Work => async (io, api) => {
    const name = titled(title)
    await locked(io, async check => {
      if (s.list?.id !== list.id || await current(io, api)) throw new Problem('Check the list and stop any running timer first. Nothing created.')
      let made: Task
      await check()
      try { made = await api.create(team(), list, name, user) }
      catch { throw new Problem('Creation unconfirmed. Check the list before submitting again.') }
      s.tab = 'tasks'
      s.query = ''
      s.note = 'Created ' + made.name + '.'
      await remember(io, made)
      if (s.assigned) s.assigned = unique([made, ...s.assigned]).slice(0, 100)
      await io.remove(key('assigned'))
      // Creation takes time. Check again in case the user started elsewhere.
      await start(io, api, made, check)
    })
  }

  async function inspect(io: Host, api: Api, ref: string, select: boolean) {
    const detail = await api.lookup(team(), taskRef(ref, team()))
    if (select) await choose(io, detail.task)
    s.detail = { task: { id: detail.task.id, name: detail.task.name }, missing: detail.missing }
  }
  // One box: a link or ID selects that task, anything else filters.
  const search = (text: string): Work => async (io, api) => {
    const q = text.trim().slice(0, 256)
    if (/pk_\S{6,}/i.test(q)) throw new Problem('Use a task title, link or ID here.')
    s.query = q
    if (!isRef(q)) return
    await publish(io)
    await inspect(io, api, q, true)
    s.query = ''
  }
  async function setList(io: Host, list: Item) {
    await io.set(key('list:' + cwd), list)
    s.list = list
    s.picker = null
  }
  const togglePicker: Work = async (io, api) => {
    if (s.picker) { s.picker = null; return }
    const spaces = await cached(io, key('spaces'), 10 * minute, () => api.spaces(team()))
    s.picker = { spaces, space: 'mine', folder: '', folders: [], lists: [], inFolder: [] }
  }
  // Spaces load one at a time, so a large workspace never costs a crawl.
  const openSpace = (space: string): Work => async (io, api) => {
    if (!s.picker) return
    const closed = { ...s.picker, space: '', folder: '', folders: [], lists: [], inFolder: [] }
    if (space === s.picker.space) { s.picker = closed; return }
    const found = space === 'mine' ? { folders: [], lists: [] } : await cached(io, key('space:' + space), 10 * minute,
      () => space === 'shared' ? api.shared(team()) : api.lists(space))
    s.picker = { ...closed, space, ...found }
  }
  const openFolder = (folder: string): Work => async (io, api) => {
    if (!s.picker) return
    if (s.picker.folder === folder) { s.picker = { ...s.picker, folder: '', inFolder: [] }; return }
    const inFolder = await cached(io, key('in:' + folder), 10 * minute, () => api.folderLists(folder))
    s.picker = { ...s.picker, folder, inFolder }
  }
  async function mentions(io: Host, api: Api, source: 'selected' | 'recent' | 'list' | 'watched') {
    const now = await io.now()
    const list = s.list
    let candidates: Task[]
    if (source === 'list' || source === 'watched') {
      if (!list) throw new Problem('Choose a list first.')
      // Keep only the last page for each mode, regardless of how many lists are used.
      const name = key('page:' + source)
      const page = await io.get(name) as { id: string; at: number; tasks: Task[] } | undefined
      if (page?.id === list.id && now - page.at < 5 * minute) candidates = page.tasks
      else {
        candidates = await api.inList(team(), list, source === 'watched' ? user : undefined)
        await io.set(name, { id: list.id, at: now, tasks: candidates })
      }
    } else if (source === 'selected') candidates = unique([s.selected?.task])
    else candidates = unique([s.status?.timer?.task, s.selected?.task, ...s.recent, ...(s.assigned ?? [])])
    const previous = (await io.get(key('mentions')) as Mention[] | undefined) ?? []
    const fresh = new Set(previous.filter(c => now - c.at < 10 * minute).map(c => c.task.id))
    const pool = unique(candidates)
    const unchecked = pool.filter(task => source === 'selected' || !fresh.has(task.id))
    const targets = unchecked.slice(0, 4)
    const checked: Mention[] = []
    try {
      for (const task of targets) {
        checked.push({ task, at: now, hit: await api.tagged(task.id, user) })
      }
    } finally {
      const rest = previous.filter(c => !checked.some(n => n.task.id === c.task.id))
      s.mentionPage = 0
      s.checks = [...checked, ...rest].slice(0, 300)
      await io.set(key('mentions'), s.checks)
      const left = unchecked.length - checked.length
      s.note = !pool.length ? 'No matching tasks in this list.' :
        'Checked ' + (pool.length - left) + ' of ' + pool.length + ' · ' +
        (left ? left + ' remaining. Press again for the next 4.' : 'Recent checks cached for 10 min.')
    }
  }

  async function findList(io: Host, api: Api, wanted: string): Promise<Item> {
    if (!wanted) {
      if (s.list) return s.list
    } else if (/^\d+$/.test(wanted) || wanted.startsWith('https://')) {
      return api.list(team(), listRef(wanted, team()))
    }
    s.assigned ??= await cached(io, key('assigned'), 5 * minute, () => api.assigned(team(), user))
    const known = new Map([s.list, ...unique([s.selected?.task, ...s.recent, ...s.assigned]).map(t => t.list)]
      .flatMap(l => l ? [[l.id, l] as const] : []))
    const hits = [...known.values()].filter(l => l.name.toLowerCase() === wanted.toLowerCase())
    if (hits.length === 1) return hits[0]!
    const names = [...known.values()].slice(0, 25).map(l => l.name + ' (' + l.id + ')').join(', ')
    throw new Problem((!wanted ? 'Ask which list to use.' : hits.length ? 'Several lists have that name. Ask which one.' :
      'List not found by name. Ask for its link or ID.') + (names ? ' Known lists: ' + names : ''))
  }

  // Called by Claude from chat. Everything is checked with reads first, then
  // the person approves the exact entry. Nothing is written before that.
  async function logTask(io: Host, input: Record<string, unknown>): Promise<string> {
    const text = (name: string, max: number) => {
      const v = input[name]
      if (v == null) return ''
      if (typeof v !== 'string' || v.trim().length > max) throw new Problem('Shorten or correct the ' + name + '.')
      if (/pk_\S{6,}/i.test(v)) throw new Problem('Remove the credential from the ' + name + '.')
      return v.trim()
    }
    const title = text('title', 256).replace(/\s+/g, ' ')
    const ref = text('task', 300)
    const details = text('description', 5000)
    const note = text('note', 1000)
    const wantedStatus = text('status', 100)
    const billable = input.billable === true
    if (!title === !ref) throw new Problem('Give either a title for a new task or an existing task, not both.')
    if (ref && (details || wantedStatus || input.list)) throw new Problem('List, description and status only apply to a new task.')
    const start = moment(input.start, 'start')
    const end = moment(input.end, 'end')
    if (end.at <= start.at) throw new Problem('The end must be after the start.')
    if (end.at - start.at > 1440 * minute) throw new Problem('One entry can cover 24 hours at most. Log each day separately.')
    if (end.at > await io.now()) throw new Problem('The end is in the future. Only completed work can be logged.')

    if (!s.team) await run(io, 'Connecting…', connect)
    if (!s.team) throw new Problem(s.error || 'Open /clickup and choose a workspace first, then try again.')
    const { api } = io
    const workspace = s.team
    const owner = user
    const existing = ref ? (await api.lookup(workspace.id, taskRef(ref, workspace.id))).task : null
    const list = existing ? existing.list : await findList(io, api, text('list', 300))
    let status = ''
    if (wantedStatus && list) {
      const names = await api.statuses(list.id)
      status = names.find(n => n.toLowerCase() === wantedStatus.toLowerCase()) ?? ''
      if (!status) throw new Problem('That status is not in this list. Available: ' + names.join(', '))
    }

    const minutes = Math.round((end.at - start.at) / minute)
    const length = Math.floor(minutes / 60) + 'h ' + String(minutes % 60).padStart(2, '0') + 'm'
    const when = start.day + ' ' + start.time + ' → ' + (end.day === start.day ? '' : end.day + ' ') + end.time +
      ' (' + length + ', UTC' + start.zone + (end.zone === start.zone ? '' : ' to UTC' + end.zone) + ')'
    const summary = [
      existing ? 'Task: ' + existing.name + ' (existing)' : 'New task: ' + title,
      'Workspace: ' + workspace.name + (list ? ' · List: ' + list.name : ''),
      'Time: ' + when,
      ...(existing ? [] : ['Start and due dates: same as the time above']),
      ...(status ? ['Status: ' + status] : []),
      ...(details ? ['Description: ' + details] : []),
      ...(note ? ['Time entry note: ' + note] : []),
      'Billable: ' + (billable ? 'yes' : 'not set (ClickUp default)'),
    ]
    const answer = await io.ask(summary.join('\n') + '\n\nAdd this to ClickUp?').catch(() => 'Cancel')
    if (answer !== 'Add to ClickUp') {
      return 'Nothing was added to ClickUp. ' + (answer === 'Cancel' ? 'The user cancelled.' : 'The user answered: ' + answer)
    }

    let target = existing
    if (!target) {
      try {
        target = await api.create(workspace.id, list!, title, owner, {
          start_date: start.at, start_date_time: true, due_date: end.at, due_date_time: true,
          ...(details ? { markdown_content: details } : {}), ...(status ? { status } : {}),
        })
      } catch (err) {
        if (err instanceof Refused) throw new Problem('ClickUp refused to create the task. Nothing was added. ' + why(err))
        throw new Problem('Task creation unconfirmed and no time logged. Have the user check the list before trying again.')
      }
    }
    const url = 'https://app.clickup.com/t/' + target.id
    await io.remove('cu:' + owner + ':' + workspace.id + ':assigned').catch(() => {})
    try {
      await api.log(workspace.id, { task: target.id, start: start.at, end: end.at, note, billable })
    } catch (err) {
      const metered = err instanceof Refused && /advanced time tracking/i.test(err.reason) && (note || billable)
      throw new Problem((existing ? '' : 'The task was created: ' + url + '. Do not create it again. ') +
        (err instanceof Refused ? 'ClickUp refused the time entry, so no time was saved. Once the cause is fixed, retry with this existing task. ' :
          'Its time entry is unconfirmed. Have the user check the timesheet, then retry with this existing task if it is missing. ') +
        (err instanceof Refused ? why(err) : err instanceof Problem ? err.message : '') +
        (metered ? ' Time entry notes and billable count toward this plan limit. Offer to log the same time on this task without them.' : ''))
    }
    return (existing ? 'Logged time on ' : 'Created and logged time on ') + target.name + ': ' + when + '. ' + url
  }

  async function prompt(io: Host): Promise<void> {
    if (s.muted) return
    if (!ready || busy) {
      pendingPrompt = first
      return
    }
    const initial = first
    first = false
    if (!s.team || !s.status) return
    const now = await io.now()
    if (initial && s.selected?.auto && !s.status.timer) {
      await run(io, 'Checking auto-start…', resume(s.selected.task, true))
    } else if (now - Math.max(s.status.at, lastAttempt) >= 3 * minute) {
      lastAttempt = now
      await run(io, '', async (io, api) => {
        await locked(io, async () => { await current(io, api) })
      }, true)
    }
  }

  return {
    prompt, logTask,
    show(io: Host) {
      if (busy || !ready) { pendingPane = true; return }
      return run(io, 'Loading tasks…', loadPane)
    },
    run, resume, begin, stop, create, addSub, search, togglePicker, openSpace, openFolder, choose, inspect, setList, mentions, loadPane,
    async tick(io: Host) {
      if (busy || !s.team || !s.status) return
      const latest = await io.get(key('current')) as Snapshot | undefined
      if (latest && latest.at > s.status.at) {
        s.status = latest
        s.selected = await saved(io)
        await publish(io)
      } else if (s.status.timer || !s.muted) io.invalidate()
    },
    init: (io: Host) => {
      ready = true
      return run(io, 'Connecting…', connect)
    },
    selectTeam: (t: Item): Work => async (io, api) => {
      await io.set('cu:' + user + ':team', t.id)
      s = { ...blank(), teams: s.teams, team: t, busy: s.busy }
      first = false
      await loadPane(io, api)
    },
    toggleOpen: (task: Task): Work => async (_, api) => {
      if (s.open?.id === task.id) s.open = null
      else await expand(api, task)
    },
    changeTeam: () => { s.team = null; s.status = null; first = false },
    edit: (patch: Partial<Pick<Screen, 'query' | 'tab' | 'muted' | 'mentionPage' | 'all'>>) => {
      Object.assign(s, patch)
      if (patch.tab) s.picker = null
      if (s.muted) first = false
    },
    listInput: async (io: Host, api: Api, text: string) => setList(io, await api.list(team(), listRef(text, team()))),
    toggle: (expected: Selection): Work => async io => locked(io, async () => {
      const old = await saved(io)
      if (old?.task.id !== expected.task.id || old.auto !== expected.auto) throw conflict()
      await remember(io, old.task, !old.auto)
      first = false
    }),
  }
}
