/** The Herdr layer, the only code that knows Herdr, in three layers: the socket transport, the typed API of calls and
 * events, and the services the system uses. Everything goes through Herdr's socket API, never the herdr command. */

export { eventOf, HerdrApi, Subscription, Worktrees, type HerdrEvent, type IntegrationState, type Space, type Tab, type Worktree } from './api';
export { claudeHooks } from './integration';
export { pane, paneOf, type Pane } from './pane';
export { Herdr, WorktreeBusy, type HerdrService, type RepoSpace, type Spot } from './service';
export { HerdrError, isHerdrError, Transport } from './transport';
export type { AgentState, EventKind } from './types';
