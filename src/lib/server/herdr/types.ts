/** Herdr's own names, exactly as its API schema spells them. */

export const AGENT_STATES = ['idle', 'working', 'blocked', 'done', 'unknown'] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export const EVENT_KINDS = [
	'tab_created', 'tab_closed', 'tab_renamed', 'tab_moved', 'tab_focused',
	'pane_created', 'pane_closed', 'pane_updated', 'pane_focused', 'pane_moved', 'pane_output_changed', 'pane_exited',
	'pane_agent_detected', 'pane_agent_status_changed',
	'workspace_created', 'workspace_updated', 'workspace_metadata_updated', 'workspace_closed', 'workspace_renamed',
	'workspace_moved', 'workspace_reordered', 'workspace_focused',
	'worktree_created', 'worktree_opened', 'worktree_removed', 'layout_updated'
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** The name a subscription uses: Herdr spells events pane_closed but subscribes to them as pane.closed. */
export function subscriptionName(kind: EventKind): string {
	return kind.replace('_', '.');
}

/** Herdr only lets these be heard for one pane at a time. */
export function perPane(kind: EventKind): boolean {
	return kind === 'pane_agent_status_changed' || kind === 'pane_output_changed';
}
