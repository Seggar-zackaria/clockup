import type { EngineInterface, Register } from 'claude-code'
import type { Screen, Task } from '../types'
import { Problem } from './api'
import { view, services, tracker, unique } from './tracker'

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
    const { Box, Text, Button, Input, Select, Link } = $.ui.resolve(e)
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

    const known = unique([cur?.task, pick?.task, ...s.recent, ...(s.assigned ?? [])])
    const lists = new Map(known.flatMap(t => t.list ? [[t.list.id, t.list] as const] : []))
    const results = unique(s.assigned ?? []).filter(t =>
      [t.name, t.id, t.list?.name, t.status].join(' ').toLowerCase().includes(s.query.toLowerCase()))
    const matches = s.checks.filter(c => c.hit).map(c => c.task)
    const from = s.mentionPage * 6
    const buttons = (tasks: Task[], prefix: string) => tasks.map(t => (
      <Button key={prefix + t.id} onPress={action(io => model.choose(io, t))}>
        {t.id === pick?.task.id ? '✓ ' : ''}{clip(t.name, 52)}
        <Text dimColor>{'  ' + clip([t.list?.name, t.status].filter(Boolean).join(' · '), 28)}</Text>
      </Button>
    ))
    const target = cur?.task ?? pick?.task
    const detail = s.detail && target?.id === s.detail.task.id ? s.detail : null
    const scan = (source: 'recent' | 'selected' | 'list' | 'watched') =>
      action((io, api) => model.mentions(io, api, source), 'Checking recent comments…')

    return (
      <Box flexDirection="column" gap="md">
        <Box flexDirection="column" gap="xs" borderStyle="round" borderColor={cur ? 'success' : 'warning'} padding="sm">
          <Text bold color={cur ? 'success' : 'warning'}>{heading(s, now)}</Text>
          {cur?.task && <Link href={link(cur.task)} label={cur.task.name} />}
          {pick && pick.task.id !== cur?.task?.id && <Link href={link(pick.task)} label={'Selected · ' + pick.task.name} />}
          <Box flexDirection="row" gap="sm" flexWrap="wrap">
            {cur && <Button key="stop" onPress={action(model.stop(cur), 'Checking timer…')}>Stop timer</Button>}
            {!cur && s.status && pick && <Button key="resume" variant="primary" onPress={action(model.resume(pick.task), 'Checking timer…')}>Start timer</Button>}
            {cur?.task && cur.task.id !== pick?.task.id && <Button key="use" onPress={action(io => model.choose(io, cur.task!))}>Keep for folder</Button>}
            <Button key="refresh" onPress={refresh}>Refresh</Button>
            {!cur && <Button key="mute" onPress={edit({ muted: !s.muted })}>{s.muted ? 'Show reminder' : 'Mute this session'}</Button>}
          </Box>
          {banner}
        </Box>

        <Box flexDirection="row" gap="sm" flexWrap="wrap">
          <Button key="tasks" variant={s.tab === 'tasks' ? 'primary' : 'secondary'} onPress={edit({ tab: 'tasks' })}>Pick task</Button>
          <Button key="new" variant={s.tab === 'new' ? 'primary' : 'secondary'} onPress={edit({ tab: 'new' })}>New task</Button>
          {s.teams.length > 1
            ? <Button key="workspace" onPress={action(async () => model.changeTeam())}>{clip(s.team.name, 22)} ▾</Button>
            : <Text dimColor>{s.team.name}</Text>}
        </Box>
        {s.tab === 'tasks' && (
          <Box flexDirection="column" gap="sm">
            <Input key="lookup" label="Task" placeholder="Paste task URL or ID" submitLabel="select"
              onSubmit={v => action((io, api) => model.inspect(io, api, v, true), 'Finding task…')()} />
            <Text bold>@mentions · Saved comment matches</Text>
            {buttons(matches.slice(from, from + 6), 'mention-')}
            {from > 0 && <Button key="back" onPress={edit({ mentionPage: s.mentionPage - 1 })}>Previous mentions</Button>}
            {matches.length > from + 6 && <Button key="more" onPress={edit({ mentionPage: s.mentionPage + 1 })}>More mentions</Button>}
            {!matches.length && <Text dimColor>No verified mentions saved yet.</Text>}
            <Box flexDirection="row" gap="xs" flexWrap="wrap">
              {known.length > 0 && <Button key="scan" onPress={scan('recent')}>Check next 4</Button>}
              {pick && <Button key="scan-one" onPress={scan('selected')}>Recheck selected</Button>}
            </Box>
            <Text dimColor>Checks up to 25 comments per task, starting with selected, recent and assigned tasks. For the full feed use ClickUp Inbox → Mentions.</Text>
            {s.recent.length > 0 && <Text bold>Recent</Text>}
            {buttons(s.recent.slice(0, 4), 'recent-')}
          </Box>
        )}

        <Box flexDirection="column" gap="xs">
          <Text bold>{s.tab === 'new' ? 'Create and start' : 'Check one list for mentions'}</Text>
          {lists.size > 0 && (
            <Select key="list" label="List" value={list?.id ?? ''}
              options={[{ value: '', label: 'Choose a list' }, ...[...(list ? [list] : []), ...[...lists.values()].filter(l => l.id !== list?.id)]
                .slice(0, 63).map(l => ({ value: l.id, label: clip(l.name, 46) + ' · ' + l.id }))]}
              onSelect={v => { const l = lists.get(v); if (l) action(io => model.setList(io, l))() }} />
          )}
          <Input key="list-id" label="Other list" placeholder="List ID or link" submitLabel="use list"
            onSubmit={v => action((io, api) => model.listInput(io, api, v), 'Finding list…')()} />
          {list && <Text dimColor>{list.name} · {list.id}</Text>}
          {s.tab === 'tasks' && list && (
            <Box flexDirection="row" gap="sm" flexWrap="wrap">
              <Button key="scan-list" onPress={scan('watched')}>Next 4 watched</Button>
              <Button key="scan-any" onPress={scan('list')}>Next 4 in list</Button>
            </Box>
          )}
          {s.tab === 'new' && (cur ? <Text>Stop the current timer first.</Text> : !list ? <Text>Choose a list first.</Text> :
            s.status && <Input key="name" label="Title" placeholder="New task assigned to me" submitLabel="create + start"
              onSubmit={v => action(model.create(list, v), 'Creating task…')()} />)}
        </Box>

        {s.tab === 'tasks' && (
          <Box flexDirection="column" gap="xs">
            <Text bold>Assigned to me</Text>
            {s.assigned && s.assigned.length > 0 && <Input key="filter" label="Filter" value={s.query} placeholder="Task, status or list"
              onSubmit={v => edit({ query: v.trim().slice(0, 120) })()} />}
            {buttons(results.slice(0, 12), 'assigned-')}
            {s.assigned && !results.length && <Text dimColor>No matches in the loaded assignments.</Text>}
            {results.length > 12 && <Text dimColor>Showing 12 of {results.length}. Filter the first page or paste a task link.</Text>}
          </Box>
        )}
        {pick && (
          <Box flexDirection="column" gap="xs">
            <Text bold>Auto-start · {pick.auto ? 'On' : 'Off'}</Text>
            <Text dimColor>{clip(pick.task.name)} · {cwd}</Text>
            <Text dimColor>On the first typed prompt in a new session here, start only this open task if idle. Stopping it here or selecting another task turns this off.</Text>
            <Button key="auto" onPress={action(model.toggle(pick))}>{pick.auto ? 'Turn off auto-start' : 'Enable for this task and folder'}</Button>
          </Box>
        )}
        {target && (
          <Box flexDirection="column" gap="xs">
            {detail && <Text>{detail.missing.length ? 'Consider adding ' + detail.missing.join(' and ') : 'Description and image found.'}</Text>}
            <Button key="check" onPress={action((io, api) => model.inspect(io, api, target.id, false), 'Checking task…')}>Check description and images</Button>
            {detail?.missing.includes('a description') && (
              <Button key="draft" onPress={() => void $.prompt.fill({ mode: 'replace', text:
                'Draft a description for ' + link(target) + ' based on this session, including changes and how to test. Show me the draft without updating ClickUp.' })}>
                Draft in composer
              </Button>
            )}
          </Box>
        )}
      </Box>
    )
  })
}
