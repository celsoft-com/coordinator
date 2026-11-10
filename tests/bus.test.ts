import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { expect, test } from 'vitest';
import { Bus, tokenHash } from '../src/lib/server/bus';
import { FORMAT, upgrade } from '../src/lib/server/upgrades';
import { tmpPath } from './helpers';

test('Sessions the user started themselves in an older bus are dropped on load', () => {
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
	bus.record('user', 'a', 'message', { to: 'a', text: 'hi' });
	const again = new Bus(path);
	expect(again.session('a').state).toBe('starting');
	expect(again.pending('a').map((m) => [m.from, m.body.text])).toEqual([['user', 'hi']]);
	expect(readFileSync(path, 'utf8')).toContain('"from": "user"');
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
				id: 's1', track: 'web/login', type: 'free', profile: 'release', parent: 'user', task: 't', repo: 'acme/api', cwd: '/w', pane: 'w1:p1', workspace: 'w1',
				token: 'h', state: 'idle', stage: 'building', status: 'busy', status_at: '2026-01-01T00:00:00+00:00', started: '2026-01-01T00:00:00+00:00',
				ended: null, adopted: false, cleanup_offered: false, idle_since: null, turns: 0, leash: 'gated', properties: [], badges: [], keep_open: false, landed_at: null, lead: null,
				finishing: { link: null, note: 'Nothing to push', about: 'acme/api#fix', commit: null, also: [] }
			}
		},
		messages: [{ id: 1, at: '2026-01-01T00:00:00+00:00', from: 'user', to: 'acme/api@web/login', type: 'message', body: { text: 'x' }, delivered: null, started: null, via: null }],
		seq: 1,
		issues: {
			'acme/api#fix': { repo: 'acme/api', slug: 'fix', title: 'Fix', type: 'bug', description: '', state: 'open', state_at: '2026-01-01T00:00:00+00:00', opened_by: 'user', opened_at: '2026-01-01T00:00:00+00:00',
				rank: 0, holder: null, request: null, comments: [], plans: [], closed_by: null, closed_at: null, closing_note: null, landed: false, blocked_by: [], followers: ['acme/web'], links: [] }
		},
		catalog_fingerprint: 'abc',
		settings: { idle_warning_minutes: 30 },
		throttle: { level: 'soft', held: [], next_held: 3, pausing: { slot: 'acme/api@web/login', session: 's1', asked: '2026-01-01T00:00:00+00:00' }, last: 'closed idle acme/api@x', told: ['disk'] },
		stages: [{ name: 'rebasing', usage: 'Rebasing.', added_by: 'acme/api@web/login', added_at: '2026-01-01T00:00:00+00:00' }],
		repos: {
			'acme/api': { repo: 'acme/api', path: '/d/repos/acme/api', default_branch: 'main', added: '2026-01-01T00:00:00+00:00', added_by: 'user', imported: true, settings: { profile: 'web-app', landing: 'push', pre_land: 'node scripts/test.mjs', during_land: null, during_every: '2', post_land: null } }
		},
		logins: {
			ada: { login: 'ada', ssh_key: '/keys/id_ed25519_github_ada', name: 'Ada Lovelace', email: 'ada@acme.example', orgs: ['acme'], added: '2026-01-01T00:00:00+00:00', imported: true }
		},
		notices: ['landing-through-the-bus'],
		groupings: { 'acme/api': { at: '2026-11-06T16:00:00+00:00', weighed: ['fix', 'csv'], groups: [{ issues: ['fix', 'csv'], why: 'Both are quick fixes.' }] } },
		landings: {
			'acme/api@web/login': {
				slot: 'acme/api@web/login', repo: 'acme/api', branch: 'web/login', end: false, method: 'pr', commit: 'c1', base: 'b1', commits: ['c1 fix it'],
				title: 'Fix it', body: '', summary: 'Fixes it.', built: 'A fix.', challenges: '', rebase: false, revised: false, change: null, about: 'acme/api#fix', also: [], state: 'pr_open', reason: null, link: 'https://github.com/acme/api/pull/4', pr: 4,
				account: 'acme-bot', seen: ['r1'], checks: 'PENDING', mergeable: 'MERGEABLE', touched_at: '2026-01-01T00:00:00+00:00',
				polled_at: '2026-01-01T00:00:00+00:00', during: null, at: '2026-01-01T00:00:00+00:00', updated_at: '2026-01-01T00:00:00+00:00'
			}
		},
		work_prs: [
			{ slot: 'acme/api@web/login', repo: 'acme/api', head: 'web/login', base: 'main', title: 'Preview', about: 'acme/api#fix', number: 5,
				link: 'https://github.com/acme/api/pull/5', account: 'acme-bot', state: 'open', reason: null, at: '2026-01-01T00:00:00+00:00', updated_at: '2026-01-01T00:00:00+00:00' }
		],
		follower_requests: [
			{ id: 1, lead: 'acme/api@web/login', repo: 'acme/web', type: 'free', task: 'Build the page', existing: false, state: 'pending', note: null,
				at: '2026-01-01T00:00:00+00:00', answered_at: null }
		],
		skills: {
			profiles: { 'web-app': { name: 'web-app', description: 'Web work.', skill_groups: ['web'], skills: ['questions'], handlers: [{ handler: 'screenshots' }, { event: 'landed', text: 'Post the link.' }] } },
			skill_groups: { web: { name: 'web', description: '', skills: ['netlify', 'serve'] } },
			handlers: { screenshots: { name: 'screenshots', description: 'Screens.', event: 'plan_approved', text: 'Take screenshots.' } },
			actions: { release: { name: 'release', description: '', label: 'Release', view: 'repo', task: 'Release {{repo}}.', profile: 'web-app', repos: ['acme/api'] } }
		}
	};
	writeFileSync(path, JSON.stringify(saved));
	const records = join(path, '..');
	const bus = new Bus(path, { records });
	const { settings, skills, ...rest } = saved;
	const api = rest.repos['acme/api'];
	const { profile: _, ...apiSettings } = api.settings;
	const moving_profiles = [{
		name: 'web-app', description: 'Web work.', skills: { extra: ['serve', 'questions'] }, on_for: ['acme/api'],
		handlers: [{ name: 'screenshots', event: 'plan_approved', text: 'Take screenshots.' }, { name: 'landed', event: 'landed', text: 'Post the link.' }],
		actions: [{ name: 'release', description: '', label: 'Release', view: 'repo', task: 'Release {{repo}}.' }]
	}];
	const upgraded = { ...rest, repos: { 'acme/api': { ...api, settings: { ...apiSettings, pre_land: 'scripts/test.mjs', order: ['web-app'], defaults: 'on' } } }, moving_profiles, format: FORMAT, served: null };
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(upgraded);
	expect(parseToml(readFileSync(join(path, '..', 'config.toml'), 'utf8'))).toEqual({ format: FORMAT, settings });
	expect(JSON.parse(readFileSync(`${path}.format-0.bak`, 'utf8'))).toEqual(saved);
	expect(bus.storedSettings()).toEqual(settings);
	expect(new Bus(path, { records }).skills()).toEqual({ attachments: {} });
	expect(new Bus(path, { records }).movingProfiles()).toEqual(moving_profiles);
	new Bus(path, { records }).setSettings({});
	expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(upgraded);
});

test('a setting removed before Homes is left out of config.toml', () => {
	const path = join(tmpPath(), 'state', 'bus.json');
	mkdirSync(join(path, '..'), { recursive: true });
	writeFileSync(path, JSON.stringify({ sessions: {}, messages: [], seq: 0, settings: { idle_warning_minutes: 60, remote_control_for_sean: true } }));
	new Bus(path);
	expect(parseToml(readFileSync(join(path, '..', 'config.toml'), 'utf8'))).toEqual({ format: FORMAT, settings: { idle_warning_minutes: 60 } });
});

test('settings are saved in config.toml, keeping its other tables, and never in bus.json', () => {
	const tmp = tmpPath();
	const config = join(tmp, 'config.toml');
	writeFileSync(config, `format = ${FORMAT}\n[server]\nweb_port = 9000\n`);
	const bus = new Bus(join(tmp, 'bus.json'));
	bus.addSession({ id: 'a' });
	bus.setSettings({ idle_warning_minutes: 45 });
	expect(parseToml(readFileSync(config, 'utf8'))).toEqual({ format: FORMAT, server: { web_port: 9000 }, settings: { idle_warning_minutes: 45 } });
	expect(new Bus(join(tmp, 'bus.json')).storedSettings()).toEqual({ idle_warning_minutes: 45 });
	expect(readFileSync(join(tmp, 'bus.json'), 'utf8')).not.toContain('idle_warning_minutes');
});

test('stored files are readable and writable by their owner alone', () => {
	const tmp = tmpPath();
	const bus = new Bus(join(tmp, 'state', 'bus.json'), { config: join(tmp, 'config.toml') });
	bus.addSession({ id: 'a' });
	bus.setSettings({ idle_warning_minutes: 45 });
	expect(statSync(join(tmp, 'state', 'bus.json')).mode & 0o777).toBe(0o600);
	expect(statSync(join(tmp, 'config.toml')).mode & 0o777).toBe(0o600);
});

test('paths are stored anchored at the coordinator folder, the development folder, or home, and loaded absolute', () => {
	const tmp = tmpPath();
	const dev = join(tmp, 'Dev');
	mkdirSync(join(dev, 'repos'), { recursive: true });
	const root = join(tmp, 'coord');
	const path = join(root, '.coord', 'state', 'bus.json');
	const bus = new Bus(path, { config: join(root, '.coord', 'config.toml'), root });
	bus.setSettings({ development_root: dev });
	bus.addSession({ id: 'a', cwd: join(dev, 'worktrees', 't', 'acme', 'api') });
	bus.addSession({ id: 'c', cwd: join(root, '.coord', 'state', 'console') });
	bus.addSession({ id: 'h', cwd: join(homedir(), 'elsewhere') });
	bus.putRepo({ repo: 'acme/api', path: join(dev, 'repos', 'acme', 'api'), default_branch: 'main', added_by: 'user' });
	const stored = JSON.parse(readFileSync(path, 'utf8'));
	expect(stored.sessions.a.cwd).toBe('$DEVELOPMENT/worktrees/t/acme/api');
	expect(stored.sessions.c.cwd).toBe('$COORDINATOR_ROOT/.coord/state/console');
	expect(stored.sessions.h.cwd).toBe('~/elsewhere');
	expect(stored.repos['acme/api'].path).toBe('$DEVELOPMENT/repos/acme/api');
	const again = new Bus(path, { config: join(root, '.coord', 'config.toml'), root });
	expect(again.session('a').cwd).toBe(join(dev, 'worktrees', 't', 'acme', 'api'));
	expect(again.session('c').cwd).toBe(join(root, '.coord', 'state', 'console'));
	expect(again.repo('acme/api')!.path).toBe(join(dev, 'repos', 'acme', 'api'));
});

test('a moved coordinator folder finds its paths at the new place', () => {
	const tmp = tmpPath();
	const root = join(tmp, 'one');
	const bus = new Bus(join(root, '.coord', 'state', 'bus.json'), { config: join(root, '.coord', 'config.toml'), root });
	bus.addSession({ id: 'c', cwd: join(root, '.coord', 'state', 'console') });
	const moved = join(tmp, 'two');
	mkdirSync(join(moved, '.coord', 'state'), { recursive: true });
	for (const f of ['state/bus.json', 'config.toml'])
		if (existsSync(join(root, '.coord', f))) writeFileSync(join(moved, '.coord', f), readFileSync(join(root, '.coord', f)));
	const there = new Bus(join(moved, '.coord', 'state', 'bus.json'), { config: join(moved, '.coord', 'config.toml'), root: moved });
	expect(there.session('c').cwd).toBe(join(moved, '.coord', 'state', 'console'));
});

test('files from a newer coordinator are refused, naming the backups an older one can use', () => {
	const tmp = tmpPath();
	const path = join(tmp, 'bus.json');
	writeFileSync(path, JSON.stringify({ format: FORMAT + 1, sessions: {} }));
	writeFileSync(`${path}.format-${FORMAT}.bak`, '{}');
	expect(() => new Bus(path)).toThrow(new RegExp(`format ${FORMAT + 1}.*newer.*bus.json.format-${FORMAT}.bak`));
	expect(JSON.parse(readFileSync(path, 'utf8')).format).toBe(FORMAT + 1);
});

test('an upgrade that fails leaves the files as they were and writes no backup', () => {
	const tmp = tmpPath();
	const path = join(tmp, 'bus.json');
	const old = JSON.stringify({ sessions: { a: { id: 'a', key: 'web/login' } }, settings: { idle_warning_minutes: 30 } });
	writeFileSync(path, old);
	expect(() => new Bus(path)).toThrow(/convert it before serving it/);
	expect(readFileSync(path, 'utf8')).toBe(old);
	expect(readdirSync(tmp)).toEqual(['bus.json']);
});

test('a bus already at this format is loaded without a backup', () => {
	const tmp = tmpPath();
	const path = join(tmp, 'bus.json');
	new Bus(path).addSession({ id: 'a' });
	new Bus(path).addSession({ id: 'b' });
	expect(readdirSync(tmp).filter((f) => f.endsWith('.bak'))).toEqual([]);
});

test("a repo saved before repo settings loads with its landing carried into its settings", () => {
	const path = join(tmpPath(), 'bus.json');
	const repo = { repo: 'acme/api', path: '/d/repos/acme/api', default_branch: 'main', added: '2026-01-01T00:00:00+00:00', added_by: 'user', imported: true };
	writeFileSync(path, JSON.stringify({ sessions: {}, messages: [], seq: 0, repos: { 'acme/api': { ...repo, landing: 'pr' }, 'acme/web': { ...repo, repo: 'acme/web' } } }));
	const bus = new Bus(path);
	expect(bus.repo('acme/api')).toEqual({ ...repo, settings: { order: [], defaults: 'on', landing: 'pr', pre_land: null, during_land: null, during_every: '2', post_land: null } });
	expect(bus.repo('acme/web')!.settings).toEqual({ order: [], defaults: 'on', landing: null, pre_land: null, during_land: null, during_every: '2', post_land: null });
});

test('a bus saved before profiles loads with none', () => {
	const path = join(tmpPath(), 'bus.json');
	writeFileSync(path, JSON.stringify({ sessions: {}, messages: [], seq: 0 }));
	const skills = new Bus(path).skills();
	expect(skills).toEqual({ attachments: {} });
});

test('a bus from before User Skills by kind stops loading the harness, keeping the rest of Agent plugins', () => {
	const tmp = tmpPath();
	const root = join(tmp, 'clone');
	mkdirSync(join(root, 'harness', '.claude-plugin'), { recursive: true });
	writeFileSync(join(root, 'harness', '.claude-plugin', 'plugin.json'), '{}');
	const path = join(root, '.coord', 'state', 'bus.json');
	mkdirSync(join(root, '.coord', 'state'), { recursive: true });
	writeFileSync(path, JSON.stringify({ sessions: {} }));
	expect(new Bus(path, { config: join(root, '.coord', 'config.toml'), root }).storedSettings().agent_plugins).toBe('');
	const mine = join(tmp, 'mine');
	mkdirSync(join(mine, '.coord', 'state'), { recursive: true });
	writeFileSync(join(mine, '.coord', 'config.toml'), 'format = 7\n[settings]\nagent_plugins = "~/skills, $COORDINATOR_ROOT/harness/"\n');
	writeFileSync(join(mine, '.coord', 'state', 'bus.json'), JSON.stringify({ format: 7, sessions: {} }));
	expect(new Bus(join(mine, '.coord', 'state', 'bus.json'), { config: join(mine, '.coord', 'config.toml'), root: mine }).storedSettings().agent_plugins).toBe('~/skills');
});

test('upgrades 15 and 16 fold skill groups into the profiles that took them, by source, and make them Profiles waiting to move, on for the repo that listed them', () => {
	const files = {
		bus: { format: 14, repos: { 'acme/api': { repo: 'acme/api', settings: { profile: 'web', landing: 'push' } }, 'acme/web': { repo: 'acme/web', settings: { profile: null } } } },
		config: { format: 14 },
		records: {
			profiles: {
				web: { name: 'web', skill_groups: ['core', 'web', 'acme'], skills: ['questions', 'nowhere'], handlers: [] },
				custom: { name: 'custom', skill_groups: ['core'], handlers: [] }
			},
			skill_groups: { core: { name: 'core', skills: ['github', 'serve'] }, web: { name: 'web', skills: ['serve', 'git-workflow'] } }
		}
	};
	const { files: up } = upgrade(files, 14, { root: null, development: '/d', home: null } as never);
	expect(up.bus.moving_profiles).toEqual([
		{ name: 'web', description: '', skills: { extra: ['serve', 'questions'], acme: 'all' }, on_for: ['acme/api'], handlers: [], actions: [] },
		{ name: 'custom', description: '', skills: { extra: ['serve'] }, on_for: [], handlers: [], actions: [] }
	]);
	expect(up.records).not.toHaveProperty('skill_groups');
	expect(up.records).not.toHaveProperty('profiles');
	expect(up.bus.repos).toEqual({ 'acme/api': { repo: 'acme/api', settings: { order: ['web'], defaults: 'on', landing: 'push' } }, 'acme/web': { repo: 'acme/web', settings: { order: [], defaults: 'on' } } });
	expect(files.records.profiles.web.skill_groups).toEqual(['core', 'web', 'acme']);
});

test("a Home at format 14 has its profile files reshaped and its skill groups retired, each kept as it was", () => {
	const home = tmpPath();
	const path = join(home, 'state', 'bus.json');
	mkdirSync(join(home, 'state'), { recursive: true });
	mkdirSync(join(home, 'profiles'));
	mkdirSync(join(home, 'skill_groups'));
	writeFileSync(path, JSON.stringify({ format: 14, sessions: {} }));
	writeFileSync(join(home, 'profiles', 'web.toml'), 'skill_groups = [ "web" ]\nhandlers = [ ]\n');
	writeFileSync(join(home, 'skill_groups', 'web.toml'), 'skills = [ "serve" ]\n');
	const bus = new Bus(path, { records: home });
	expect(bus.movingProfiles()).toEqual([{ name: 'web', description: '', skills: { extra: ['serve'] }, on_for: [], handlers: [], actions: [] }]);
	expect(bus.recordProblems()).toEqual([]);
	expect(existsSync(join(home, 'skill_groups'))).toBe(false);
	expect(existsSync(join(home, 'profiles'))).toBe(false);
	expect(readFileSync(join(home, 'skill_groups.format-14.bak', 'web.toml'), 'utf8')).toBe('skills = [ "serve" ]\n');
	expect(readFileSync(join(home, 'profiles.format-14.bak', 'web.toml'), 'utf8')).toContain('skill_groups');
});

test("a Home at format 15 has its profiles, shared handlers, and actions made into Profiles waiting to move, and a repo's profiles its order", () => {
	const home = tmpPath();
	const path = join(home, 'state', 'bus.json');
	for (const d of ['state', 'profiles', 'handlers', 'actions']) mkdirSync(join(home, d), { recursive: true });
	writeFileSync(path, JSON.stringify({ format: 15, sessions: {}, repos: { 'acme/api': { repo: 'acme/api', path: '/r', default_branch: 'main', added_by: 'user', settings: { profiles: ['web'], landing: 'push' } } } }));
	writeFileSync(join(home, 'profiles', 'web.toml'), 'handlers = [ { handler = "shots" }, { event = "landed", text = "Post it." } ]\n[skills]\nextra = "all"\n');
	writeFileSync(join(home, 'handlers', 'shots.md'), '+++\nevent = "plan_approved"\n+++\n\nTake screenshots.\n');
	writeFileSync(join(home, 'actions', 'release.md'), '+++\nlabel = "Release"\nview = "repo"\nrepos = [ "acme/api" ]\n+++\n\nRelease {{repo}}.\n');
	writeFileSync(join(home, 'actions', 'review.md'), '+++\nlabel = "Review"\nview = "slot"\nprofile = "web"\nrepos = [ "acme/web" ]\n+++\n\nReview {{slot}}.\n');
	const bus = new Bus(path, { records: home });
	expect(bus.movingProfiles()).toEqual([
		{ name: 'web', description: '', skills: { extra: 'all' }, on_for: ['acme/api', 'acme/web'],
			handlers: [{ name: 'shots', event: 'plan_approved', text: 'Take screenshots.' }, { name: 'landed', event: 'landed', text: 'Post it.' }],
			actions: [{ name: 'review', description: '', label: 'Review', view: 'slot', task: 'Review {{slot}}.' }] },
		{ name: 'release', description: 'The release Action, from before.', skills: {}, on_for: ['acme/api'], handlers: [],
			actions: [{ name: 'release', description: '', label: 'Release', view: 'repo', task: 'Release {{repo}}.' }] }
	]);
	expect(bus.repo('acme/api')!.settings).toMatchObject({ order: ['web'], defaults: 'on', landing: 'push' });
	for (const d of ['profiles', 'handlers', 'actions']) {
		expect(existsSync(join(home, d))).toBe(false);
		expect(existsSync(join(home, `${d}.format-15.bak`))).toBe(true);
	}
});

test('a bus from when the user was sean names them user everywhere, and nothing else changes', () => {
	const path = join(tmpPath(), 'bus.json');
	writeFileSync(path, JSON.stringify({
		sessions: { a: { id: 'a', track: 't', repo: 'acme/api', parent: 'sean', task: 'sean asked for seans thing' } },
		messages: [{ id: 1, at: '2026-01-01T00:00:00+00:00', from: 'acme/api@t', to: 'sean', type: 'ask', body: { kind: 'plan', text: 'ok sean?' }, delivered: null, started: null }],
		seq: 1
	}));
	const bus = new Bus(path);
	expect(bus.session('a').parent).toBe('user');
	expect(bus.session('a').task).toBe('sean asked for seans thing');
	expect(bus.pending('user').map((m) => [m.to, m.body.text])).toEqual([['user', 'ok sean?']]);
	expect(readFileSync(path, 'utf8')).not.toContain('"sean"');
});

test('where a bus is served from is recorded, and the last place returned', () => {
	const bus = new Bus(null, { root: '/a' });
	expect(bus.servedFrom('/a', 'mac')).toBeNull();
	expect(bus.servedFrom('/b', 'mac')).toEqual({ root: '/a', machine: 'mac' });
	expect(bus.servedFrom('/b', 'mac')).toEqual({ root: '/b', machine: 'mac' });
});

test("a repo's issue grouping survives a restart, and goes when the repo is forgotten", () => {
	const path = join(tmpPath(), 'bus.json');
	const bus = new Bus(path);
	bus.putRepo({ repo: 'acme/api', path: '/dev/repos/acme/api', default_branch: 'main', added_by: 'user' });
	const grouping = { at: '2026-11-06T16:00:00+00:00', weighed: ['sso', 'expiry', 'csv'], groups: [{ issues: ['sso', 'expiry'], why: 'Both change the session cookie.' }] };
	bus.putGrouping('acme/api', grouping);
	expect(new Bus(path).grouping('acme/api')).toEqual(grouping);
	bus.forgetRepo('acme/api');
	expect(new Bus(path).grouping('acme/api')).toBeNull();
});

test("upgrade step 11 drops each Session's typing queues and the Wake-Up retry setting, keeping everything else", () => {
	const files = {
		bus: { format: 10, sessions: { s1: { id: 's1', track: 't', prompts: ['From the user: x'], events: ['y'], lead: null } }, messages: [] },
		config: { format: 10, settings: { wake_retry_seconds: 30, idle_warning_minutes: 20 } }
	};
	const { files: up, ran } = upgrade(files, 10, { root: null, development: null, home: null } as never);
	expect(ran.map((s) => s.to)).toEqual([11, 12, 13, 14, 15, 16, 17]);
	expect(up.bus.sessions).toEqual({ s1: { id: 's1', track: 't', lead: null } });
	expect(up.config.settings).toEqual({ idle_warning_minutes: 20 });
	expect(files.bus.sessions.s1.prompts).toEqual(['From the user: x']);
});
