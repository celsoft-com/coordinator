/** The Herdr layer against a fake Herdr on a real Unix socket: requests go out as Herdr's API names them, answers and events come back typed. */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { Herdr, HerdrApi, HerdrError, pane, Subscription, Transport, WorktreeBusy, type HerdrEvent, type Pane } from '../src/lib/server/herdr';
import { refusal, tmpPath } from './helpers';

type Json = Record<string, unknown>;

const PANES: Json[] = [
	{
		pane_id: 'w1:p1', workspace_id: 'w1', cwd: '/r', agent: 'claude', agent_status: 'working',
		agent_session: { value: 'sess-1' }, terminal_title_stripped: 'fixing tests'
	},
	{ pane_id: 'w1:p2', workspace_id: 'w1', cwd: '/r', agent: null }
];

interface FakeOptions {
	answers?: Record<string, Json>;
	events?: Json[];
	/** Keep a subscription open after its events, as a quiet Herdr does, instead of hanging up. */
	hold?: boolean;
}

/** Answers each request from a table, records it, and streams events to subscribers. */
class FakeHerdr {
	readonly requests: [string, Json][] = [];
	readonly answers: Record<string, Json>;
	readonly events: Json[];
	readonly hold: boolean;
	private readonly server: Server;
	private readonly sockets = new Set<Socket>();

	constructor(
		readonly path: string,
		options: FakeOptions = {}
	) {
		this.answers = options.answers ?? {};
		this.events = options.events ?? [];
		this.hold = options.hold ?? false;
		this.server = createServer((conn) => this.serve(conn));
	}

	listen(): Promise<void> {
		return new Promise((ok) => this.server.listen(this.path, () => ok()));
	}

	private serve(conn: Socket): void {
		this.sockets.add(conn);
		conn.on('close', () => this.sockets.delete(conn));
		// The client hangs up, as a subscriber does once it has what it waited for.
		conn.on('error', () => {});
		let buf = '';
		const onData = (chunk: Buffer) => {
			buf += chunk.toString();
			const nl = buf.indexOf('\n');
			if (nl < 0) return;
			conn.off('data', onData);
			const request = JSON.parse(buf.slice(0, nl));
			this.requests.push([request.method, request.params]);
			const write = (data: unknown) => conn.write(JSON.stringify(data) + '\n');
			if (request.method === 'events.subscribe') {
				write({ id: 'stream', result: { type: 'subscription_started' } });
				for (const event of this.events) write(event);
				if (!this.hold) conn.end();
				return;
			}
			const answer = this.answers[request.method] ?? {};
			write('error' in answer ? { id: request.id, error: answer.error } : { id: request.id, result: answer });
			conn.end();
		};
		conn.on('data', onData);
	}

	close(): Promise<void> {
		for (const s of this.sockets) s.destroy();
		return new Promise((ok) => this.server.close(() => ok()));
	}
}

// macOS caps a socket path near 100 characters, longer than the usual temp folders, so the fake gets a short one.
let folder: string;
let made: FakeHerdr[];

beforeEach(() => {
	folder = mkdtempSync('/tmp/h');
	made = [];
});

afterEach(async () => {
	for (const f of made) await f.close();
	rmSync(folder, { recursive: true, force: true });
});

async function fake(options: FakeOptions = {}): Promise<FakeHerdr> {
	const f = new FakeHerdr(join(folder, `${made.length}.sock`), options);
	made.push(f);
	await f.listen();
	return f;
}

function herdrFor(f: FakeHerdr): Herdr {
	return new Herdr(new HerdrApi(new Transport(f.path)));
}

test('panes come back typed', async () => {
	const f = await fake({ answers: { 'pane.list': { type: 'pane_list', panes: PANES } } });
	expect(await herdrFor(f).panes()).toEqual([
		pane('w1:p1', { workspace: 'w1', cwd: '/r', title: 'fixing tests', claudeSession: 'sess-1', state: 'working' }),
		pane('w1:p2', { workspace: 'w1', cwd: '/r' })
	]);
});

test("an agent runs in a new worktree nested under the repo's own workspace, its tab named for the repo", async () => {
	const f = await fake({
		answers: {
			'worktree.list': {
				source: { repo_root: '/r' },
				worktrees: [{ path: '/r', branch: 'main', is_linked_worktree: false, open_workspace_id: 'w1' }]
			},
			'worktree.open': { workspace: { workspace_id: 'w1' } },
			'worktree.create': { workspace: { workspace_id: 'w9' }, tab: { tab_id: 'w9:t1' } },
			'tab.create': { root_pane: { pane_id: 'w9:p5' } },
			'pane.list': { panes: [{ pane_id: 'w9:p1', tab_id: 'w9:t1' }, { pane_id: 'w9:p5', tab_id: 'w9:t2' }] },
			'pane.process_info': { process_info: { shell_pid: 10, foreground_process_group_id: 10 } }
		}
	});
	const p = await herdrFor(f).launchInWorktree('/r', 'web/login', '/dev/worktrees/web/login/acme/api', ['claude', "it's a task"]);
	expect(p).toBe('w9:p5');
	expect(f.requests).toEqual([
		['worktree.open', { cwd: '/r', path: '/r', focus: false }],
		['worktree.list', { cwd: '/r' }],
		['worktree.create', { cwd: '/r', branch: 'web/login', path: '/dev/worktrees/web/login/acme/api', label: 'web/login', focus: false }],
		['tab.create', { workspace_id: 'w9', cwd: '/dev/worktrees/web/login/acme/api', label: 'web/login', focus: false }],
		['pane.send_input', { pane_id: 'w9:p5', keys: ['Enter'], text: `cd /dev/worktrees/web/login/acme/api && claude 'it'"'"'s a task'` }],
		['pane.list', {}],
		['pane.process_info', { pane_id: 'w9:p1' }],
		['tab.close', { tab_id: 'w9:t1' }]
	]);
});

test("the repo's own workspace is Herdr's record of its main checkout, opened or adopted by its folder", async () => {
	const f = await fake({ answers: { 'worktree.open': { already_open: false, workspace: { workspace_id: 'w5' } } } });
	expect(await herdrFor(f).repoWorkspace('/r')).toBe('w5');
	expect(f.requests).toEqual([['worktree.open', { cwd: '/r', path: '/r', focus: false }]]);
});

test('a branch with a worktree is reused when no claude runs there', async () => {
	const f = await fake({
		answers: {
			'pane.list': { panes: [PANES[1]] },
			'worktree.list': {
				source: { repo_root: '/r', source_workspace_id: 'w1' },
				worktrees: [{ path: '/old/place', branch: 'web/login', is_linked_worktree: true, open_workspace_id: null }]
			},
			'worktree.open': { workspace: { workspace_id: 'w8' } },
			'tab.create': { root_pane: { pane_id: 'w8:p3' } }
		}
	});
	expect(await herdrFor(f).launchInWorktree('/r', 'web/login', '/new/place', ['claude'])).toBe('w8:p3');
	expect(f.requests).toContainEqual(['worktree.open', { cwd: '/r', path: '/old/place', label: 'web/login', focus: false }]);
	expect(f.requests.filter(([m, b]) => m.startsWith('worktree.') && 'workspace_id' in b)).toEqual([]);
	expect(f.requests.at(-1)![1].text).toBe('cd /old/place && claude');
});

test('a worktree already open gets a new tab in its workspace', async () => {
	const f = await fake({
		answers: {
			'pane.list': { panes: [] },
			'worktree.list': {
				source: { repo_root: '/r' },
				worktrees: [{ path: '/old/place', branch: 'web/login', is_linked_worktree: true, open_workspace_id: 'w7' }]
			},
			'worktree.open': { already_open: true, workspace: { workspace_id: 'w7' } },
			'tab.create': { root_pane: { pane_id: 'w7:p4' } }
		}
	});
	expect(await herdrFor(f).launchInWorktree('/r', 'web/login', '/new/place', ['claude'])).toBe('w7:p4');
	expect(f.requests).toContainEqual(['tab.create', { workspace_id: 'w7', cwd: '/old/place', label: 'web/login', focus: false }]);
});

test('an agent brought back up in a waiting pane gets its tab named for its track', async () => {
	const f = await fake({
		answers: {
			'pane.list': { panes: [{ pane_id: 'w7:p2', workspace_id: 'w7', tab_id: 'w7:t1', cwd: '/old/place', agent: null }] },
			'worktree.list': {
				source: { repo_root: '/r' },
				worktrees: [{ path: '/old/place', branch: 'web/login', is_linked_worktree: true, open_workspace_id: 'w7' }]
			},
			'worktree.open': { already_open: true, workspace: { workspace_id: 'w7' } },
			'pane.process_info': { process_info: { shell_pid: 10, foreground_process_group_id: 10 } }
		}
	});
	expect(await herdrFor(f).relaunchInWorktree('/r', 'web/login', '/new/place', ['claude'])).toBe('w7:p2');
	expect(f.requests).toContainEqual(['tab.rename', { tab_id: 'w7:t1', label: 'web/login' }]);
	expect(f.requests.some(([m]) => m === 'tab.create')).toBe(false);
});

const SPACES = {
	type: 'workspace_list',
	workspaces: [
		{ workspace_id: 'w1', label: 'api', worktree: { checkout_path: '/r', is_linked_worktree: false } },
		{ workspace_id: 'w7', label: 's/api', worktree: { checkout_path: '/wt', is_linked_worktree: true } },
		{ workspace_id: 'w8', label: 'mine', worktree: null }
	]
};

test("align names an agent's workspace for its track and its tab for its repo, and touches nothing else", async () => {
	const f = await fake({
		answers: {
			'pane.list': { panes: [
				{ pane_id: 'w7:p1', workspace_id: 'w7', tab_id: 'w7:t1', cwd: '/wt', agent: 'claude' },
				{ pane_id: 'w8:p1', workspace_id: 'w8', tab_id: 'w8:t1', cwd: '/x', agent: null }
			] },
			'workspace.list': SPACES,
			'tab.list': { tabs: [{ tab_id: 'w7:t1', workspace_id: 'w7', label: '1' }, { tab_id: 'w8:t1', workspace_id: 'w8', label: 'edit' }] }
		}
	});
	await herdrFor(f).align([{ pane: 'w7:p1', space: 'web/login', tab: 'api', nest: { checkout: '/r', path: '/wt' } }, { pane: 'gone', space: 'x', tab: 'y' }]);
	const writes = f.requests.filter(([m]) => !m.endsWith('.list'));
	expect(writes).toEqual([
		['workspace.rename', { workspace_id: 'w7', label: 'web/login' }],
		['tab.rename', { tab_id: 'w7:t1', label: 'api' }]
	]);
});

test("align names each repo's own space with its label, leaving worktrees, others, and right names alone", async () => {
	const f = await fake({
		answers: {
			'pane.list': { panes: [] },
			'workspace.list': { workspaces: [
				{ workspace_id: 'w1', label: 's/coordinator', worktree: { checkout_path: '/r', is_linked_worktree: false } },
				{ workspace_id: 'w2', label: 'web/login', worktree: { checkout_path: '/wt', is_linked_worktree: true } },
				{ workspace_id: 'w3', label: 'cc/pages', worktree: { checkout_path: '/p', is_linked_worktree: false } },
				{ workspace_id: 'w4', label: 'mine', worktree: { checkout_path: '/other', is_linked_worktree: false } }
			] },
			'tab.list': { tabs: [] }
		}
	});
	await herdrFor(f).align([], [{ checkout: '/r', label: 'cc/coordinator' }, { checkout: '/wt', label: 'no' }, { checkout: '/p', label: 'cc/pages' }, { checkout: '/none', label: 'x' }]);
	expect(f.requests.filter(([m]) => !m.endsWith('.list'))).toEqual([['workspace.rename', { workspace_id: 'w1', label: 'cc/coordinator' }]]);
});

test('align leaves names that are already right alone', async () => {
	const f = await fake({
		answers: {
			'pane.list': { panes: [{ pane_id: 'w9:p1', workspace_id: 'w9', tab_id: 'w9:t1', cwd: '/c', agent: 'claude' }] },
			'workspace.list': { workspaces: [{ workspace_id: 'w9', label: 'console', worktree: null }] },
			'tab.list': { tabs: [{ tab_id: 'w9:t1', workspace_id: 'w9', label: 'console' }] }
		}
	});
	await herdrFor(f).align([{ pane: 'w9:p1', space: 'console', tab: 'console' }]);
	expect(f.requests.filter(([m]) => !m.endsWith('.list'))).toEqual([]);
});

test("align nests a floating agent under its repo's workspace, adopting the workspace it runs in", async () => {
	const f = await fake({
		answers: {
			'pane.list': { panes: [{ pane_id: 'w8:p1', workspace_id: 'w8', tab_id: 'w8:t1', cwd: '/wt', agent: 'claude' }] },
			'workspace.list': { workspaces: [{ workspace_id: 'w8', label: 'web/login', worktree: null }] },
			'worktree.open': { already_open: true, workspace: { workspace_id: 'w8' } },
			'tab.list': { tabs: [{ tab_id: 'w8:t1', workspace_id: 'w8', label: 'api' }] }
		}
	});
	await herdrFor(f).align([{ pane: 'w8:p1', space: 'web/login', tab: 'api', nest: { checkout: '/r', path: '/wt' } }]);
	expect(f.requests.filter(([m]) => m === 'worktree.open' || m === 'pane.move')).toEqual([
		['worktree.open', { cwd: '/r', path: '/r', focus: false }],
		['worktree.open', { cwd: '/r', path: '/wt', label: 'web/login', focus: false }]
	]);
});

test("align moves an agent running elsewhere into its worktree's workspace, still running", async () => {
	const f = await fake({
		answers: {
			'pane.list': { panes: [{ pane_id: 'w3:p4', workspace_id: 'w3', tab_id: 'w3:t2', cwd: '/wt', agent: 'claude' }] },
			'workspace.list': { workspaces: [{ workspace_id: 'w3', label: 'mine', worktree: null }] },
			'worktree.open': { already_open: false, workspace: { workspace_id: 'w7' } },
			'tab.list': { tabs: [] }
		}
	});
	await herdrFor(f).align([{ pane: 'w3:p4', space: 'web/login', tab: 'api', nest: { checkout: '/r', path: '/wt' } }]);
	expect(f.requests).toContainEqual(['pane.move', { pane_id: 'w3:p4', destination: { type: 'new_tab', workspace_id: 'w7', label: 'api' }, focus: false }]);
});

test("Herdr's hooks for Claude are installed only when they are not current", async () => {
	const outdated = await fake({ answers: { 'integration.list': { integrations: [{ target: 'claude', state: 'outdated' }] } } });
	expect(await herdrFor(outdated).integrate('claude')).toBe(true);
	expect(outdated.requests.at(-1)).toEqual(['integration.install', { target: 'claude' }]);
	const current = await fake({ answers: { 'integration.list': { integrations: [{ target: 'claude', state: 'current' }] } } });
	expect(await herdrFor(current).integrate('claude')).toBe(false);
	expect(current.requests.map(([m]) => m)).toEqual(['integration.list']);
});

test("wake is false when Herdr refuses, and Herdr's message is kept", async () => {
	const f = await fake({ answers: { 'agent.prompt': { error: { code: 'agent_blocked', message: 'agent is blocked' } } } });
	expect(await herdrFor(f).wake('w1:p1', 'BUS: 1 new')).toBe(false);
	expect(f.requests).toEqual([
		['pane.read', { pane_id: 'w1:p1', source: 'visible', format: 'ansi', strip_ansi: false }],
		['agent.prompt', { target: 'w1:p1', text: 'BUS: 1 new' }]
	]);
	const e = await refusal(() => new HerdrApi(new Transport(f.path)).promptAgent('w1:p1', 'x'));
	expect(e).toBeInstanceOf(HerdrError);
	expect(e.message).toMatch('agent.prompt: agent is blocked');
});

test("wake types nothing over the user's draft in the prompt box, and is false so the waker tries again", async () => {
	const rule = '─'.repeat(20);
	const f = await fake({ answers: { 'pane.read': { type: 'pane_read', read: { text: `${rule}\n❯ half a thought\n${rule}\n` } } } });
	expect(await herdrFor(f).wake('w1:p1', 'BUS: 1 new')).toBe(false);
	expect(f.requests.map(([m]) => m)).toEqual(['pane.read']);
});

test('end exits claude then closes the pane', async () => {
	const f = await fake({ answers: { 'pane.list': { panes: [PANES[0]] } } });
	await herdrFor(f).end('w1:p1', 1);
	expect(f.requests.filter(([m]) => m !== 'pane.list').map(([m]) => m)).toEqual(['pane.send_keys', 'pane.send_input', 'pane.close']);
	expect(f.requests.find(([m]) => m === 'pane.send_input')![1]).toEqual({ pane_id: 'w1:p1', text: '/exit', keys: ['Enter'] });
});

test('end can leave the pane open and skips exit where no claude runs', async () => {
	const f = await fake({ answers: { 'pane.list': { panes: [PANES[1]] } } });
	await herdrFor(f).end('w1:p2', 1, false);
	expect(f.requests.filter(([m]) => m !== 'pane.list')).toEqual([]);
});

test('events come back typed and unknown kinds are skipped', async () => {
	const f = await fake({
		events: [
			{ event: 'pane_closed', data: { type: 'pane_closed', pane_id: 'w1:p1', workspace_id: 'w1' } },
			{ event: 'something_new', data: {} },
			{ event: 'pane_agent_status_changed', data: { pane_id: 'w1:p2', agent_status: 'idle' } }
		]
	});
	const got: HerdrEvent[] = [];
	for await (const e of new HerdrApi(new Transport(f.path)).subscribe([new Subscription('pane_closed')], () => false)) got.push(e);
	expect(got.map((e) => [e.kind, e.pane])).toEqual([
		['pane_closed', 'w1:p1'],
		['pane_agent_status_changed', 'w1:p2']
	]);
	expect(f.requests).toEqual([['events.subscribe', { subscriptions: [{ type: 'pane.closed' }] }]]);
});

test('a per-pane event needs its pane', () => {
	expect(() => new Subscription('pane_agent_status_changed')).toThrow(/one pane/);
	expect(new Subscription('pane_agent_status_changed', 'w1:p1').wire()).toEqual({ type: 'pane.agent_status_changed', pane_id: 'w1:p1' });
});

test('watch hands over every pane at start and on each change', async () => {
	const f = await fake({ answers: { 'pane.list': { panes: PANES } }, events: [{ event: 'pane_closed', data: { pane_id: 'w1:p2' } }] });
	const seen: Pane[][] = [];
	await herdrFor(f).watch((panes) => seen.push(panes), () => seen.length >= 2);
	expect(seen.length).toBe(2);
	expect(seen[0][0].claudeSession).toBe('sess-1');
	const subscribed = f.requests.find(([m]) => m === 'events.subscribe')![1].subscriptions;
	expect(subscribed).toContainEqual({ type: 'pane.closed' });
	expect(subscribed).toContainEqual({ type: 'pane.agent_status_changed', pane_id: 'w1:p1' });
});

test('no Herdr is an error, not a hang', async () => {
	const e = await refusal(() => new HerdrApi(new Transport(join(tmpPath(), 'none.sock'))).panes());
	expect(e).toBeInstanceOf(HerdrError);
	expect(e.message).toMatch("Herdr's socket");
});

test('a worktree another Session is working in is refused', async () => {
	const worktree = join(tmpPath(), 'wt');
	mkdirSync(join(worktree, 'src'), { recursive: true });
	const other = { ...PANES[0], cwd: join(worktree, 'src'), agent_session: { value: 'someone-else' } };
	const f = await fake({
		answers: {
			'pane.list': { panes: [other] },
			'worktree.list': {
				source: { repo_root: '/r', source_workspace_id: 'w1' },
				worktrees: [{ path: worktree, branch: 'web/login', is_linked_worktree: true, open_workspace_id: 'w7' }]
			},
			'worktree.open': { workspace: { workspace_id: 'w1' } }
		}
	});
	const e = await refusal(() => herdrFor(f).launchInWorktree('/r', 'web/login', '/new/place', ['claude']));
	expect(e).toBeInstanceOf(WorktreeBusy);
	expect(e.message).toMatch('someone-else');
	expect((e as WorktreeBusy).sessions).toEqual(['someone-else']);
	expect(f.requests.some(([m]) => m === 'tab.create' || m === 'pane.send_input')).toBe(false);
});

test('a worktree with only our own Session in it is taken back', async () => {
	const worktree = join(tmpPath(), 'wt');
	mkdirSync(worktree);
	const ours = { ...PANES[0], cwd: worktree, agent_session: { value: 'mine' } };
	const f = await fake({
		answers: {
			'pane.list': { panes: [ours] },
			'worktree.list': {
				source: { repo_root: '/r', source_workspace_id: 'w1' },
				worktrees: [{ path: worktree, branch: 'k', is_linked_worktree: true, open_workspace_id: 'w7' }]
			},
			'worktree.open': { workspace: { workspace_id: 'w7' } },
			'tab.create': { root_pane: { pane_id: 'w7:p9' } }
		}
	});
	expect(await herdrFor(f).launchInWorktree('/r', 'k', '/x', ['claude'], new Set(['mine']))).toBe('w7:p9');
	expect((await herdrFor(f).running('mine'))?.id).toBe('w1:p1');
	expect(await herdrFor(f).running('nobody')).toBeNull();
});

test('an event stream keeps reading after a quiet second', async () => {
	const f = await fake({ events: [], hold: true });
	let done = false;
	const got: HerdrEvent[] = [];
	const listening = (async () => {
		for await (const e of new HerdrApi(new Transport(f.path)).subscribe([new Subscription('pane_closed')], () => done)) got.push(e);
	})();
	await new Promise((r) => setTimeout(r, 2500));
	done = true;
	const ended = await Promise.race([listening.then(() => true), new Promise((r) => setTimeout(() => r(false), 5000))]);
	expect(ended).toBe(true);
	expect(got).toEqual([]);
});

test.each([
	[[{ pane_id: 'a', tab_id: 't' }, { pane_id: 'b', tab_id: 't' }], { shell_pid: 1, foreground_process_group_id: 1 }],
	[[{ pane_id: 'a', tab_id: 't' }], { shell_pid: 1, foreground_process_group_id: 7 }],
	[[{ pane_id: 'a', tab_id: 't', agent: 'claude', agent_session: { value: 's' } }], { shell_pid: 1, foreground_process_group_id: 1 }]
])('a default tab split by a layout or running something is kept (%#)', async (panes, info) => {
	const f = await fake({ answers: { 'pane.list': { panes }, 'pane.process_info': { process_info: info } } });
	expect(await herdrFor(f).closeIfBare('t')).toBe(false);
	expect(f.requests.some(([m]) => m === 'tab.close')).toBe(false);
});

test("the console's folder gets a workspace of its own, and a tab there, the workspace's first one closed", async () => {
	const f = await fake({
		answers: {
			'pane.list': { panes: [] },
			'workspace.create': { workspace: { workspace_id: 'w5' } },
			'tab.create': { root_pane: { pane_id: 'w5:p2' } }
		}
	});
	expect(await herdrFor(f).launchInFolder('/c', 'console', ['claude'])).toBe('w5:p2');
	expect(f.requests).toContainEqual(['workspace.create', { cwd: '/c', label: 'console', focus: false }]);
	expect(f.requests).toContainEqual(['tab.create', { workspace_id: 'w5', cwd: '/c', label: 'console', focus: false }]);
	expect(f.requests.at(-1)).toEqual(['pane.send_input', { pane_id: 'w5:p2', keys: ['Enter'], text: 'cd /c && claude' }]);
});

test('a bare shell already in the folder runs the console, with no new workspace', async () => {
	const f = await fake({
		answers: {
			'pane.list': { panes: [{ pane_id: 'w5:p1', workspace_id: 'w5', tab_id: 'w5:t1', cwd: '/c', agent: null }] },
			'pane.process_info': { process_info: { shell_pid: 10, foreground_process_group_id: 10 } }
		}
	});
	expect(await herdrFor(f).launchInFolder('/c', 'console', ['claude'])).toBe('w5:p1');
	expect(f.requests.map(([m]) => m)).toEqual(['pane.list', 'pane.process_info', 'pane.send_input']);
});

test("a repo's terminal reuses a bare shell on its checkout in the repo's workspace, and focuses it", async () => {
	const f = await fake({
		answers: {
			'worktree.open': { already_open: true, workspace: { workspace_id: 'w1' } },
			'pane.list': { panes: [
				{ pane_id: 'w2:p1', workspace_id: 'w2', tab_id: 'w2:t1', cwd: '/r', agent: null },
				{ pane_id: 'w1:p1', workspace_id: 'w1', tab_id: 'w1:t1', cwd: '/r', agent: 'claude', agent_session: { value: 's' } },
				{ pane_id: 'w1:p2', workspace_id: 'w1', tab_id: 'w1:t2', cwd: '/r', agent: null }
			] },
			'pane.process_info': { process_info: { shell_pid: 10, foreground_process_group_id: 10 } }
		}
	});
	expect(await herdrFor(f).terminal('/r', 'acme/api')).toBe('w1:p2');
	expect(f.requests.filter(([m]) => m === 'tab.create')).toEqual([]);
	expect(f.requests.at(-1)).toEqual(['pane.focus', { pane_id: 'w1:p2' }]);
});

test("a repo's terminal opens a new tab on its checkout when no shell there is free", async () => {
	const f = await fake({
		answers: {
			'worktree.open': { already_open: true, workspace: { workspace_id: 'w1' } },
			'pane.list': { panes: [{ pane_id: 'w1:p1', workspace_id: 'w1', tab_id: 'w1:t1', cwd: '/r', agent: null }] },
			'pane.process_info': { process_info: { shell_pid: 10, foreground_process_group_id: 12 } },
			'tab.create': { root_pane: { pane_id: 'w1:p3' } }
		}
	});
	expect(await herdrFor(f).terminal('/r', 'acme/api')).toBe('w1:p3');
	expect(f.requests).toContainEqual(['tab.create', { workspace_id: 'w1', cwd: '/r', label: 'acme/api', focus: false }]);
	expect(f.requests.at(-1)).toEqual(['pane.focus', { pane_id: 'w1:p3' }]);
});

test("focus switches Herdr to the pane, and says why once Herdr refuses", async () => {
	const f = await fake({ answers: { 'pane.focus': { error: { code: 'pane_not_found', message: 'no such pane' } } } });
	expect(await herdrFor(f).focus('w1:p9')).toContain('no such pane');
	expect(f.requests).toEqual([['pane.focus', { pane_id: 'w1:p9' }]]);
	const ok = await fake();
	expect(await herdrFor(ok).focus('w1:p1')).toBeNull();
	expect(ok.requests).toEqual([['pane.focus', { pane_id: 'w1:p1' }]]);
});

test('a Claude Session that shows in its pane has come up', async () => {
	const f = await fake({ answers: { 'pane.list': { panes: PANES } } });
	expect(await herdrFor(f).waitFor('w1:p1', 'sess-1', 0)).toBe(true);
});

test("Claude running with no session yet, as on its folder-trust screen, has come up once the wait ends", async () => {
	const f = await fake({ answers: { 'pane.list': { panes: [{ pane_id: 'w1:p3', workspace_id: 'w1', agent: 'claude', agent_session: null }] } } });
	const panes = await herdrFor(f).panes();
	expect(panes[0]).toMatchObject({ claude: true, claudeSession: null });
	expect(await herdrFor(f).waitFor('w1:p3', 'sess-9', 0)).toBe(true);
});

test('a pane with no Claude, another Session, or no pane at all has not come up', async () => {
	const f = await fake({ answers: { 'pane.list': { panes: PANES } } });
	const h = herdrFor(f);
	expect(await h.waitFor('w1:p2', 'sess-9', 0)).toBe(false);
	expect(await h.waitFor('w1:p1', 'sess-9', 0)).toBe(false);
	expect(await h.waitFor('w1:p7', 'sess-9', 0)).toBe(false);
});
