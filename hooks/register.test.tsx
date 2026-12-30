import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'clickup-timer', component: 'Pane', requestId: 'clickup', surface: 'desktop',
  props: { title: 'ClickUp', isFocused: true, bodyColumns: 48, placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const
const BAR = {
  plugin: 'clickup-timer', component: 'AbovePrompt', requestId: 'clickup-timer', surface: 'desktop',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

// A synthetic sentinel generated inside Claude's network-free test environment.
const sentinel = ['pk', 'fixture', 'only'].join('_')
const config = { options: { apiToken: sentinel } }
const session = { cwd: '/proj', surface: 'desktop', isInteractive: false } as const
const message = { text: 'ordinary prompt', origin: { kind: 'composer' }, wait: false } as const
const list = { id: '70', name: 'Design' }
const task = { id: 'a1', name: 'Review', list, status: { status: 'In progress', type: 'custom' }, team_id: '12' }
const saved = { ...task, status: 'In progress' }
const entry = { id: '4500000000000001234', start: '10000', duration: '-10000', task }
const prefix = '/team/12/time_entries/'
const folder = 'cu:42:12:folder:/proj'
const current = prefix + 'current'
const start = prefix + 'start'
const stop = prefix + 'stop'
const root = 'https://api.clickup.com/api/v2'

function engine(on: On, seed: Record<string, unknown> = {}) {
  mock.store(on, seed)
  const clock = mock.clock(on, { now: 130000 })
  const calls: string[] = []
  const writes: string[] = []
  let finish: () => void = () => {}
  const slow = new Promise<void>(resolve => { finish = resolve })
  const env = {
    finish,
    tools: [] as string[], asked: [] as string[], answer: 'Add to ClickUp', failLog: 0,
    calls, writes, clock, opened: 0, valid: true, active: null as unknown,
    fail: '', broken: false, multi: false, closed: false, duringCreate: false, slow: false,
  }
  on('command.register', () => ({ value: { command: 'clickup' } }))
  on('tool.register', (_, e) => { env.tools.push(e.name); return { value: { tool: 'mcp__clickup-timer__' + e.name } } })
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const questions = (e as unknown as { questions: { question: string }[] }).questions
    env.asked.push(questions[0]!.question)
    return { result: { questions, answers: { [questions[0]!.question]: env.answer } } } as never
  })
  on('ui.open', () => { env.opened++; return { value: { isPlaced: true } } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('prompt.submit', (_, e) => ({ text: e.text, origin: e.origin }))
  on('http.fetch', async (_, e) => {
    const url = e.url.slice(root.length)
    const path = url.split('?')[0]!
    calls.push(url)
    env.valid &&= e.url.startsWith(root + '/') && !e.url.includes(sentinel)
    if (e.init?.redirect && e.init.redirect !== 'manual') env.valid = false
    const answer = (value: unknown, status = 200) => ({
      value: { status, ok: status === 200, headers: {}, text: JSON.stringify(value) },
    })
    const auth = Object.entries(e.init?.headers ?? {}).find(([name]) => name.toLowerCase() === 'authorization')
    env.valid &&= !!auth && (auth[1] === sentinel || auth[1] === '[redacted]')
    const body = String(e.init?.body || '')
    if (e.init?.method === 'POST') writes.push(path + ' ' + body)
    if (path === env.fail) return answer({ err: sentinel }, 401)
    if (env.slow && path === '/user') await slow
    if (path === '/user') return answer({ user: { id: 42 } })
    if (path === '/team') return answer({ teams: [{ id: '12', name: 'Studio' }, ...(env.multi ? [{ id: '99', name: 'Other' }] : [])] })
    if (path === current) return answer(env.broken ? { unexpected: true } : { data: env.active })
    if (path === '/team/12/time_entries') return env.failLog ? answer({ err: 'Reason text ' + sentinel + ' Advanced Time Tracking', ECODE: 'TIMEENTRY_059' }, env.failLog) : answer({ data: { id: '9' } })
    if (path === start) {
      const tid = JSON.parse(body).tid
      env.active = { ...entry, task: { ...task, id: tid } }
      return answer({ data: env.active })
    }
    if (path === stop) {
      const data = { ...(env.active as object), duration: '9000' }
      env.active = null
      return answer({ data })
    }
    if (path === '/team/12/task') {
      env.valid &&= url.includes('assignees[]=42')
      return answer({ tasks: [task, task, ...Array.from({ length: 70 }, (_, i) => ({
        ...task, id: 'b' + i, name: 'Secondary ' + i, list: { id: String(100 + i), name: 'List ' + i },
      }))] })
    }
    if (path === '/task/a1' && url.includes('include_subtasks')) return answer({ ...task, subtasks: [
      { id: 's1', name: 'Conception', parent: 'a1', status: { status: 'terminé', type: 'closed' } },
      { id: 's2', name: 'Validation QA', parent: 'a1', status: { status: 'à faire', type: 'open' } },
    ] })
    if (path === '/task/a1') return answer(env.closed ? { ...task, status: { type: 'closed' } } : task)
    if (path === '/list/70') return answer({ ...list, statuses: [{ status: 'to do' }, { status: 'Done' }] })
    if (path === '/list/70/task') {
      if (e.init?.method !== 'POST') {
        if (!url.includes('watchers[]')) return answer({ tasks: [{ ...task, id: 'unwatched', name: 'No assignment or watch' }] })
        env.valid &&= url.includes('watchers[]=42')
        return answer({ tasks: [{ ...task, id: 'unassigned', name: 'Outside assignments' }] })
      }
      if (env.duringCreate) env.active = entry
      const sent = JSON.parse(body)
      return answer({ ...task, id: 'made', name: sent.name, parent: sent.parent ?? null })
    }
    if (path === '/team/12/space') return answer({ spaces: [{ id: '5', name: 'Clients' }] })
    if (path === '/space/5/folder') return answer({ folders: [{ id: '6', name: 'Retail', lists: [] }] })
    if (path === '/folder/6/list') return answer({ lists: [{ id: '71', name: 'Build' }] })
    if (path === '/space/5/list') return answer({ lists: [{ id: '72', name: 'Loose' }] })
    if (path === '/team/12/shared') return answer({ shared: { tasks: [], folders: [], lists: [{ id: '73', name: 'Guest' }] } })
    if (path.endsWith('/comment')) {
      const tagged = path === '/task/a1/comment' || path === '/task/unassigned/comment' || path === '/task/unwatched/comment'
      return answer({ comments: [{ user: { id: 42 }, comment_text: '@Me', assignee: { id: 42 },
        comment: [{ type: 'tag', user: { id: tagged ? '42' : 12 } }] }] })
    }
    env.valid = false
    return answer({}, 404)
  })
  return env
}

test('no config, no HTTP or popup, setup in pane', async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  await $.prompt.submit(message)
  await m.clock.advance(10)
  expect(m.calls.length).toBe(0)
  expect(m.opened).toBe(0)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ text: 'Connect your ClickUp' })).toBeDefined()
  await ui.unmount()
})

test('quiet startup, native dock, select and resume from bar, stop only on press', config, async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  await m.clock.advance(10)
  expect(m.calls).toEqual(['/user', '/team', current])
  expect(m.opened).toBe(0)
  const bar = await $.ui.mount(BAR)
  expect(await bar.find({ text: 'No timer' })).toBeDefined()
  await bar.press({ key: 'open' })
  expect(m.opened).toBe(1)
  const pane = await $.ui.mount(PANE)
  await pane.press({ key: 'task-a1' })
  expect(m.writes.length).toBe(0)
  await bar.press({ key: 'resume' })
  expect(m.writes).toEqual([start + ' {"tid":"a1"}'])
  expect(await bar.find({ text: '0h 02m' })).toBeDefined()
  const before = m.calls.length
  await m.clock.advance(120000)
  expect(m.calls.length).toBe(before)
  await bar.press({ key: 'stop' })
  expect(m.writes[1]).toBe(stop + ' {}')
  expect(m.valid).toBe(true)
  await pane.unmount()
  await bar.unmount()
})

test('mentions are structured tags only, next four advance, watched tasks can be unassigned', config, async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  await m.clock.advance(1)
  const bar = await $.ui.mount(BAR)
  await bar.press({key: 'open'})
  await bar.press({key: 'open'})
  expect(m.calls.length).toBe(4)
  const ui = await $.ui.mount(PANE)
  expect((await ui.findAll({key: 'scan'})).length).toBe(0)
  await ui.press({key: 'mentions'})
  expect((await ui.findAll({key: 'search'})).length).toBe(0)
  await ui.press({key: 'scan'})
  expect(m.calls.filter(p => p.endsWith('/comment'))).toEqual([
    '/task/a1/comment', '/task/b0/comment', '/task/b1/comment', '/task/b2/comment',
  ])
  expect(await ui.find({key: 'mention-a1'})).toBeDefined()
  expect((await ui.findAll({key: 'mention-b0'})).length).toBe(0)
  await ui.press({key: 'scan'})
  expect(m.calls.slice(-4)).toEqual(['/task/b3/comment','/task/b4/comment','/task/b5/comment','/task/b6/comment'])
  await ui.press({key: 'list'})
  await ui.press({key: 'pick-70'})
  await ui.press({key: 'scan-list'})
  expect(await ui.find({key: 'mention-unassigned'})).toBeDefined()
  const count = m.calls.length
  await ui.press({key: 'scan-list'})
  expect(m.calls.length).toBe(count)
  await ui.press({key: 'scan-any'})
  expect(await ui.find({key: 'mention-unwatched'})).toBeDefined()
  await ui.press({key: 'mention-unassigned'})
  expect(await ui.find({text: 'Outside assignments'})).toBeDefined()
  expect(m.valid).toBe(true)
  expect(m.writes.length).toBe(0)
  await ui.unmount()
  await bar.unmount()
})

test('subtasks open under their parent, can be added and timed, and search filters', config, async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  await m.clock.advance(1)
  const bar = await $.ui.mount(BAR)
  await bar.press({key: 'open'})
  const ui = await $.ui.mount(PANE)
  await ui.press({key: 'open-a1'})
  expect(m.calls.at(-1)).toBe('/task/a1?include_subtasks=true')
  expect(await ui.find({text: '1 of 2 done'})).toBeDefined()
  expect((await ui.find({key: 'sub-s1'}))?.text).toContain('↳')
  expect((await ui.find({key: 'task-a1'}))?.text).toContain('▣')
  expect((await ui.findAll({key: 'start-s1'})).length).toBe(0)
  await ui.input({key: 'add-a1-2', text: 'Fix focus'})
  expect(m.writes).toEqual(['/list/70/task {"name":"Fix focus","assignees":[42],"parent":"a1"}'])
  expect(await ui.find({key: 'sub-made'})).toBeDefined()
  await ui.press({key: 'start-s2'})
  expect(m.writes[1]).toBe(start + ' {"tid":"s2"}')
  expect(await ui.find({text: 'in Review'})).toBeDefined()
  expect((await ui.findAll({key: 'start-made'})).length).toBe(0)
  await ui.press({key: 'open-a1'})
  expect((await ui.findAll({key: 'sub-made'})).length).toBe(0)
  const before = m.calls.length
  await ui.input({key: 'search', text: 'secondary 6'})
  expect(await ui.find({text: '11 matches'})).toBeDefined()
  expect((await ui.findAll({key: 'create'})).length).toBe(0)
  await ui.press({key: 'clear'})
  expect(await ui.find({text: 'Up next'})).toBeDefined()
  expect(m.calls.length).toBe(before)
  expect(m.valid).toBe(true)
  await ui.unmount()
  await bar.unmount()
})

test('list picker opens spaces and folders one at a time, shared lists included', config, async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  await m.clock.advance(1)
  const ui = await $.ui.mount(PANE)
  await ui.press({key: 'settings'})
  await ui.press({key: 'list'})
  expect(m.calls.at(-1)).toBe('/team/12/space?archived=false')
  await ui.press({key: 'space-5'})
  expect(await ui.find({key: 'pick-72'})).toBeDefined()
  expect((await ui.findAll({key: 'pick-71'})).length).toBe(0)
  await ui.press({key: 'folder-6'})
  expect(await ui.find({key: 'pick-71'})).toBeDefined()
  await ui.press({key: 'space-shared'})
  expect((await ui.findAll({key: 'pick-71'})).length).toBe(0)
  await ui.press({key: 'pick-73'})
  expect((await ui.find({key: 'list'}))?.text).toContain('Guest')
  expect((await ui.findAll({key: 'space-5'})).length).toBe(0)
  expect(m.valid).toBe(true)
  expect(m.writes.length).toBe(0)
  await ui.unmount()
})

test('one optional auto-start on a composer submission during slow initialization', config, async ($, on) => {
  const m = engine(on, { [folder]: { task: saved, auto: true } })
  m.slow = true
  await $.session.start(session)
  await m.clock.advance(10)
  expect(m.calls).toEqual(['/user'])
  const submitted = await $.prompt.submit(message)
  expect(submitted.text).toBe(message.text)
  await m.clock.advance(20)
  expect(m.calls).toEqual(['/user'])
  m.finish()
  await m.clock.advance(400)
  expect(m.writes).toEqual([start + ' {"tid":"a1"}'])
  const bar = await $.ui.mount(BAR)
  await bar.press({key: 'stop'})
  await $.prompt.submit(message)
  await m.clock.advance(10)
  expect(m.writes.length).toBe(2)
  expect(m.opened).toBe(0)
  await bar.unmount()
})

test('automatic timing excludes SDK, meta, plugin and closed tasks', config, async ($, on) => {
  const m = engine(on, { [folder]: { task: saved, auto: true } })
  m.closed = true
  await $.session.start(session)
  await m.clock.advance(5)
  await $.prompt.submit({ ...message, origin: { kind: 'sdk' } })
  await $.prompt.submit({ ...message, origin: { kind: 'plugin', name: 'x' } })
  await $.prompt.submit({ ...message, isMeta: true })
  await m.clock.advance(5)
  expect(m.calls.length).toBe(3)
  await $.prompt.submit(message)
  await m.clock.advance(5)
  expect(m.calls.length).toBe(4)
  expect(m.writes.length).toBe(0)
})

test('saved task, idle or already running, never duplicates a timer', config, async ($, on) => {
  const m = engine(on, { [folder]: { task: saved, auto: false } })
  await $.session.start({ ...session, isInteractive: true, surface: 'terminal' })
  await m.clock.advance(1)
  await $.prompt.submit(message)
  await m.clock.advance(1)
  expect(m.calls.length).toBe(3)
  const bar = await $.ui.mount({ ...BAR, surface: 'terminal' })
  m.active = entry
  await bar.press({key: 'resume'})
  expect(await bar.find({text: '0h 02m'})).toBeDefined()
  expect(m.writes.length).toBe(0)
  await bar.unmount()
})

test('rejects switching to a different timer, even a taskless timer or a stale stop', config, async ($, on) => {
  const m = engine(on, { [folder]: { task: saved, auto: false } })
  await $.session.start(session)
  await m.clock.advance(5)
  const ui = await $.ui.mount(BAR)
  m.active = { ...entry, task: null }
  await ui.press({key: 'resume'})
  expect(m.writes.length).toBe(0)
  expect(await ui.find({text: 'Another timer'})).toBeDefined()
  m.active = entry
  await ui.press({key: 'stop'})
  m.active = { ...entry, id: 'other' }
  await ui.press({key: 'stop'})
  expect(m.writes.length).toBe(0)
  await ui.unmount()
})

test('malformed current and echoed server errors fail closed', config, async ($, on) => {
  const m = engine(on, { [folder]: { task: saved, auto: false } })
  await $.session.start(session)
  await m.clock.advance(5)
  const bar = await $.ui.mount(BAR)
  m.broken = true
  await bar.press({key: 'resume'})
  expect(await bar.find({text: 'Unexpected ClickUp'})).toBeDefined()
  expect(m.writes.length).toBe(0)
  m.fail = current
  await bar.press({key: 'open'})
  expect((await bar.find({ type:'Text' }))?.text).toContain('Check your personal token')
  expect((await bar.findAll({text: sentinel})).length).toBe(0)
  await bar.unmount()
})

test('workspace is chosen explicitly, strict paste lookup, creation and start in named list', config, async ($, on) => {
  const m = engine(on)
  m.multi = true
  await $.session.start(session)
  await m.clock.advance(1)
  expect(m.calls).toEqual(['/user','/team'])
  const ui = await $.ui.mount(PANE)
  await ui.press({key: 'team-12'})
  const count = m.calls.length
  await ui.input({key: 'search', text: 'https://example.org/t/a1'})
  await ui.input({key: 'search', text: 'https://app.clickup.com/t/99/a1'})
  expect(m.calls.length).toBe(count)
  await ui.input({key: 'search', text: 'https://app.clickup.com/t/a1?foo=bar'})
  expect(await ui.find({text: 'Review'})).toBeDefined()
  expect(m.writes.length).toBe(0)
  await ui.press({key: 'settings'})
  await ui.press({key: 'list'})
  await ui.input({key: 'list-id', text: 'https://app.clickup.com/12/v/li/70'})
  await ui.press({key: 'tasks'})
  await ui.input({key: 'search', text: 'Sketch'})
  await ui.press({key: 'create'})
  expect(m.writes).toEqual(['/list/70/task {"name":"Sketch","assignees":[42]}',start + ' {"tid":"made"}'])
  expect(m.calls.slice(-4)).toEqual([current, '/list/70/task', current, start])
  await ui.unmount()
})

test('a timer that appeared during creation is protected and the new task is remembered', config, async ($, on) => {
  const m = engine(on)
  m.duringCreate = true
  await $.session.start(session)
  await m.clock.advance(1)
  const ui = await $.ui.mount(PANE)
  await ui.press({key: 'settings'})
  await ui.press({key: 'list'})
  await ui.input({key: 'list-id', text: '70'})
  await ui.press({key: 'tasks'})
  await ui.input({key: 'search', text: 'Sketch'})
  await ui.press({key: 'create'})
  expect(m.writes.length).toBe(1)
  expect(await ui.find({text:'Sketch'})).toBeDefined()
  expect(await ui.find({text:'Another timer'})).toBeDefined()
  await ui.unmount()
})

test('another session holds the shared write lease', config, async ($, on) => {
  const m = engine(on, { [folder]: { task: saved, auto: true }, 'cu:42:lock': 180000,
    'cu:42:12:current': { at: 129999, timer: null } })
  await $.session.start(session)
  await m.clock.advance(5)
  await $.prompt.submit(message)
  await m.clock.advance(5)
  const bar = await $.ui.mount(BAR)
  await bar.press({key:'resume'})
  expect(m.writes.length).toBe(0)
  expect(await bar.find({text:'Another session'})).toBeDefined()
  await bar.unmount()
})
test('headless sessions stay offline even if the folder opted in', config, async ($, on) => {
  const m = engine(on, { [folder]: { task: saved, auto: true } })
  await $.session.start({ ...session, surface: null })
  await $.prompt.submit({ ...message, origin: { kind: 'sdk' } })
  await m.clock.advance(500)
  expect(m.calls.length).toBe(0)
})

test('explicit folder opt-in is remembered and stop disarms it for the next session', config, async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  await m.clock.advance(1)
  const ui = await $.ui.mount(PANE)
  await ui.input({key: 'search', text: 'https://app.clickup.com/t/a1'})
  await ui.press({key: 'settings'})
  await ui.press({key: 'auto'})
  await $.prompt.submit(message)
  await m.clock.advance(1)
  expect(m.writes.length).toBe(0)
  await ui.unmount()
  await $.session.start(session)
  await m.clock.advance(5)
  await $.prompt.submit(message)
  await m.clock.advance(5)
  expect(m.writes.length).toBe(1)
  const bar = await $.ui.mount(BAR)
  await bar.press({key:'stop'})
  await bar.unmount()
  await $.session.start(session)
  await m.clock.advance(5)
  await $.prompt.submit(message)
  await m.clock.advance(5)
  expect(m.writes.length).toBe(2)
  const next = await $.ui.mount(BAR)
  expect(await next.find({key:'resume'})).toBeDefined()
  await next.unmount()
})

test('existing active timer is reused while other picks never switch it', config, async ($, on) => {
  const m = engine(on, { [folder]: { task: saved, auto: true } })
  m.active = { ...entry, task: { ...task, id: 'other', name: 'Existing' } }
  await $.session.start(session)
  await m.clock.advance(1)
  await $.prompt.submit(message)
  await m.clock.advance(1)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({text:'Existing'})).toBeDefined()
  await ui.input({key:'search', text:'https://app.clickup.com/t/a1'})
  expect((await ui.findAll({key:'resume'})).length).toBe(0)
  expect(m.writes.length).toBe(0)
  await ui.unmount()
})

test('cross-session cache and stale checks stay small, no automatic polling', config, async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  await m.clock.advance(1)
  const ui = await $.ui.mount(BAR)
  await ui.press({key:'open'})
  await ui.unmount()
  await $.session.start(session)
  await m.clock.advance(10)
  const other = await $.ui.mount(BAR)
  await other.press({key:'open'})
  expect(m.calls.length).toBe(5)
  await m.clock.advance(6 * 60000)
  expect(m.calls.length).toBe(5)
  await $.prompt.submit(message)
  await m.clock.advance(5)
  await $.prompt.submit(message)
  await m.clock.advance(5)
  expect(m.calls.slice(5)).toEqual([current])
  await other.unmount()
})

// The mock clock stands at 130 s after the epoch, so "past" work is 1969-12-31.
const LOG = 'mcp__clickup-timer__log_task'
const past = { start: '1969-12-31T09:00+01:00', end: '1969-12-31T11:30+01:00' }
const from = Date.parse('1969-12-31T08:00:00Z')
const to = Date.parse('1969-12-31T10:30:00Z')

test('chat logs a new task with its dates and a completed time entry', config, async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  await m.clock.advance(1)
  expect(m.tools).toEqual(['log_task'])
  const out = await $.tool.call({ tool: LOG, title: 'Sketch', list: 'design', status: 'done', note: 'Call', billable: true, ...past })
  expect(JSON.stringify(out)).toContain('Created and logged time on Sketch')
  expect(m.asked).toEqual(['New task: Sketch\nWorkspace: Studio · List: Design\nTime: 1969-12-31 09:00 → 11:30 (2h 30m, UTC+01:00)\n' +
    'Start and due dates: same as the time above\nStatus: Done\nTime entry note: Call\nBillable: yes\n\nAdd this to ClickUp?'])
  expect(m.writes.length).toBe(2)
  expect(JSON.parse(m.writes[0]!.replace('/list/70/task ', ''))).toEqual({
    name: 'Sketch', assignees: [42], start_date: from, start_date_time: true, due_date: to, due_date_time: true, status: 'Done' })
  expect(JSON.parse(m.writes[1]!.replace('/team/12/time_entries ', ''))).toEqual({
    tid: 'made', start: from, duration: to - from, billable: true, description: 'Call' })
  expect(m.valid).toBe(true)
})

test('chat logs time on an existing task without creating one', config, async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  await m.clock.advance(1)
  await $.tool.call({ tool: LOG, task: 'https://app.clickup.com/t/a1', ...past })
  expect(m.writes.length).toBe(1)
  expect(m.writes[0]).toBe('/team/12/time_entries ' + JSON.stringify({ tid: 'a1', start: from, duration: to - from }))
})

test('chat writes nothing when cancelled, answered otherwise or invalid', config, async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  await m.clock.advance(1)
  for (const answer of ['Cancel', 'make it 3 hours']) {
    m.answer = answer
    expect(JSON.stringify(await $.tool.call({ tool: LOG, title: 'Sketch', list: '70', ...past }))).toContain('Nothing was added')
  }
  m.answer = 'Add to ClickUp'
  const bad = [
    { title: 'Sketch', list: '70', start: past.end, end: past.start },
    { title: 'Sketch', list: '70', start: '1969-12-31T09:00', end: '1969-12-31T10:00' },
    { title: 'Sketch', list: '70', start: '1969-02-30T09:00Z', end: '1969-02-30T10:00Z' },
    { title: 'Sketch', list: '70', start: '1970-01-01T00:00Z', end: '1970-01-01T01:00Z' },
    { title: 'Sketch', list: '70', status: 'nope', ...past },
    { title: 'Sketch', list: 'Unknown list', ...past },
    { title: 'Sketch', ...past },
    { title: 'Sketch', task: 'a1', ...past },
    { ...past },
  ]
  for (const input of bad) expect((await $.tool.call({ tool: LOG, ...input })).isError).toBe(true)
  expect(m.asked.length).toBe(2)
  expect(m.writes.length).toBe(0)
})

test('a failed time entry reports the created task so it is not duplicated', config, async ($, on) => {
  const m = engine(on)
  m.failLog = 500
  await $.session.start(session)
  await m.clock.advance(1)
  const out = await $.tool.call({ tool: LOG, title: 'Sketch', list: '70', ...past })
  expect(JSON.stringify(out)).toContain('app.clickup.com/t/made')
  expect(m.writes.length).toBe(2)
})

test('a refused time entry says nothing was saved and why, without the token', config, async ($, on) => {
  const m = engine(on)
  m.failLog = 403
  await $.session.start(session)
  await m.clock.advance(1)
  const out = JSON.stringify(await $.tool.call({ tool: LOG, task: 'a1', note: 'Call', ...past }))
  expect(out).toContain('no time was saved')
  expect(out).toContain('without them')
  expect(out).toContain('TIMEENTRY_059')
  expect(out).toContain('Reason text [redacted]')
  expect(out).not.toContain(sentinel)
})

test('no chat tool without a token', async ($, on) => {
  const m = engine(on)
  await $.session.start(session)
  expect(m.tools.length).toBe(0)
})
