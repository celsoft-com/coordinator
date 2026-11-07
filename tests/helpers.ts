/** What the tests share: temporary folders, a development folder like the user's, a fake Herdr, and a system built on them. */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { Bus } from '../src/lib/server/bus';
import { HerdrError, type HerdrService, type Pane, type RepoSpace, type Spot } from '../src/lib/server/herdr';
import { USER, type Session, type SessionInput } from '../src/lib/server/model';
import { System, type SystemOptions } from '../src/lib/server/system';
import type { Resources } from '../src/lib/view';
import { tmpPath } from './tmp';

export { tmpPath };

/** A machine with plenty of everything, which a test's server samples instead of the real one, so a busy machine never
 * makes the throttle hold its work. */
export const plenty = async (): Promise<Resources> => ({ memory: { available: 12, total: 16 }, swap: 0, disk: { free: 300, total: 500 }, load: { now: 1, cores: 8 } });

/** Turn the throttle off in a folder's config.toml, for a server a test runs as its own process, which samples the real machine. */
export function throttleOff(config: string): void {
	const toml = parseToml(readFileSync(config, 'utf8')) as { settings?: Record<string, unknown> };
	writeFileSync(config, stringifyToml({ ...toml, settings: { ...toml.settings, throttle: false } }));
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

/** A development folder like the user's: one clone, one plain folder, and one linked worktree (its .git is a file). */
export function devRoot(tmp: string): string {
	const root = join(tmp, 'Development');
	clone(join(root, 'repos', 'acme', 'api'));
	mkdirSync(join(root, 'repos', 'acme', 'notes'), { recursive: true });
	mkdirSync(join(root, 'repos', 'acme', 'wt'), { recursive: true });
	writeFileSync(join(root, 'repos', 'acme', 'wt', '.git'), 'gitdir: elsewhere\n');
	return root;
}

type Launched = [string, string, string, string[]];

/** The Herdr services, recorded instead of run: what the system asked of Herdr, and panes a test sets. */
export class FakeHerdr implements HerdrService {
	panesNow: Pane[];
	blocked: Set<string>;
	launched: Launched[] = [];
	relaunched: [string, string, string[]][] = [];
	inFolder: [string, string, string[]][] = [];
	woken: [string, string][] = [];
	dismissed: string[] = [];
	ended: string[] = [];
	closed: string[] = [];
	focused: string[] = [];
	terminals: [string, string][] = [];
	/** Why Herdr refuses to open a terminal, when a test makes it. */
	terminalRefusal: string | null = null;
	removed: [string, string, boolean][] = [];
	aligned: Spot[][] = [];
	/** The repo spaces named with each align, in step with aligned. */
	repoSpaces: RepoSpace[][] = [];
	integrated: string[] = [];
	fails = new Set<string>();

	constructor(panes: Pane[] = [], blocked: string[] = []) {
		this.panesNow = [...panes];
		this.blocked = new Set(blocked);
	}

	async panes(): Promise<Pane[]> {
		return this.panesNow;
	}

	async launchInWorktree(checkout: string, branch: string, path: string, argv: string[]): Promise<string> {
		this.launched.push([checkout, branch, path, argv]);
		return `w1:p${this.launched.length + 10}`;
	}

	async relaunchInWorktree(_checkout: string, branch: string, path: string, argv: string[]): Promise<string> {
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

	async dismiss(pane: string): Promise<void> {
		this.dismissed.push(pane);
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

	async focus(pane: string): Promise<string | null> {
		if (!this.panesNow.some((p) => p.id === pane)) return `pane.focus: no such pane ${pane}`;
		this.focused.push(pane);
		return null;
	}

	async terminal(checkout: string, repo: string): Promise<string> {
		if (this.terminalRefusal) throw new HerdrError(this.terminalRefusal);
		this.terminals.push([checkout, repo]);
		return `w1:p${this.terminals.length + 70}`;
	}

	async removeWorktree(_checkout: string, repo: string, branch: string, force = false): Promise<boolean> {
		this.removed.push([repo, branch, force]);
		return true;
	}

	async align(spots: Spot[], repos: RepoSpace[] = []): Promise<void> {
		this.aligned.push(spots);
		this.repoSpaces.push(repos);
	}

	async integrate(target: string): Promise<boolean> {
		this.integrated.push(target);
		return false;
	}

	async watch(onChange: (panes: Pane[]) => void): Promise<void> {
		onChange(this.panesNow);
	}
}

/** A system on a fresh bus and a development folder like the user's, with Herdr faked and launches off. */
export function makeSystem(tmp = tmpPath(), herdr = new FakeHerdr(), options: SystemOptions = {}): { system: System; herdr: FakeHerdr; tmp: string } {
	const state = join(tmp, 'state');
	const system = new System(new Bus(join(state, 'bus.json')), state, 'http://127.0.0.1:1', { herdr, launches: false, available: () => [], ...options });
	system.config.change({ development_root: devRoot(tmp) });
	return { system, herdr, tmp };
}

/** A skill folder: its SKILL.md with the description. */
export function skillFolder(folder: string, description: string): string {
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${folder.split('/').at(-1)}\ndescription: ${description}\n---\n\n# Skill\n`);
	return folder;
}

/** Realistic profiles, skill groups, and shared handlers, saved as the user does, with acme/api picking api-service. */
export async function seedSkills(system: System): Promise<void> {
	const save = (kind: string, name: string, change: Record<string, unknown>) => system.messaging.send(USER, 'profile_save', { kind, name, change });
	await save('skill_group', 'testing', { description: 'Reviewing and testing code.', skills: ['markdown-review', 'skill-dependencies'] });
	await save('skill_group', 'web', { description: 'Serving and deploying web pages.', skills: ['serve', 'artifacts'] });
	await save('skill_group', 'ci', { description: 'GitHub Actions workflows.', skills: ['github-actions'] });
	await save('skill_group', 'decisions', { description: 'Weighing a decision with the user.', skills: ['questions'] });
	for (const [name, event, description, text] of [
		['comment-endpoints', 'landed', 'Document new endpoints on the issue.', 'Comment the new endpoints on the issue, with an example request for each.'],
		['contract-tests', 'plan_approved', 'Every API change gets a contract test.', 'Write a contract test for each endpoint the plan changes before you change the endpoint.'],
		['dev-server-first', 'agent_started', 'See the page running before changing it.', 'Run the dev server with mise run dev and open it in Chrome before you change any page.'],
		['fix-failed-checks', 'pr_feedback', 'Fix a failed check from its log before anything else.', 'Read the failed check with gh run view --log-failed, fix it, and push again before answering any review.'],
		['read-the-readme', 'agent_started', "Start from the repo's own docs.", 'Read README.md and CLAUDE.md before anything else, and follow their conventions over your defaults.'],
		['rebase-then-land', 'land_refused', 'A behind branch rebases and tests before landing again.', 'Rebase onto the origin default branch, run the full test suite, and only then send land again.'],
		['screenshots', 'plan_approved', 'Phone and desktop screenshots of every changed page.', 'Before you ask to land, take phone and desktop screenshots of every page you changed and attach them to your done ask.\n\nName each file for its page and width.']
	])
		await save('handler', name, { event, description, text });
	await save('handler', 'style-reminder', {
		event: 'turn_ended', every: 10, description: 'Keep the writing style through a long session.',
		text: 'Reminder: follow the writing-style skill in everything you write for the user: one idea per line, plain words, no dashes.'
	});
	await save('profile', 'api-service', {
		description: 'API work: contract tests before landing, OpenAPI kept in step.', skill_groups: ['testing', 'ci'],
		handlers: [{ handler: 'contract-tests' }, { handler: 'fix-failed-checks' }, { handler: 'comment-endpoints' }, { handler: 'style-reminder' },
			{ event: 'turn_ended', every: 25, text: 'Reminder, {{turns}} turns in: every endpoint you change in {{repo}} needs its contract test before you ask to land.' },
			{ event: 'lead_given', text: 'Tell {{lead}} which endpoints in {{repo}} your branch already changes.' }]
	});
	await save('profile', 'web-app', {
		description: 'Svelte and Netlify work: web skills, screenshots before landing.', skill_groups: ['web', 'testing', 'decisions'],
		handlers: [
			{ handler: 'dev-server-first' }, { event: 'agent_started', text: 'Pages live in src/routes; never edit the generated files under build/.' },
			{ handler: 'screenshots' }, { handler: 'contract-tests' }, { handler: 'fix-failed-checks' },
			{ event: 'landed', text: 'Post the Netlify preview link on the issue, with a line on what changed for users.' }
		]
	});
	await system.repos.summaries();
	await system.messaging.send(USER, 'repo_settings', { repo: 'acme/api', settings: { profile: 'api-service' } });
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

/** What the bus's event Messages tell a slot, unread or read, oldest first: each event's words, in order. */
export function told(system: System, slot: string): string[] {
	return system.bus.messages().filter((m) => m.to === slot && m.type === 'event').flatMap((m) => (m.body.handlers as string[]) ?? []);
}
