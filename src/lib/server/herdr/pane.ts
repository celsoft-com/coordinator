/** One Herdr pane in the system's terms. */

import { AGENT_STATES, type AgentState } from './types';

/** claude is whether Herdr sees Claude running in the pane, even before it reports a session (as on its folder-trust
 * screen); claudeSession is set once it has; state is Herdr's word for it. */
export interface Pane {
	id: string;
	claude: boolean;
	workspace: string | null;
	cwd: string | null;
	title: string | null;
	claudeSession: string | null;
	state: AgentState;
	tab: string | null;
}

export function pane(id: string, fields: Partial<Omit<Pane, 'id'>> = {}): Pane {
	return { id, claude: !!fields.claudeSession, workspace: null, cwd: null, title: null, claudeSession: null, state: 'unknown', tab: null, ...fields };
}

export function paneOf(raw: Record<string, unknown>): Pane {
	const session = raw.agent === 'claude' ? ((raw.agent_session as { value?: string } | null)?.value ?? null) : null;
	const status = raw.agent_status as string | undefined;
	return pane(raw.pane_id as string, {
		claude: raw.agent === 'claude',
		workspace: (raw.workspace_id as string) ?? null,
		cwd: (raw.cwd as string) ?? null,
		title: (raw.terminal_title_stripped as string) || null,
		claudeSession: session,
		state: status && (AGENT_STATES as readonly string[]).includes(status) ? (status as AgentState) : 'unknown',
		tab: (raw.tab_id as string) ?? null
	});
}
