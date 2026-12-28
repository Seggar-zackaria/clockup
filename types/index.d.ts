export type Item = { id: string; name: string }
export type Task = Item & { list: Item | null; status: string }
export type Timer = { id: string; task: Task | null; start: number }
export type Snapshot = { timer: Timer | null; at: number }
export type Selection = { task: Task; auto: boolean }
export type Check = { task: Item; missing: string[] }
export type Mention = { task: Task; hit: boolean; at: number }
export type Screen = {
  busy: string
  error: string
  note: string
  muted: boolean
  teams: Item[]
  team: Item | null
  status: Snapshot | null
  selected: Selection | null
  recent: Task[]
  assigned: Task[] | null
  list: Item | null
  checks: Mention[]
  detail: Check | null
  mentionPage: number
  query: string
  tab: 'tasks' | 'new'
}

declare module 'claude-code' {
  interface PluginState {
    'clickup-timer': { screen: Screen }
  }
}
