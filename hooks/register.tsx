import type { EngineInterface, Register } from 'claude-code'
import type { Item, Screen, Task } from '../types'
import { Problem } from './api'
import { isRef, view, services, tracker, unique } from './tracker'

type Work = Parameters<ReturnType<typeof tracker>['run']>[2]
const clip = (s: string, n = 42) => s.length > n ? s.slice(0, n - 1) + '…' : s
const link = (t: { id: string }) => 'https://app.clickup.com/t/' + t.id
function elapsed(start: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - start) / 60_000))
  return Math.floor(minutes / 60) + 'h ' + String(minutes % 60).padStart(2, '0') + 'm'
}
function heading(s: Screen, now: number) {
  if (!s.team && s.teams.length) return 'Choose a workspace'
  if (!s.status) return s.busy || 'Timer unknown · Refresh'
  const cur = s.status.timer
  const stale = now - s.status.at >= 5 * 60_000 ? ' · Check status' : ''
  if (cur) return '● ' + elapsed(cur.start, now) + '  ' + clip(cur.task?.name || 'Untitled timer', 34) + stale
  if (s.muted) return 'ClickUp reminders paused'
  const pick = s.selected
  return '○ No timer' + (pick ? ' · ' + clip(pick.task.name, 32) + (pick.auto ? ' · Auto' : '') : '') + stale
}

function activate($: EngineInterface) {
  if (!token || attached) return
  attached = true
  const io = services($, token)
  $.clock.after(0, () => model.init(io))
  $.clock.every(60_000, () => model.tick(io).catch(() => {}))
}

async function open($: EngineInterface) {
  activate($)
  await $.ui.open({ id: 'clickup', title: 'ClickUp', columns: 48, focus: true })
  if (token) await model.show(services($, token))
}

let token = ''
let model = tracker('', '')
let attached = false
let cwd = ''
export const register: Register = (on, options) => {
  token = typeof options.apiToken === 'string' ? options.apiToken.trim() : ''
  on('session.start', async ($, e, next) => {
    cwd = e.cwd
    model = tracker(token, cwd)
    attached = false
    await $.command.register({ name: 'clickup', description: 'Pick a task, check @mentions or manage the ClickUp timer' })
    if (e.surface && token) await $.tool.register({
      name: 'log_task',
      title: 'Log task in ClickUp',
      description: 'Record completed work in the user\'s ClickUp timesheet. Creates a new task assigned to the user (give title) or uses an existing one (give task), ' +
        'then adds a time entry with the given start and end. Use it when the user asks in chat to add or log a task they worked on, including on past days. ' +
        'One call per task and time range. Never invent a date, a time or a list: ask the user for whatever they did not say. ' +
        'Resolve relative dates such as "last Tuesday" from today\'s date, and use the UTC offset of the user\'s computer, checking it if unknown. ' +
        'The user approves the exact entry in a dialog before anything is written, so do not ask for a separate confirmation. ' +
        'If a result says something is unconfirmed, do not retry until the user has checked ClickUp.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['start', 'end'],
        properties: {
          title: { type: 'string', description: 'Title of the new task. Leave out when task is given.' },
          task: { type: 'string', description: 'Link or ID of an existing task. Leave out when title is given.' },
          list: { type: 'string', description: 'For a new task: list link, numeric ID or exact name. Left out, the list chosen in the ClickUp pane is used.' },
          start: { type: 'string', description: 'When the work started, with UTC offset: 2026-01-15T09:00+01:00' },
          end: { type: 'string', description: 'When the work ended, same format. Not in the future, at most 24 hours after start.' },
          description: { type: 'string', description: 'For a new task: its description, in Markdown.' },
          status: { type: 'string', description: 'For a new task: a status of the list, such as its done status for finished work. Only if the user said so.' },
          note: { type: 'string', description: 'Description on the time entry itself. Uses up a small ClickUp plan allowance, so leave it out unless the user asks for a note on the time entry. Put details of the work in description instead.' },
          billable: { type: 'boolean', description: 'True only if the user said the time is billable. Uses the same plan allowance as note. Otherwise leave out.' },
        },
      },
      isDeferred: false,
    })
    if (e.surface) activate($)
    return next(e)
  })
  on('session.attach', ($, e, next) => {
    activate($)
    return next(e)
  })
  on('command.run', { command: 'clickup' }, async $ => {
    await open($)
    return { text: 'ClickUp pane opened.' }
  })
  on('tool.run', { tool: 'mcp__clickup-timer__log_task' }, async ($, e) => {
    if (!attached) return { deny: 'ClickUp is not connected in this session.' }
    try {
      return { result: await model.logTask(services($, token), e as unknown as Record<string, unknown>) }
    } catch (err) {
      return { deny: err instanceof Problem ? err.message : 'ClickUp request failed. Have the user check ClickUp before trying again.' }
    }
  })
  on('prompt.submit', ($, e, next) => {
    // No prompt text is read or forwarded. Exclude SDK, scheduled, meta and plugin submissions.
    if (attached && !e.command && !e.isMeta && !e.turnId && e.origin?.kind === 'composer') {
      $.clock.after(0, () => model.prompt(services($, token)))
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const s = await view($)
    const cur = s.status?.timer
    const pick = s.selected
    const text = !token ? 'ClickUp · Connect' : heading(s, await $.clock.now())
    const action = (work: Work) => () => void model.run(services($, token), 'Checking timer…', work)
    return (
      <Box flexDirection="row" alignItems="center" gap="sm">
        <Box flexGrow={1} flexShrink={1}>
          <Text color={s.error ? 'error' : cur ? 'success' : s.muted || !token ? 'subtle' : 'warning'}>
            {s.error ? (cur ? text + ' · ' : 'ClickUp · ') + clip(s.error, 48) : text}
          </Text>
        </Box>
        {token && !s.busy && cur && <Button key="stop" onPress={action(model.stop(cur))}>Stop</Button>}
        {token && !s.busy && s.status && !cur && pick && !s.muted && (
          <Button key="resume" variant="primary" onPress={action(model.resume(pick.task))}>Resume</Button>
        )}
        <Button key="open" onPress={() => void open($)}>{token ? 'ClickUp' : 'Setup'}</Button>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: 'clickup' }, async ($, e) => {
    const { Box, Text, Button, Input, Link } = $.ui.resolve(e)
    if (!token) return (
      <Box flexDirection="column" gap="sm">
        <Text bold>Connect your ClickUp account</Text>
        <Text>Open /plugin → Installed → clickup-timer → Configure options. Save your personal token in the masked field, then start a new Code session.</Text>
        <Link href="https://developer.clickup.com/docs/authentication" label="How to get a personal token" />
        <Text dimColor>Keep it out of chat and task inputs. Auto-start is off by default.</Text>
      </Box>
    )
    const s = await view($)
    const now = await $.clock.now()
    const cur = s.status?.timer
    const pick = s.selected
    const list = s.list
    const action = (work: Work, label = '') => () => void model.run(services($, token), label, work)
    const edit = (patch: Parameters<typeof model.edit>[0]) => action(async () => model.edit(patch))
    const refresh = action((io, api) => model.loadPane(io, api, true), 'Refreshing…')
    const banner = (
      <Box flexDirection="column" gap="xs">
        {s.error && <Text color="error">{s.error}</Text>}
        {s.note && <Text color="subtle">{s.note}</Text>}
        {s.busy && <Text dimColor>{s.busy}</Text>}
      </Box>
    )
    if (!s.team) return (
      <Box flexDirection="column" gap="sm">
        {banner}
        {s.teams.length > 0 && <Text bold>Choose your ClickUp workspace</Text>}
        {s.teams.map(t => <Button key={'team-' + t.id} onPress={action(model.selectTeam(t), 'Connecting…')}>{t.name}</Button>)}
        {!s.busy && <Button key="refresh" onPress={refresh}>Refresh</Button>}
      </Box>
    )

    const loaded = Object.values(s.subs).flat()
    const base = unique([cur?.task, pick?.task, ...s.recent, ...(s.assigned ?? [])])
    // The timer response may omit the list and parent. Fill them from any other copy.
    const copies = [...(s.open ? [s.open] : []), ...loaded, ...(s.assigned ?? []), ...s.recent]
    const fill = (t: Task): Task => {
      const parent = t.parent ?? copies.find(c => c.id === t.id && c.parent)?.parent
      return { ...t, list: t.list ?? copies.find(c => c.id === t.id && c.list)?.list ?? null, ...(parent ? { parent } : {}) }
    }
    const known = base.map(fill)
    const names = new Map([...known, ...loaded, ...(s.open ? [s.open] : [])].map(t => [t.id, t.name] as const))
    const parentOf = (t: Task) => {
      return t.parent ? t.parent.name || names.get(t.parent.id) || '' : ''
    }
    const lists = new Map(known.flatMap(t => t.list ? [[t.list.id, t.list] as const] : []))
    const query = isRef(s.query) ? '' : s.query
    const open = query ? null : s.open
    const subs = open ? s.subs[open.id] ?? [] : []
    const found = query
      ? unique([...known, ...loaded]).filter(t => [t.name, t.id, t.list?.name, t.status, parentOf(t)].join(' ').toLowerCase().includes(query.toLowerCase()))
      : known.filter(t => !subs.some(sub => sub.id === t.id))
    const top = found.slice(0, s.all ? 50 : 6)
    const shown = open && !top.some(t => t.id === open.id) ? [open, ...top] : top
    const matches = s.checks.filter(c => c.hit).map(c => c.task)
    const from = s.mentionPage * 6
    const current = cur?.task ?? pick?.task
    const target = current && fill(current)
    const detail = s.detail && target?.id === s.detail.task.id ? s.detail : null
    const scan = (source: 'recent' | 'selected' | 'list' | 'watched') =>
      action((io, api) => model.mentions(io, api, source), 'Checking recent comments…')

    const progress = (t: Task) => {
      const all = s.subs[t.id]
      if (!all?.length) return ''
      const done = all.filter(sub => sub.done).length
      // ClickUp does not document whether closed subtasks are returned, so never show "0 done".
      return done ? done + ' of ' + all.length + ' done' : all.length + (all.length === 1 ? ' subtask' : ' subtasks')
    }
    const card = (t: Task, key: string, isSub = false) => {
      const running = t.id === cur?.task?.id
      const nested = isSub || !!t.parent
      const meta = [!isSub && t.parent && (parentOf(t) ? 'in ' + parentOf(t) : 'Subtask'), !isSub && t.list?.name, t.status, progress(t),
        t.id === pick?.task.id && 'selected'].filter(Boolean).join(' · ')
      return (
        <Button key={key} plain onPress={action(io => model.choose(io, t))}>
          <Box key={'row-' + key} flexDirection="column" paddingX="xs" hover={{ backgroundColor: 'userMessageBackground' }}>
            <Text weight={running || t.id === pick?.task.id ? 'semibold' : 'regular'} color={running ? 'success' : undefined}
              dimColor={!!t.done && !running} wrap="truncate-end">
              <Text color={running ? 'success' : nested ? 'subtle' : 'suggestion'}>{nested ? '↳ ' : '▣ '}</Text>{running ? '● ' : t.done ? '✓ ' : ''}{t.name}
            </Text>
            {meta && <Text dimColor size="caption" wrap="truncate-end">{meta}</Text>}
          </Box>
        </Button>
      )
    }
    const startButton = (t: Task) => !cur && s.status && !t.done &&
      <Button key={'start-' + t.id} label={'Start ' + t.name} onPress={action(model.begin(t), 'Checking timer…')}><Text>Start</Text></Button>
    // One fixed first column for every row, so names line up and what opens sits under its parent's name.
    const taskRow = (t: Task) => (
      <Box flexDirection="row" alignItems="flex-start" gap="xs">
        <Box width={4} flexShrink={0} flexDirection="row" justifyContent="center">
          {!t.parent && !query && (
            <Button key={'open-' + t.id} plain label={(open?.id === t.id ? 'Hide' : 'Show') + ' subtasks of ' + t.name}
              onPress={action(model.toggleOpen(t), 'Loading subtasks…')}><Text dimColor>{open?.id === t.id ? '▾' : '▸'}</Text></Button>
          )}
        </Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0} gap="xs">
          <Box flexDirection="row" alignItems="center" gap="xs">
            <Box flexGrow={1} flexShrink={1} minWidth={0}>{card(t, 'task-' + t.id)}</Box>
            {startButton(t)}
          </Box>
          {open?.id === t.id && (
            <Box flexDirection="column" gap="xs" borderStyle="round" borderColor="promptBorder" padding="sm">
              {!subs.length && <Text dimColor>No subtasks yet.</Text>}
              {[...subs.filter(sub => !sub.done), ...subs.filter(sub => sub.done)].map(sub => (
                <Box flexDirection="row" alignItems="center" gap="xs">
                  <Box flexGrow={1} flexShrink={1} minWidth={0}>{card(sub, 'sub-' + sub.id, true)}</Box>
                  {startButton(sub)}
                </Box>
              ))}
              {/* A new key after each add gives an empty field, so Enter cannot add it twice. */}
              <Input key={'add-' + open.id + '-' + subs.length} placeholder="Add a subtask" submitLabel="add"
                onSubmit={v => action(model.addSub(open, v), 'Adding subtask…')()} />
            </Box>
          )}
        </Box>
      </Box>
    )
    const picker = s.picker
    const listButton = (l: Item) => (
      <Button key={'pick-' + l.id} plain onPress={action(io => model.setList(io, l))}>{(l.id === list?.id ? '✓ ' : '') + l.name}</Button>
    )
    const listPicker = (
      <Box flexDirection="column" gap="xs">
        <Button key="list" onPress={action(model.togglePicker, 'Loading spaces…')}>{(list ? clip(list.name, 46) : 'Choose a list') + (picker ? ' ▴' : ' ▾')}</Button>
        {picker && (
          <Box flexDirection="column" gap="xs" borderStyle="round" borderColor="promptBorder" padding="sm">
            {[{ id: 'mine', name: 'Lists of my tasks' }, ...picker.spaces, { id: 'shared', name: 'Shared with me' }].map(space => (
              <Box flexDirection="column" gap="xs">
                <Button key={'space-' + space.id} plain onPress={action(model.openSpace(space.id), 'Loading lists…')}>
                  {(picker.space === space.id ? '▾ ' : '▸ ') + space.name}
                </Button>
                {picker.space === space.id && (
                  <Box flexDirection="column" gap="xs" paddingLeft="lg">
                    {picker.folders.map(f => (
                      <Box flexDirection="column" gap="xs">
                        <Button key={'folder-' + f.id} plain onPress={action(model.openFolder(f.id), 'Loading lists…')}>
                          {(picker.folder === f.id ? '▾ ' : '▸ ') + f.name}
                        </Button>
                        {picker.folder === f.id && <Box flexDirection="column" gap="xs" paddingLeft="lg">
                          {picker.inFolder.map(listButton)}
                          {!picker.inFolder.length && <Text dimColor>No lists here.</Text>}
                        </Box>}
                      </Box>
                    ))}
                    {(space.id === 'mine' ? [...lists.values()] : picker.lists).map(listButton)}
                    {!picker.folders.length && !(space.id === 'mine' ? lists.size : picker.lists.length) && <Text dimColor>No lists here.</Text>}
                  </Box>
                )}
              </Box>
            ))}
            <Input key="list-id" placeholder="Or paste a list link or ID" submitLabel="use list"
              onSubmit={v => action((io, api) => model.listInput(io, api, v), 'Finding list…')()} />
          </Box>
        )}
      </Box>
    )
    const back = (title: string) => (
      <Box flexDirection="row" alignItems="center" gap="sm">
        <Button key="tasks" onPress={edit({ tab: 'tasks' })}>← Tasks</Button>
        <Text weight="semibold">{title}</Text>
      </Box>
    )

    return (
      <Box flexDirection="column" gap="md">
        <Box flexDirection="row" alignItems="center" gap="sm">
          <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
            <Text size="title" weight="semibold" tabular color={cur ? 'success' : 'subtle'}>
              {cur ? elapsed(cur.start, now) : !s.status ? 'Timer unknown' : s.muted ? 'Reminders paused' : 'No timer'}
            </Text>
            {target ? <Link href={link(target)} label={target.name} /> : <Text>{cur ? 'Untitled timer' : 'Pick a task below to start.'}</Text>}
            {target && <Text dimColor size="caption" wrap="truncate-end">
              {[!cur && 'Selected', target.parent && (parentOf(target) ? 'in ' + parentOf(target) : 'Subtask'), target.list?.name].filter(Boolean).join(' · ')}
            </Text>}
            {cur && pick && pick.task.id !== cur.task?.id && <Text dimColor size="caption" wrap="truncate-end">Next: {pick.task.name}</Text>}
            {s.status && now - s.status.at >= 5 * 60_000 && <Text color="warning" size="caption">Status is old. Refresh to check.</Text>}
          </Box>
          {cur && <Button key="stop" variant="primary" onPress={action(model.stop(cur), 'Checking timer…')}>Stop</Button>}
          {!cur && s.status && pick && <Button key="resume" variant="primary" onPress={action(model.resume(pick.task), 'Checking timer…')}>Start</Button>}
        </Box>
        {(s.error || s.note || s.busy) && banner}

        {s.tab === 'tasks' && (
          <Box flexDirection="column" gap="sm">
            <Input key="search" value={s.query} placeholder="Search, paste a link or name a new task" submitLabel="search"
              onSubmit={v => action(model.search(v), isRef(v.trim()) ? 'Finding task…' : '')()} />
            <Box flexDirection="row" alignItems="center" gap="sm">
              <Text weight="semibold">{query ? found.length + (found.length === 1 ? ' match' : ' matches') : 'Up next'}</Text>
              {s.query && <Button key="clear" onPress={edit({ query: '' })}>Clear</Button>}
            </Box>
            {shown.map(taskRow)}
            {!query && !shown.length && s.assigned && <Text dimColor>No open tasks assigned to you. Paste a link or type a title above.</Text>}
            {found.length > 6 && <Button key="all" onPress={edit({ all: !s.all })}>{s.all ? 'Show fewer' : 'Show all ' + found.length}</Button>}
            {s.all && found.length > 50 && <Text dimColor>Showing 50 of {found.length}. Search to narrow.</Text>}
            {query && (
              <Box flexDirection="row" alignItems="center" gap="sm">
                <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
                  <Text wrap="truncate-end">Create “{query}”</Text>
                  <Text dimColor size="caption" wrap="truncate-end">
                    {cur ? 'Stop the current timer first.' : list ? 'In ' + list.name + ' · assigned to me' : 'Choose a list in Settings first.'}
                  </Text>
                </Box>
                {!cur && list && s.status && <Button key="create" onPress={action(model.create(list, query), 'Creating task…')}>Create + start</Button>}
              </Box>
            )}
          </Box>
        )}

        {s.tab === 'mentions' && (
          <Box flexDirection="column" gap="md">
            {back('Mentions')}
            <Box flexDirection="column" gap="xs">
              {matches.slice(from, from + 6).map(t => card(t, 'mention-' + t.id))}
              {!matches.length && <Text dimColor>No verified mentions saved yet.</Text>}
              <Box flexDirection="row" gap="xs" flexWrap="wrap">
                {from > 0 && <Button key="back" onPress={edit({ mentionPage: s.mentionPage - 1 })}>Previous</Button>}
                {matches.length > from + 6 && <Button key="more" onPress={edit({ mentionPage: s.mentionPage + 1 })}>More</Button>}
              </Box>
            </Box>
            <Box flexDirection="column" gap="xs">
              <Text weight="semibold">Check my tasks</Text>
              <Box flexDirection="row" gap="xs" flexWrap="wrap">
                {known.length > 0 && <Button key="scan" onPress={scan('recent')}>Check next 4</Button>}
                {pick && <Button key="scan-one" onPress={scan('selected')}>Recheck selected</Button>}
              </Box>
            </Box>
            <Box flexDirection="column" gap="xs">
              <Text weight="semibold">Check a list</Text>
              {listPicker}
              {list && (
                <Box flexDirection="row" gap="xs" flexWrap="wrap">
                  <Button key="scan-list" onPress={scan('watched')}>Next 4 watched</Button>
                  <Button key="scan-any" onPress={scan('list')}>Next 4 in list</Button>
                </Box>
              )}
            </Box>
            <Text dimColor>Reads the latest 25 comments per task. Full feed: ClickUp Inbox → Mentions.</Text>
          </Box>
        )}

        {s.tab === 'settings' && (
          <Box flexDirection="column" gap="md">
            {back('Settings')}
            <Box flexDirection="column" gap="xs">
              <Text weight="semibold">List for new tasks and mention checks</Text>
              {listPicker}
            </Box>
            {pick && (
              <Box flexDirection="column" gap="xs">
                <Text weight="semibold">Auto-start · {pick.auto ? 'On' : 'Off'}</Text>
                <Text dimColor>{clip(pick.task.name)} · {cwd}</Text>
                <Text dimColor>On the first typed prompt in a new session here, start only this open task if idle. Stopping it here or selecting another task turns this off.</Text>
                <Button key="auto" onPress={action(model.toggle(pick))}>{pick.auto ? 'Turn off auto-start' : 'Enable for this task and folder'}</Button>
              </Box>
            )}
            {target && (
              <Box flexDirection="column" gap="xs">
                <Text weight="semibold">Task quality</Text>
                <Text dimColor>{detail ? (detail.missing.length ? 'Consider adding ' + detail.missing.join(' and ') : 'Description and image found.') : clip(target.name)}</Text>
                <Button key="check" onPress={action((io, api) => model.inspect(io, api, target.id, false), 'Checking task…')}>Check description and images</Button>
                {detail?.missing.includes('a description') && (
                  <Button key="draft" onPress={() => void $.prompt.fill({ mode: 'replace', text:
                    'Draft a description for ' + link(target) + ' based on this session, including changes and how to test. Show me the draft without updating ClickUp.' })}>
                    Draft in composer
                  </Button>
                )}
              </Box>
            )}
            {!cur && (
              <Box flexDirection="column" gap="xs">
                <Text weight="semibold">Idle reminder</Text>
                <Button key="mute" onPress={edit({ muted: !s.muted })}>{s.muted ? 'Show reminder' : 'Mute this session'}</Button>
              </Box>
            )}
            <Box flexDirection="column" gap="xs">
              <Text weight="semibold">Workspace</Text>
              {s.teams.length > 1
                ? <Button key="workspace" onPress={action(async () => model.changeTeam())}>{clip(s.team.name, 22)} ▾</Button>
                : <Text dimColor>{s.team.name}</Text>}
            </Box>
          </Box>
        )}

        <Box flexDirection="row" gap="xs" flexWrap="wrap">
          {s.tab !== 'mentions' && <Button key="mentions" onPress={edit({ tab: 'mentions' })}>{'Mentions' + (matches.length ? ' ' + matches.length : '')}</Button>}
          {s.tab !== 'settings' && <Button key="settings" onPress={edit({ tab: 'settings' })}>Settings</Button>}
          <Button key="refresh" onPress={refresh}>Refresh</Button>
        </Box>
      </Box>
    )
  })
}
