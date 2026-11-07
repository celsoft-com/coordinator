/** What the system asks of Herdr, in its own terms: what is in each pane, launching a command in a new tab, waking or
 * ending the agent in a pane, and watching for changes. Built only on the typed API. */

import { realpathSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { get } from '../log';
import { HerdrApi, Subscription } from './api';
import type { Pane } from './pane';
import { draftIn } from './prompt';
import { HerdrError } from './transport';
import type { EventKind } from './types';

const LOG = get('herdr');
const END_SECONDS = 20;
const START_SECONDS = 60;
const RESYNC_SECONDS = 10;
const CHANGES: EventKind[] = [
	'pane_created', 'pane_closed', 'pane_updated', 'pane_exited', 'pane_agent_detected', 'tab_created', 'tab_closed'
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A Claude Session is already running in the worktree for that branch, from this server or another. */
export class WorktreeBusy extends HerdrError {
	constructor(
		readonly branch: string,
		readonly path: string,
		readonly sessions: string[]
	) {
		super(`a Claude Session is already working on branch ${branch} in ${path}: ${sessions.join(', ')}`);
	}
}

/** Where a slot's agent runs: its worktree's workspace and folder, and the default tab of a workspace just made. */
interface Place {
	workspace: string;
	path: string;
	newTab: string | null;
}

/** Where one of the system's panes belongs and what it is called: its workspace's label and its tab's, and for an agent
 * in a repo's worktree, the checkouts that place it under its repo's workspace. */
export interface Spot {
	pane: string;
	space: string;
	tab: string;
	nest?: { checkout: string; path: string };
}

/** What the system needs of Herdr; tests stand in a fake for it. */
export interface HerdrService {
	panes(): Promise<Pane[]>;
	launchInWorktree(checkout: string, branch: string, path: string, argv: string[], ours?: Set<string>): Promise<string>;
	relaunchInWorktree(checkout: string, branch: string, path: string, argv: string[], ours?: Set<string>): Promise<string>;
	launchInFolder(folder: string, label: string, argv: string[]): Promise<string>;
	waitFor(pane: string, claudeSession: string, seconds?: number): Promise<boolean>;
	running(claudeSession: string): Promise<Pane | null>;
	wake(pane: string, text: string): Promise<boolean>;
	dismiss(pane: string): Promise<void>;
	end(pane: string, seconds?: number, close?: boolean): Promise<void>;
	close(pane: string): Promise<void>;
	focus(pane: string): Promise<string | null>;
	terminal(checkout: string, repo: string): Promise<string>;
	removeWorktree(checkout: string, repo: string, branch: string, force?: boolean, ours?: Set<string>): Promise<boolean>;
	closeWorktree(checkout: string, branch: string): Promise<boolean>;
	align(spots: Spot[]): Promise<void>;
	integrate(target: string): Promise<boolean>;
	watch(onChange: (panes: Pane[]) => void, stop: () => boolean): Promise<void>;
}

function real(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function inside(folder: string, path: string): boolean {
	const rel = relative(folder, path);
	return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/'));
}


const shellQuote = (s: string) => (/^[A-Za-z0-9_\-./=:@%+,]+$/.test(s) ? s : `'${s.replace(/'/g, `'"'"'`)}'`);

export class Herdr implements HerdrService {
	readonly api: HerdrApi;

	constructor(api?: HerdrApi) {
		this.api = api ?? new HerdrApi();
	}

	panes(): Promise<Pane[]> {
		return this.api.panes();
	}

	/** The workspace of the repo's worktree for branch, nested under the repo's own and labelled with the branch: an existing
	 * worktree's (which must have no Claude Session but ours in it), or one Herdr makes. */
	async place(checkout: string, branch: string, path: string, ours: Set<string> = new Set()): Promise<Place> {
		await this.repoWorkspace(checkout);
		const existing = (await this.api.worktrees(checkout)).branch(branch);
		if (!existing) {
			const made = await this.api.createWorktree(checkout, branch, path, branch);
			return { workspace: made.workspace, path, newTab: made.tab };
		}
		const busy = (await this.sessionsIn(existing.path)).filter((s) => !ours.has(s));
		if (busy.length) throw new WorktreeBusy(branch, existing.path, busy);
		return { workspace: await this.api.openWorktree(checkout, existing.path, branch), path: existing.path, newTab: null };
	}

	/** Run the command in a tab of its own, labelled with branch, in the repo's worktree for branch (see place). Returns its pane. */
	async launchInWorktree(checkout: string, branch: string, path: string, argv: string[], ours: Set<string> = new Set()): Promise<string> {
		const where = await this.place(checkout, branch, path, ours);
		// A tab of its own: The user's Herdr layout may replace the panes a new workspace opens with.
		const pane = await this.api.createTab(where.workspace, where.path, branch);
		await this.run(pane, where.path, argv);
		if (where.newTab) await this.closeIfBare(where.newTab);
		return pane;
	}

	/** Run the command in the worktree for branch again: in an empty pane there if one is waiting, else in a new tab. */
	async relaunchInWorktree(checkout: string, branch: string, path: string, argv: string[], ours: Set<string> = new Set()): Promise<string> {
		const where = await this.place(checkout, branch, path, ours);
		let pane = where.newTab ? null : await this.barePane(where.workspace);
		if (pane) await this.labelTab(pane, branch);
		else {
			pane = await this.api.createTab(where.workspace, where.path, branch);
			if (where.newTab) await this.closeIfBare(where.newTab);
		}
		await this.run(pane, where.path, argv);
		return pane;
	}

	/** Run the command in a plain folder, not a repo's worktree: in a pane there running nothing but its shell, else in a new
	 * tab of the workspace open on it, made when there is none. Returns its pane. */
	async launchInFolder(folder: string, label: string, argv: string[]): Promise<string> {
		const root = real(folder);
		const there = (await this.panes()).filter((p) => p.workspace && p.cwd && real(p.cwd) === root);
		let pane: string | null = null;
		for (const p of there) if (!p.claudeSession && (await this.api.isBareShell(p.id))) pane ??= p.id;
		if (!pane) {
			const made = there[0]?.workspace ? null : await this.api.createWorkspace(folder, label);
			// A tab of its own: The user's Herdr layout may replace the panes a new workspace opens with.
			pane = await this.api.createTab(made ?? there[0].workspace!, folder, label);
			if (made) for (const p of await this.panes()) if (p.workspace === made && p.id !== pane && p.tab) await this.closeIfBare(p.tab);
		}
		await this.run(pane, folder, argv);
		return pane;
	}

	/** A pane in the workspace running nothing but its shell, ready to run a command. */
	async barePane(workspace: string): Promise<string | null> {
		for (const p of await this.panes())
			if (p.workspace === workspace && !p.claudeSession && (await this.api.isBareShell(p.id))) return p.id;
		return null;
	}

	/** Whether the Claude Session came up in the pane: it shows there within seconds, or at the end Claude runs there with no
	 * session yet, waiting on a screen before its prompt such as folder trust. False once the pane is gone. */
	async waitFor(pane: string, claudeSession: string, seconds = START_SECONDS): Promise<boolean> {
		const deadline = Date.now() + seconds * 1000;
		for (;;) {
			const found = (await this.panes()).find((p) => p.id === pane);
			if (!found) return false;
			if (found.claudeSession === claudeSession) return true;
			if (Date.now() >= deadline) return found.claude && !found.claudeSession;
			await sleep(1000);
		}
	}

	/** Close a tab we caused to open, only while it is one pane running nothing but its shell. */
	async closeIfBare(tab: string): Promise<boolean> {
		const panes = (await this.panes()).filter((p) => p.tab === tab);
		if (panes.length !== 1 || panes[0].claudeSession || !(await this.api.isBareShell(panes[0].id))) return false;
		await this.api.closeTab(tab);
		return true;
	}

	/** The pane a Claude Session is running in, if it is running anywhere in Herdr. */
	async running(claudeSession: string): Promise<Pane | null> {
		return (await this.panes()).find((p) => p.claudeSession === claudeSession) ?? null;
	}

	/** The Claude Sessions running in any pane inside folder. */
	async sessionsIn(folder: string): Promise<string[]> {
		const root = real(folder);
		return (await this.panes()).filter((p) => p.claudeSession && p.cwd && inside(root, real(p.cwd))).map((p) => p.claudeSession!);
	}

	/** The repo's own workspace, on its main checkout, where its worktrees' workspaces nest: the one open there (a plain one
	 * is adopted), made when there is none. No agent runs in it. */
	repoWorkspace(checkout: string): Promise<string> {
		return this.api.openWorktree(checkout, checkout);
	}

	/** Put each pane where it belongs, with its names: an agent's workspace nested under its repo's, the pane moved there
	 * running if it is elsewhere, then any workspace or tab label that differs set again. Panes Herdr no longer has are
	 * skipped, and nothing else is touched. */
	async align(spots: Spot[]): Promise<void> {
		const [panes, spaces] = await Promise.all([this.panes(), this.api.workspaces()]);
		const byId = new Map(panes.map((p) => [p.id, p]));
		const spaceOf = new Map(spaces.map((w) => [w.id, w]));
		for (const spot of spots) {
			const p = byId.get(spot.pane);
			if (!p?.workspace || !spot.nest) continue;
			const { checkout, path } = spot.nest;
			const here = spaceOf.get(p.workspace);
			const nested = here?.linked && here.checkout && real(here.checkout) === real(path);
			const parent = spaces.some((w) => !w.linked && w.checkout && real(w.checkout) === real(checkout));
			if (nested && parent) continue;
			await this.repoWorkspace(checkout);
			const workspace = await this.api.openWorktree(checkout, path, spot.space);
			if (workspace !== p.workspace) await this.api.movePane(p.id, workspace, spot.tab);
		}
		const [now, labels, tabs] = await Promise.all([this.panes(), this.api.workspaces(), this.api.tabs()]);
		const label = new Map(labels.map((w) => [w.id, w.label]));
		const tabLabel = new Map(tabs.map((t) => [t.id, t.label]));
		const where = new Map(now.map((p) => [p.id, p]));
		for (const spot of spots) {
			const p = where.get(spot.pane);
			if (p?.workspace && label.get(p.workspace) !== spot.space) {
				await this.api.renameWorkspace(p.workspace, spot.space);
				label.set(p.workspace, spot.space);
			}
			if (p?.tab && tabLabel.get(p.tab) !== spot.tab) await this.api.renameTab(p.tab, spot.tab);
		}
	}

	/** Install or update Herdr's hooks for an agent when they are missing or outdated; whether it did. */
	async integrate(target: string): Promise<boolean> {
		if ((await this.api.integration(target)) === 'current') return false;
		await this.api.installIntegration(target);
		return true;
	}

	private async labelTab(pane: string, label: string): Promise<void> {
		const tab = (await this.panes()).find((p) => p.id === pane)?.tab;
		if (tab) await this.api.renameTab(tab, label);
	}

	async run(pane: string, cwd: string, argv: string[]): Promise<void> {
		await this.api.sendInput(pane, `cd ${shellQuote(cwd)} && ${argv.map(shellQuote).join(' ')}`, ['Enter']);
	}

	/** Submit text to the agent in a pane; false while the user has a draft in its prompt box, so it is never typed over, or when
	 * Herdr refuses, as it does while the agent is on a Dialog. */
	async wake(pane: string, text: string): Promise<boolean> {
		try {
			if (draftIn(await this.api.screen(pane))) return false;
			await this.api.promptAgent(pane, text);
			return true;
		} catch (e) {
			if (e instanceof HerdrError) return false;
			throw e;
		}
	}

	/** Close the Dialog the agent in a pane is on, as Escape does, leaving it at rest. */
	async dismiss(pane: string): Promise<void> {
		await this.api.sendKeys(pane, 'Escape');
	}

	/** End the Claude Session in a pane, then close the pane unless told not to; the Session stays on disk to resume. */
	async end(pane: string, seconds = END_SECONDS, close = true): Promise<void> {
		const hasClaude = async () => (await this.panes()).some((p) => p.id === pane && p.claudeSession);
		if (await hasClaude()) {
			await this.api.sendKeys(pane, 'Escape');
			await this.api.sendInput(pane, '/exit', ['Enter']);
			const deadline = Date.now() + seconds * 1000;
			while (Date.now() < deadline && (await hasClaude())) await sleep(1000);
		}
		if (close) await this.close(pane);
	}

	/** Switch Herdr to the pane: null once it has, else why Herdr refused, as it does once the pane is gone. */
	async focus(pane: string): Promise<string | null> {
		try {
			await this.api.focusPane(pane);
			return null;
		} catch (e) {
			if (e instanceof HerdrError) return e.message;
			throw e;
		}
	}

	/** A shell on the repo's main checkout, in the repo's workspace, focused: one running nothing there already, else a new tab.
	 * Returns its pane. */
	async terminal(checkout: string, repo: string): Promise<string> {
		const workspace = await this.repoWorkspace(checkout);
		const root = real(checkout);
		let pane: string | null = null;
		for (const p of await this.panes())
			if (!pane && p.workspace === workspace && p.cwd && real(p.cwd) === root && !p.claudeSession && (await this.api.isBareShell(p.id))) pane = p.id;
		pane ??= await this.api.createTab(workspace, checkout, repo);
		await this.api.focusPane(pane);
		return pane;
	}

	/** Close a pane, unless it is already gone. */
	async close(pane: string): Promise<void> {
		if ((await this.panes()).some((p) => p.id === pane)) await this.api.closePane(pane);
	}

	/** Remove the repo's worktree for branch through Herdr, its folder included; false when it has none. Refused while a
	 * Claude Session not in ours runs in it. */
	async removeWorktree(checkout: string, repo: string, branch: string, force = false, ours: Set<string> = new Set()): Promise<boolean> {
		const existing = (await this.api.worktrees(checkout)).branch(branch);
		if (!existing) return false;
		const busy = (await this.sessionsIn(existing.path)).filter((s) => !ours.has(s));
		if (busy.length) throw new WorktreeBusy(branch, existing.path, busy);
		await this.api.removeWorktree(existing.workspace ?? (await this.api.openWorktree(checkout, existing.path, branch)), force);
		return true;
	}

	/** Close the workspace open on the repo's worktree for branch, leaving its folder; false when none is open. Refused while
	 * a Claude Session runs in it. */
	async closeWorktree(checkout: string, branch: string): Promise<boolean> {
		const existing = (await this.api.worktrees(checkout)).branch(branch);
		if (!existing?.workspace) return false;
		const busy = await this.sessionsIn(existing.path);
		if (busy.length) throw new WorktreeBusy(branch, existing.path, busy);
		await this.api.closeWorkspace(existing.workspace);
		return true;
	}

	/** Call onChange with every pane at start, on each change Herdr reports, and every RESYNC_SECONDS, until stop() is true. */
	async watch(onChange: (panes: Pane[]) => void, stop: () => boolean): Promise<void> {
		while (!stop()) {
			try {
				const panes = await this.panes();
				onChange(panes);
				const subs = [...CHANGES.map((k) => new Subscription(k)), ...panes.map((p) => new Subscription('pane_agent_status_changed', p.id))];
				const deadline = Date.now() + RESYNC_SECONDS * 1000;
				for await (const _ of this.api.subscribe(subs, () => stop() || Date.now() > deadline)) break;
			} catch (e) {
				LOG.warning('watching Herdr: %s; trying again', (e as Error).message);
				await sleep(3000);
			}
		}
	}
}
