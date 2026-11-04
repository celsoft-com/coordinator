import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Bus, tokenHash } from '../src/lib/server/bus';
import { tmpPath } from './helpers';

test('Sessions Sean started himself in an older bus are dropped on load', () => {
	const path = join(tmpPath(), 'bus.json');
	writeFileSync(
		path,
		JSON.stringify({
			sessions: {
				a: { id: 'a', track: 'work', kind: 'agent', repo: 'acme/api', wired: false },
				u: { id: 'u', track: 'mine', kind: 'user', title: 'my work', cwd: '/x' }
			}
		})
	);
	expect(new Bus(path).sessions().map((s) => s.id)).toEqual(['a']);
});

test('the bus survives a restart, typed', () => {
	const path = join(tmpPath(), 'bus.json');
	const bus = new Bus(path);
	bus.addSession({ id: 'a', token: tokenHash('t') });
	bus.record('sean', 'a', 'message', { to: 'a', text: 'hi' });
	const again = new Bus(path);
	expect(again.session('a').state).toBe('starting');
	expect(again.pending('a').map((m) => [m.from, m.body.text])).toEqual([['sean', 'hi']]);
	expect(readFileSync(path, 'utf8')).toContain('"from": "sean"');
	expect(again.byToken('t')?.id).toBe('a');
	expect(again.byToken('nope')).toBeNull();
});

test('a bad state value is refused', () => {
	const bus = new Bus(null);
	bus.addSession({ id: 'a' });
	expect(() => bus.updateSession('a', { state: 'sleeping' as never })).toThrow();
});

test('a bus from before tracks and slots, naming tracks "key", is refused until converted', () => {
	const path = join(tmpPath(), 'bus.json');
	writeFileSync(path, JSON.stringify({ sessions: { a: { id: 'a', key: 'web/login', repo: 'acme/api' } } }));
	expect(() => new Bus(path)).toThrow(/convert it before serving it/);
});

test('a saved bus.json loads with every record intact', () => {
	const path = join(tmpPath(), 'bus.json');
	const saved = {
		sessions: {
			s1: {
				id: 's1', track: 'web/login', type: 'free', parent: 'sean', task: 't', repo: 'acme/api', cwd: '/w', pane: 'w1:p1', workspace: 'w1',
				token: 'h', state: 'idle', stage: 'building', status: 'busy', status_at: '2026-01-01T00:00:00+00:00', started: '2026-01-01T00:00:00+00:00',
				ended: null, adopted: false, idle_since: null, leash: 'gated', keep_open: false, landed_at: null, lead: null, prompts: [],
				finishing: { link: null, note: 'Nothing to push', about: 'acme/api#fix', commit: null }
			}
		},
		messages: [{ id: 1, at: '2026-01-01T00:00:00+00:00', from: 'sean', to: 'acme/api@web/login', type: 'message', body: { text: 'x' }, delivered: null, started: null }],
		seq: 1,
		issues: {
			'acme/api#fix': { repo: 'acme/api', slug: 'fix', title: 'Fix', type: 'bug', description: '', state: 'open', state_at: '2026-01-01T00:00:00+00:00', opened_by: 'sean', opened_at: '2026-01-01T00:00:00+00:00',
				rank: 0, holder: null, request: null, comments: [], plan: null, closed_by: null, closed_at: null, closing_note: null, landed: false, blocked_by: [], followers: ['acme/web'] }
		},
		catalog_fingerprint: 'abc',
		settings: { wake_retry_seconds: 30 },
		throttle: { level: 'soft', held: [], next_held: 3, pausing: { slot: 'acme/api@web/login', session: 's1', asked: '2026-01-01T00:00:00+00:00' }, last: 'closed idle acme/api@x', told: ['disk'] },
		stages: [{ name: 'rebasing', usage: 'Rebasing.', added_by: 'acme/api@web/login', added_at: '2026-01-01T00:00:00+00:00' }],
		repos: {
			'acme/api': { repo: 'acme/api', path: '/d/repos/acme/api', default_branch: 'main', added: '2026-01-01T00:00:00+00:00', added_by: 'sean', imported: true, settings: { landing: 'push', pre_land: 'mise run test', post_land: null } }
		},
		notices: ['landing-through-the-bus'],
		landings: {
			'acme/api@web/login': {
				slot: 'acme/api@web/login', repo: 'acme/api', branch: 'web/login', end: false, method: 'pr', commit: 'c1', base: 'b1', commits: ['c1 fix it'],
				title: 'Fix it', body: '', about: 'acme/api#fix', state: 'pr_open', reason: null, link: 'https://github.com/acme/api/pull/4', pr: 4,
				account: 'acme-bot', auto_merge: true, seen: ['r1'], checks: 'PENDING', mergeable: 'MERGEABLE', touched_at: '2026-01-01T00:00:00+00:00',
				polled_at: '2026-01-01T00:00:00+00:00', at: '2026-01-01T00:00:00+00:00', updated_at: '2026-01-01T00:00:00+00:00'
			}
		},
		work_prs: [
			{ slot: 'acme/api@web/login', repo: 'acme/api', head: 'web/login', base: 'main', title: 'Preview', about: 'acme/api#fix', number: 5,
				link: 'https://github.com/acme/api/pull/5', account: 'acme-bot', state: 'open', reason: null, at: '2026-01-01T00:00:00+00:00', updated_at: '2026-01-01T00:00:00+00:00' }
		],
		follower_requests: [
			{ id: 1, lead: 'acme/api@web/login', repo: 'acme/web', type: 'free', task: 'Build the page', existing: false, state: 'pending', note: null,
				at: '2026-01-01T00:00:00+00:00', answered_at: null }
		]
	};
	writeFileSync(path, JSON.stringify(saved));
	const bus = new Bus(path);
	bus.setSettings({});
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(saved);
});

test("a repo saved before repo settings loads with its landing carried into its settings", () => {
	const path = join(tmpPath(), 'bus.json');
	const repo = { repo: 'acme/api', path: '/d/repos/acme/api', default_branch: 'main', added: '2026-01-01T00:00:00+00:00', added_by: 'sean', imported: true };
	writeFileSync(path, JSON.stringify({ sessions: {}, messages: [], seq: 0, repos: { 'acme/api': { ...repo, landing: 'pr' }, 'acme/web': { ...repo, repo: 'acme/web' } } }));
	const bus = new Bus(path);
	expect(bus.repo('acme/api')).toEqual({ ...repo, settings: { landing: 'pr', pre_land: null, post_land: null } });
	expect(bus.repo('acme/web')!.settings).toEqual({ landing: null, pre_land: null, post_land: null });
});
