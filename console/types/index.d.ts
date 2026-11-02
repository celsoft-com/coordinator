/** One slot as the pane shows it. */
export type SlotRow = { slot: string; state: string; status: string | null }

/** One open issue as the pane shows it. */
export type IssueRow = { issue: string; title: string; holder: string | null }

/** What the pane last read from the bus. */
export type BusView = {
  slots: SlotRow[]
  issues: IssueRow[]
  unread: number
  senders: string[]
  at: string
  error: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'coordinator-console': { view: Shaped<BusView | null> }
  }
}
