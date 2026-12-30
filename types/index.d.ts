export type Item = { id: string; name: string }
// parent.name is empty until the parent itself has been read.
export type Task = Item & { list: Item | null; status: string; parent?: Item; done?: boolean }
export type Timer = { id: string; task: Task | null; start: number }
export type Snapshot = { timer: Timer | null; at: number }
export type Selection = { task: Task; auto: boolean }
export type Check = { task: Item; missing: string[] }
export type Mention = { task: Task; hit: boolean; at: number }
// One space and one folder are open at a time. '' is none.
export type Picker = { spaces: Item[]; space: string; folder: string; folders: Item[]; lists: Item[]; inFolder: Item[] }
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
  tab: 'tasks' | 'mentions' | 'settings'
  open: Task | null
  subs: Record<string, Task[]>
  all: boolean
  picker: Picker | null
}

declare module 'claude-code' {
  interface PluginState {
    'clickup-timer': { screen: Shaped<Screen> }
  }
}
