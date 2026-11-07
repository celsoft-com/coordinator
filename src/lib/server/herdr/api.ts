/** Herdr's API, typed: one method per call the system makes, and subscriptions that yield typed Events. */

import { paneOf, type Pane } from './pane';
import { HerdrError, Transport } from './transport';
import { EVENT_KINDS, perPane, subscriptionName, type EventKind } from './types';

type Json = Record<string, unknown>;

/** An event kind to hear, for every pane, or for one pane where Herdr requires it. */
export class Subscription {
	constructor(
		readonly kind: EventKind,
		readonly pane: string | null = null
	) {
		if (perPane(kind) && !pane) throw new Error(`${kind} is heard for one pane at a time`);
	}

	wire(): Json {
		return { type: subscriptionName(this.kind), ...(this.pane ? { pane_id: this.pane } : {}) };
	}
}

/** One Herdr event: its kind, the pane and workspace it is about, and its data. */
export interface HerdrEvent {
	kind: EventKind;
	pane: string | null;
	workspace: string | null;
	data: Json;
}

export function eventOf(envelope: Json): HerdrEvent {
	const data = (envelope.data as Json) ?? {};
	const inner = (data.pane as Json) ?? {};
	return {
		kind: envelope.event as EventKind,
		pane: (data.pane_id as string) || (inner.pane_id as string) || null,
		workspace: (data.workspace_id as string) || (inner.workspace_id as string) || null,
		data
	};
}

/** One checkout of a repo as Herdr lists it: the main checkout or a linked worktree, and the workspace it is open in. */
export interface Worktree {
	path: string;
	branch: string | null;
	linked: boolean;
	workspace: string | null;
}

/** A repo's checkouts. */
export class Worktrees {
	constructor(
		readonly repoRoot: string,
		readonly checkouts: Worktree[]
	) {}

	static of(raw: Json): Worktrees {
		const source = (raw.source as Json) ?? {};
		const list = (raw.worktrees as Json[]) ?? [];
		return new Worktrees(
			(source.repo_root as string) ?? '',
			list.map((w) => ({
				path: w.path as string,
				branch: (w.branch as string) ?? null,
				linked: Boolean(w.is_linked_worktree),
				workspace: (w.open_workspace_id as string) ?? null
			}))
		);
	}

	branch(name: string): Worktree | null {
		return this.checkouts.find((w) => w.linked && w.branch === name) ?? null;
	}
}

/** A worktree Herdr just made: the workspace it opened in, and that workspace's first tab. */
export interface NewWorktree {
	workspace: string;
	tab: string;
}

/** A Herdr workspace: its label, and the checkout Herdr recorded for it, if it is a repo's space. A recorded main
 * checkout is a repo's space; a recorded linked worktree nests under it. */
export interface Space {
	id: string;
	label: string;
	checkout: string | null;
	linked: boolean;
}

export interface Tab {
	id: string;
	workspace: string;
	label: string;
}

/** Whether Herdr's hooks for an agent are installed and up to date. */
export type IntegrationState = 'not_installed' | 'current' | 'outdated';

export class HerdrApi {
	readonly transport: Transport;

	constructor(transport?: Transport) {
		this.transport = transport ?? new Transport();
	}

	async panes(): Promise<Pane[]> {
		const result = await this.transport.call('pane.list', {});
		return ((result.panes as Json[]) ?? []).map(paneOf);
	}

	/** A new tab, unfocused; its first pane's id. */
	async createTab(workspace: string | null, cwd: string, label: string): Promise<string> {
		const tab = await this.transport.call('tab.create', { workspace_id: workspace, cwd, label, focus: false });
		const pane = ((tab.root_pane as Json) ?? {}).pane_id as string | undefined;
		if (!pane) throw new HerdrError(`tab.create gave no pane: ${JSON.stringify(tab)}`);
		return pane;
	}

	/** A new unfocused workspace in cwd; its id. */
	async createWorkspace(cwd: string, label: string): Promise<string> {
		const made = await this.transport.call('workspace.create', { cwd, label, focus: false });
		return (made.workspace as Json).workspace_id as string;
	}

	/** A repo's checkouts, found from its main checkout's folder: git runs there, so a workspace whose record is stale
	 * cannot break it. */
	async worktrees(checkout: string): Promise<Worktrees> {
		return Worktrees.of(await this.transport.call('worktree.list', { cwd: checkout }));
	}

	/** A linked worktree of the repo, on a new branch, opened in a workspace of its own nested under the repo's. */
	async createWorktree(checkout: string, branch: string, path: string, label: string): Promise<NewWorktree> {
		const made = await this.transport.call('worktree.create', { cwd: checkout, branch, path, label, focus: false });
		return { workspace: (made.workspace as Json).workspace_id as string, tab: (made.tab as Json).tab_id as string };
	}

	async workspaces(): Promise<Space[]> {
		const result = await this.transport.call('workspace.list', {});
		return ((result.workspaces as Json[]) ?? []).map((w) => {
			const tree = (w.worktree as Json | null) ?? null;
			return {
				id: w.workspace_id as string,
				label: (w.label as string) ?? '',
				checkout: (tree?.checkout_path as string) ?? null,
				linked: Boolean(tree?.is_linked_worktree)
			};
		});
	}

	async renameWorkspace(workspace: string, label: string): Promise<void> {
		await this.transport.call('workspace.rename', { workspace_id: workspace, label });
	}

	async tabs(): Promise<Tab[]> {
		const result = await this.transport.call('tab.list', {});
		return ((result.tabs as Json[]) ?? []).map((t) => ({ id: t.tab_id as string, workspace: t.workspace_id as string, label: (t.label as string) ?? '' }));
	}

	async renameTab(tab: string, label: string): Promise<void> {
		await this.transport.call('tab.rename', { tab_id: tab, label });
	}

	/** Move a pane, running as it is, into a new tab of the workspace. */
	async movePane(pane: string, workspace: string, label: string): Promise<void> {
		await this.transport.call('pane.move', { pane_id: pane, destination: { type: 'new_tab', workspace_id: workspace, label }, focus: false });
	}

	async integration(target: string): Promise<IntegrationState | null> {
		const result = await this.transport.call('integration.list', {});
		const found = ((result.integrations as Json[]) ?? []).find((i) => i.target === target);
		return found ? (found.state as IntegrationState) : null;
	}

	async installIntegration(target: string): Promise<void> {
		await this.transport.call('integration.install', { target });
	}

	/** Whether the pane runs nothing but its shell: its foreground process group is the shell's own. */
	async isBareShell(pane: string): Promise<boolean> {
		const info = (await this.transport.call('pane.process_info', { pane_id: pane })).process_info as Json;
		return info.foreground_process_group_id === info.shell_pid;
	}

	/** Remove the linked worktree open in workspace, its folder included; its branch stays. */
	async removeWorktree(workspace: string, force: boolean): Promise<void> {
		await this.transport.call('worktree.remove', { workspace_id: workspace, force });
	}

	async closeWorkspace(workspace: string): Promise<void> {
		await this.transport.call('workspace.close', { workspace_id: workspace });
	}

	async closeTab(tab: string): Promise<void> {
		await this.transport.call('tab.close', { tab_id: tab });
	}

	/** A checkout of the repo, its main checkout or a linked worktree, open in a workspace Herdr records as that checkout:
	 * the one already open on it (a plain one is adopted, keeping what runs in it), else a new one, nested under the repo's
	 * own, which Herdr opens too when there is none. Labelled, when a label is given. That workspace's id. */
	async openWorktree(checkout: string, path: string, label?: string): Promise<string> {
		const opened = await this.transport.call('worktree.open', { cwd: checkout, path, ...(label ? { label } : {}), focus: false });
		return (opened.workspace as Json).workspace_id as string;
	}

	async sendInput(pane: string, text = '', keys: string[] = []): Promise<void> {
		await this.transport.call('pane.send_input', { pane_id: pane, text, keys });
	}

	async sendKeys(pane: string, ...keys: string[]): Promise<void> {
		await this.transport.call('pane.send_keys', { pane_id: pane, keys });
	}

	/** Bring the pane to the front: its workspace, its tab, and the pane itself. */
	async focusPane(pane: string): Promise<void> {
		await this.transport.call('pane.focus', { pane_id: pane });
	}

	async closePane(pane: string): Promise<void> {
		await this.transport.call('pane.close', { pane_id: pane });
	}

	/** The pane's visible screen, with its styling as ANSI escapes. */
	async screen(pane: string): Promise<string> {
		const result = await this.transport.call('pane.read', { pane_id: pane, source: 'visible', format: 'ansi', strip_ansi: false });
		return (((result.read as Json) ?? {}).text as string | undefined) ?? '';
	}

	/** Herdr refuses (agent_blocked) while the agent is on a Dialog, before typing anything. */
	async promptAgent(pane: string, text: string): Promise<void> {
		await this.transport.call('agent.prompt', { target: pane, text });
	}

	/** Each Event for the subscriptions, until Herdr hangs up or stop() is true. */
	async *subscribe(subscriptions: Subscription[], stop: () => boolean): AsyncGenerator<HerdrEvent> {
		for await (const message of this.transport.stream('events.subscribe', { subscriptions: subscriptions.map((s) => s.wire()) }, stop))
			if ((EVENT_KINDS as readonly unknown[]).includes(message.event)) yield eventOf(message);
	}
}
