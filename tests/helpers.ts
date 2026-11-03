/** What the tests share: temporary folders, a development folder like Sean's, a fake Herdr, and a system built on them. */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bus } from '../src/lib/server/bus';
import type { HerdrService, Pane } from '../src/lib/server/herdr';
import type { Session, SessionInput } from '../src/lib/server/model';
import { System, type SystemOptions } from '../src/lib/server/system';

export function tmpPath(): string {
	return mkdtempSync(join(tmpdir(), 'coord-test-'));
}

/** A real git repository, with one commit unless asked for none. */
export function clone(path: string, commit = true): string {
	if (!existsSync(join(path, '.git'))) {
		mkdirSync(path, { recursive: true });
		execFileSync('git', ['init', '-q', '-b', 'main', path]);
		if (commit) execFileSync('git', ['-C', path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init']);
	}
	return path;
}

/** A development folder like Sean's: one clone, one plain folder, and one linked worktree (its .git is a file). */
export function devRoot(tmp: string): string {
	const root = join(tmp, 'Development');
	clone(join(root, 'repos', 'acme', 'api'));
	mkdirSync(join(root, 'repos', 'acme', 'notes'), { recursive: true });
	mkdirSync(join(root, 'repos', 'acme', 'wt'), { recursive: true });
	writeFileSync(join(root, 'repos', 'acme', 'wt', '.git'), 'gitdir: elsewhere\n');
	return root;
}

type Launched = [string, string, string, string, string[]];

/** The Herdr services, recorded instead of run: what the system asked of Herdr, and panes a test sets. */
export class FakeHerdr implements HerdrService {
	panesNow: Pane[];
	blocked: Set<string>;
	launched: Launched[] = [];
	relaunched: [string, string, string[]][] = [];
	inFolder: [string, string, string[]][] = [];
	woken: [string, string][] = [];
	ended: string[] = [];
	closed: string[] = [];
	focused: string[] = [];
	removed: [string, string, boolean][] = [];
	fails = new Set<string>();

	constructor(panes: Pane[] = [], blocked: string[] = []) {
		this.panesNow = [...panes];
		this.blocked = new Set(blocked);
	}

	async panes(): Promise<Pane[]> {
		return this.panesNow;
	}

	async launchInWorktree(checkout: string, repo: string, branch: string, path: string, argv: string[]): Promise<string> {
		this.launched.push([checkout, repo, branch, path, argv]);
		return `w1:p${this.launched.length + 10}`;
	}

	async relaunchInWorktree(_checkout: string, _repo: string, branch: string, path: string, argv: string[]): Promise<string> {
		this.relaunched.push([branch, path, argv]);
		return `w1:p${this.relaunched.length + 50}`;
	}

	async launchInFolder(folder: string, label: string, argv: string[]): Promise<string> {
		this.inFolder.push([folder, label, argv]);
		return `w9:p${this.inFolder.length + 90}`;
	}

	async wake(pane: string, text: string): Promise<boolean> {
		if (this.blocked.has(pane)) return false;
		this.woken.push([pane, text]);
		return true;
	}

	/** Whether a launched Claude comes up: a test lists the ids that fail to. */
	async waitFor(_pane: string, claudeSession: string): Promise<boolean> {
		return !this.fails.has(claudeSession);
	}

	async running(claudeSession: string): Promise<Pane | null> {
		return this.panesNow.find((p) => p.claudeSession === claudeSession) ?? null;
	}

	async end(pane: string, _seconds?: number, close = true): Promise<void> {
		this.ended.push(pane);
		if (close) this.closed.push(pane);
	}

	async close(pane: string): Promise<void> {
		this.closed.push(pane);
	}

	async focus(pane: string): Promise<boolean> {
		if (!this.panesNow.some((p) => p.id === pane)) return false;
		this.focused.push(pane);
		return true;
	}

	async removeWorktree(_checkout: string, repo: string, branch: string, force = false): Promise<boolean> {
		this.removed.push([repo, branch, force]);
		return true;
	}

	async watch(onChange: (panes: Pane[]) => void): Promise<void> {
		onChange(this.panesNow);
	}
}

/** A system on a fresh bus and a development folder like Sean's, with Herdr faked and launches off. */
export function makeSystem(tmp = tmpPath(), herdr = new FakeHerdr(), options: SystemOptions = {}): { system: System; herdr: FakeHerdr; tmp: string } {
	const state = join(tmp, 'state');
	const system = new System(new Bus(join(state, 'bus.json')), state, 'http://127.0.0.1:1', { herdr, launches: false, ...options });
	system.config.change({ development_root: devRoot(tmp) });
	return { system, herdr, tmp };
}

/** The hash of the one commit in the development folder's acme/api, short as an agent might send it, and in full. */
export function apiCommit(system: System): { short: string; full: string } {
	const full = execFileSync('git', ['-C', system.repos.checkout('acme/api'), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
	return { short: full.slice(0, 7), full };
}

export function add(system: System, id: string, fields: Partial<SessionInput> = {}): Session {
	return system.bus.addSession({ id, ...fields });
}

/** The error a promise or call fails with, for matching its message. */
export async function refusal(act: () => unknown): Promise<Error> {
	try {
		await act();
	} catch (e) {
		return e as Error;
	}
	throw new Error('expected a refusal, but it succeeded');
}
