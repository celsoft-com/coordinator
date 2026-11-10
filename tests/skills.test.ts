/** Profiles: kept in Repos, each holding its own Event Handlers and Actions, managed by user, choosing from skills by source,
 * loaded at launch in each Repo's order, and given at events. */

import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { expect, test } from 'vitest';
import { BUS, isLive, USER } from '../src/lib/server/model';
import { ROOT } from '../src/lib/server/paths';
import type { System } from '../src/lib/server/system';
import { add, FakeHerdr, makeSystem, refusal } from './helpers';
import { WAKE_LINE } from '../src/lib/server/system/waker';

const API = 'acme/api';
const SLOT = `${API}@work`;
const DEFAULT = ['git-workflow', 'github', 'plan-page', 'secrets', 'writing-style'];
const EXTRA = ['netlify', 'questions', 'serve'];
const folder = (kind: string, name: string) => `/shipped/${kind}/skills/${name}`;
const SHIPPED = [
	...DEFAULT.map((name) => ({ name, kind: 'default' as const, description: `the ${name} skill`, path: folder('default', name) })),
	...EXTRA.map((name) => ({ name, kind: 'extra' as const, description: `the ${name} skill`, path: folder('extra', name) }))
].sort((a, b) => a.name.localeCompare(b.name));

/** A system whose acme/api is kept, and ignores .coord_repo/, so a Profile kept in it saves at once. */
async function world(herdr = new FakeHerdr()) {
	const { system, tmp } = makeSystem(undefined, herdr, { skills: () => SHIPPED });
	await system.repos.summaries();
	appendFileSync(join(system.repos.checkout(API), '.git', 'info', 'exclude'), '.coord_repo/\n');
	await system.skills.rereadAll();
	const save = (name: string, change: Record<string, unknown>, repo: string | null = API) => system.messaging.send(USER, 'profile_save', { kind: 'profile', name, change, ...(repo ? { repo } : {}) });
	return { system, tmp, herdr, save };
}
type World = Awaited<ReturnType<typeof world>>;

/** A web profile on for acme/api: three Extra Skills, and handlers at start, plan_approved, and landed. */
async function webProfile(w: World) {
	await w.save('web-app', {
		skills: { extra: ['netlify', 'serve', 'questions'] }, on_for: [API],
		handlers: [
			{ name: 'dev-server', event: 'agent_started', text: 'Run the dev server first.' },
			{ name: 'screenshots', event: 'plan_approved', text: 'Take screenshots.' },
			{ name: 'tests', event: 'plan_approved', text: 'Then write tests.' },
			{ name: 'preview', event: 'landed', text: 'Post the preview link.' }
		]
	});
}

const pluginDirs = (argv: string[]) => argv.flatMap((a, i) => (argv[i - 1] === '--plugin-dir' ? [a] : []));
const userPlugin = (argv: string[]) => pluginDirs(argv).find((p) => p.endsWith(join('user-skills', 'coordinator')))!;
const launched = (system: System, id: string) => JSON.parse(readFileSync(join(system.launcher.state, 'agents', id, 'launch.json'), 'utf8')) as string[];

test('a fresh bus has the base and extra sources, and base and defaults, built in', async () => {
	const { system } = await world();
	const v = system.skills.view();
	expect(v.skill_groups.map((g) => [g.name, g.skills])).toEqual([['base', DEFAULT], ['extra', EXTRA]]);
	expect(v.profiles).toEqual([
		expect.objectContaining({ name: 'base', base: true, skills: {}, handlers: [], kept: { folder: 'Built in', save: 'never' } }),
		expect.objectContaining({ name: 'defaults', defaults: true, skills: { base: 'all' }, off_for: [] })
	]);
	expect(v.skills).toEqual(SHIPPED.map(({ name, kind, description, path }) => ({ name, kind, description, folder: path, group: kind === 'default' ? 'base' : 'extra' })));
});

test("a Profile is a folder in its Repo's .coord_repo/profiles/, saved at once where git ignores it, and read back", async () => {
	const w = await world();
	await webProfile(w);
	const dir = join(w.system.repos.checkout(API), '.coord_repo', 'profiles', 'web-app');
	expect(readFileSync(join(dir, 'profile.toml'), 'utf8')).toMatch(/on_for = \[ "acme\/api" \]/);
	expect(readFileSync(join(dir, 'handlers', 'preview.md'), 'utf8')).toBe('+++\nevent = "landed"\n\n+++\n\nPost the preview link.\n');
	const p = w.system.skills.view().profiles.find((x) => x.name === 'web-app')!;
	expect(p).toMatchObject({ kept: { repo: API, save: 'at_once' }, used_by: [API], on_for: [API] });
	writeFileSync(join(dir, 'handlers', 'preview.md'), '+++\nevent = "landed"\n+++\n\nPost the link, edited by hand.\n');
	await w.system.skills.reread(API);
	expect(w.system.skills.view().profiles.find((x) => x.name === 'web-app')!.handlers.find((h) => h.name === 'preview')!.text).toBe('Post the link, edited by hand.');
});

test('only user saves and deletes; every skill group and Repo a Profile names must exist; base and defaults are never edited', async () => {
	const w = await world();
	await expect(w.system.messaging.send(SLOT, 'profile_save', { kind: 'profile', name: 'x', repo: API, change: {} })).rejects.toThrow(/only user/);
	expect((await refusal(() => w.save('p', { skills: { missing: 'all' } }))).message).toMatch(/no skill group missing/);
	expect((await refusal(() => w.save('p', { skills: { extra: ['serve', 'serve'] } }))).message).toMatch(/serve named twice/);
	expect((await refusal(() => w.save('p', { on_for: ['acme/nope'] }))).message).toMatch(/no kept repo acme\/nope/);
	expect((await refusal(() => w.save('p', { on_for: ['bad repo'] }))).message).toMatch(/org\/repo/);
	expect((await refusal(() => w.save('Bad Name', {}))).message).toMatch(/lowercase words/);
	expect((await refusal(() => w.save('p', { colour: 'red' }))).message).toMatch(/colour/);
	expect((await refusal(() => w.save('p', {}, null))).message).toMatch(/say the Repo/);
	expect((await refusal(() => w.save('base', {}))).message).toMatch(/built in/);
	expect((await refusal(() => w.save('defaults', {}))).message).toMatch(/built in/);
	expect(await w.save('p', { description: 'A profile.' })).toMatchObject({ profile: 'p', repo: API, state: 'saved' });
	expect(await w.save('p', { skills: { extra: ['serve'] } })).toMatchObject({ state: 'saved' });
	expect(w.system.skills.view().profiles.find((x) => x.name === 'p')).toMatchObject({ description: 'A profile.', skills: { extra: ['serve'] } });
});

test('a change over a version newer than the page read is refused', async () => {
	const w = await world();
	await webProfile(w);
	const seen = w.system.skills.view().profiles.find((x) => x.name === 'web-app')!.hash;
	await w.save('web-app', { description: 'Changed elsewhere.' });
	expect((await refusal(() => w.system.messaging.send(USER, 'profile_save', { kind: 'profile', name: 'web-app', seen, change: { description: 'Mine.' } }))).message).toMatch(/changed since you read it/);
});

test('deleting a Profile removes its folder', async () => {
	const w = await world();
	await webProfile(w);
	expect(await w.system.messaging.send(USER, 'profile_delete', { kind: 'profile', name: 'web-app' })).toMatchObject({ deleted: 'web-app', state: 'saved' });
	expect(existsSync(join(w.system.repos.checkout(API), '.coord_repo', 'profiles', 'web-app', 'profile.toml'))).toBe(false);
	expect(w.system.skills.view().profiles.map((p) => p.name)).toEqual(['base', 'defaults']);
});

test('a folder that does not read is skipped and named, and a name taken already is skipped', async () => {
	const w = await world();
	const root = join(w.system.repos.checkout(API), '.coord_repo', 'profiles');
	mkdirSync(join(root, 'broken'), { recursive: true });
	writeFileSync(join(root, 'broken', 'profile.toml'), 'skills = [');
	mkdirSync(join(root, 'defaults'), { recursive: true });
	writeFileSync(join(root, 'defaults', 'profile.toml'), 'description = "mine"\n');
	await w.system.skills.reread(API);
	const v = w.system.skills.view();
	expect(v.profiles.map((p) => p.name)).toEqual(['base', 'defaults']);
	expect(v.problems.map((p) => p.file)).toEqual([`${API}: .coord_repo/profiles/broken`, `${API}: .coord_repo/profiles/defaults`]);
	expect(v.problems[1].detail).toMatch(/the coordinator has a Profile named defaults/);
});

test("an agent loads defaults, then its Repo's Profiles' skills, and is told its start handlers", async () => {
	const w = await world();
	await webProfile(w);
	const s = await w.system.launcher.start('free', 'work', 'do it', USER, API);
	const argv = launched(w.system, s.id);
	const plugin = userPlugin(argv);
	expect(plugin).toBe(join(w.system.launcher.state, 'agents', s.id, 'user-skills', 'coordinator'));
	expect(readdirSync(join(plugin, 'skills')).sort()).toEqual([...DEFAULT, ...EXTRA].sort());
	expect(readlinkSync(join(plugin, 'skills', 'serve'))).toBe(folder('extra', 'serve'));
	for (const p of [plugin, join(plugin, '.claude-plugin'), join(plugin, 'skills'), join(plugin, '.claude-plugin', 'plugin.json')])
		expect(lstatSync(p).mode & 0o077, `${p} is private`).toBe(0);
	const prompt = readFileSync(join(w.system.launcher.state, 'agents', s.id, 'prompt.md'), 'utf8');
	expect(prompt).toMatch(/Run the dev server first\./);
	expect(prompt).not.toMatch(/Take screenshots/);
	expect(w.system.bus.messages().find((m) => m.type === 'event')).toMatchObject({ from: BUS, to: SLOT, body: { name: 'agent_started', handlers: ['Run the dev server first.'] } });
});

test('an agent in a Repo with no Profile loads the Default Skills; a Repo that turns defaults off loads none', async () => {
	const w = await world();
	const s = await w.system.launcher.start('free', 'work', 'do it', USER, API);
	const argv = launched(w.system, s.id);
	expect(readdirSync(join(userPlugin(argv), 'skills')).sort()).toEqual(DEFAULT);
	expect(pluginDirs(argv)).toEqual([join(ROOT, 'skills', 'agents'), userPlugin(argv)]);
	await w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { defaults: 'off' } });
	expect(w.system.skills.resolve(API, w.system.launcher.typeOf(s)).skills).toEqual([]);
	expect(w.system.skills.view().profiles.find((p) => p.defaults)).toMatchObject({ off_for: [API], used_by: [] });
});

test("a Repo's order decides the order its Profiles' handlers are told; one not in the order comes last, by name", async () => {
	const w = await world();
	const at = (name: string, text: string) => w.save(name, { on_for: [API], handlers: [{ name: 'start', event: 'agent_started', text }] });
	await at('zeta', 'Z');
	await at('alpha', 'A');
	await at('mid', 'M');
	const type = w.system.types.free;
	expect(w.system.skills.resolve(API, type).handlers.agent_started).toEqual(['A', 'M', 'Z']);
	await w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { order: ['zeta', 'mid'] } });
	expect(w.system.skills.resolve(API, type).handlers.agent_started).toEqual(['Z', 'M', 'A']);
	expect((await refusal(() => w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { order: ['gone'] } }))).message).toMatch(/no Profile gone/);
	expect((await refusal(() => w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { order: ['defaults'] } }))).message).toMatch(/built in/);
});

test('an approved plan fires plan_approved: its handlers, in order, reach the holder in one unread bus event', async () => {
	const w = await world();
	await webProfile(w);
	add(w.system, 'a1', { track: 'work', repo: API, type: 'free', state: 'working', pane: 'w1:p1' });
	await w.system.issues.open(SLOT, 'login', 'Fix login', '', null);
	w.system.issues.take(SLOT, `${API}#login`);
	await w.system.messaging.send(SLOT, 'issue_plan', { issue: `${API}#login`, link: 'https://claude.ai/artifact/x' });
	expect(w.system.bus.pending(SLOT)).toEqual([]);
	await w.system.messaging.send(SLOT, 'issue_plan', { issue: `${API}#login`, link: 'https://claude.ai/artifact/x', approved: true });
	const fired = w.system.bus.messages().find((m) => m.type === 'event')!;
	expect(fired).toMatchObject({ from: 'bus', to: SLOT, body: { name: 'plan_approved', about: `${API}#login`, handlers: ['Take screenshots.', 'Then write tests.'] } });
	expect(fired.delivered).toBeNull();
	expect(w.system.bus.pending(SLOT).map((m) => m.id)).toEqual([fired.id]);
});

test('nothing is typed into a working agent, and a landed agent stays up until it reads its landed event', async () => {
	const herdr = new FakeHerdr();
	const w = await world(herdr);
	await webProfile(w);
	add(w.system, 'a1', { track: 'work', repo: API, type: 'free', state: 'working', pane: 'w1:p1' });
	await w.system.messaging.send(SLOT, 'landed', { note: 'nothing to push' });
	expect(w.system.bus.pending(SLOT).filter((m) => m.type === 'event').map((m) => m.body.handlers)).toEqual([['Post the preview link.']]);
	await w.system.waker.step();
	expect(herdr.woken).toEqual([]);
	w.system.bus.updateSession('a1', { state: 'idle', idle_since: new Date().toISOString() });
	await w.system.waker.watch();
	expect(isLive(w.system.bus.session('a1'))).toBe(true);
	await w.system.waker.step();
	expect(herdr.woken).toEqual([['w1:p1', WAKE_LINE]]);
	await w.system.messaging.send(SLOT, 'read', {});
	await w.system.waker.watch();
	expect(isLive(w.system.bus.session('a1'))).toBe(false);
});

test('an event with no handlers in the profile is recorded read, so it never wakes the agent', async () => {
	const w = await world();
	await webProfile(w);
	add(w.system, 'a1', { track: 'work', repo: API, type: 'free', state: 'working', pane: 'w1:p1' });
	expect(w.system.events.fire(SLOT, 'pr_feedback')).toEqual([]);
	expect(w.system.bus.pending(SLOT)).toEqual([]);
	expect(w.system.bus.messages().find((m) => m.type === 'event')).toMatchObject({ body: { name: 'pr_feedback', handlers: [] } });
});

test("a lead event gives the coordinator's built-in handler first, then the profile's with its variables filled in", async () => {
	const w = await world();
	await webProfile(w);
	await w.save('web-app', { handlers: [{ name: 'lead', event: 'lead_given', text: 'Tell {{lead}} what {{slot}} has changed, {{user}}.' }] });
	add(w.system, 'a1', { track: 'work', repo: API, type: 'free', state: 'working', pane: 'w1:p1' });
	const handlers = w.system.events.fire(SLOT, 'lead_given', null, undefined, 'acme/web@work');
	expect(handlers).toHaveLength(2);
	expect(handlers[0]).toMatch(/acme\/web@work/);
	expect(handlers[1]).toBe(`Tell acme/web@work what ${SLOT} has changed, ${w.system.config.info().user.name}.`);
});

test("a handler naming a variable its event lacks is refused, naming the ones it has; agent_started's are filled in the start prompt", async () => {
	const w = await world();
	const bad = await refusal(() => w.save('p', { handlers: [{ name: 'oops', event: 'plan_approved', text: 'Ask {{lead}} first.' }] }));
	expect(bad.message).toMatch(/plan_approved has no variable \{\{lead\}\}; it has .*\{\{issue\}\}/);
	expect((await refusal(() => w.save('p', { actions: [{ name: 'r', label: 'R', view: 'repo', task: 'Review {{slot}}.' }] }))).message).toMatch(/repo view has no variable \{\{slot\}\}/);
	await webProfile(w);
	await w.save('web-app', { handlers: [{ name: 'start', event: 'agent_started', text: 'You work on {{slot}}.' }] });
	const s = await w.system.launcher.start('free', 'work', 'do it', USER, API);
	expect(readFileSync(join(w.system.launcher.state, 'agents', s.id, 'prompt.md'), 'utf8')).toMatch(`You work on ${SLOT}.`);
});

test('the view lists the built-in handlers, written with variables', async () => {
	const view = (await world()).system.skills.view();
	expect(view.builtins.map((b) => [b.name, b.event])).toEqual([
		['bus-rules', 'agent_started'], ['working', 'agent_started'], ['handover', 'lead_given'], ['released', 'lead_cleared'], ['briefing', 'follower_added'], ['unled', 'follower_removed']
	]);
	expect(view.builtins.find((b) => b.name === 'handover')!.text).toMatch(/\{\{lead\}\}/);
});

test('a Reminder comes due by turns as one quiet Message: never waking, never two waiting, dropped on landing', async () => {
	const herdr = new FakeHerdr();
	const w = await world(herdr);
	await webProfile(w);
	await w.save('web-app', { handlers: [{ name: 'style', event: 'turn_ended', every: 2, text: 'Turn {{turns}}: keep the style.' }] });
	add(w.system, 'a1', { track: 'work', repo: API, type: 'free', state: 'working', pane: 'w1:p1' });
	const pane = (state: string) => ({ id: 'w1:p1', workspace: 'w1', state, claudeSession: 'a1' }) as never;
	const turn = () => { w.system.tracker.sync([pane('working')]); w.system.tracker.sync([pane('idle')]); };
	const reminders = () => w.system.bus.pending(SLOT).filter((m) => m.type === 'event').map((m) => m.body.handlers);
	turn();
	expect(reminders()).toEqual([]);
	turn();
	expect(reminders()).toEqual([['Turn 2: keep the style.']]);
	turn(); turn();
	expect(reminders()).toHaveLength(1);
	expect(w.system.bus.session('a1').turns).toBe(4);
	await w.system.waker.step();
	expect(herdr.woken).toEqual([]);
	await w.system.messaging.send(SLOT, 'landed', { note: 'done' });
	expect(reminders()).toEqual([]);
});

test('an Action shows on the views of the Repos its Profile is on for, and starts an agent with that Profile on top', async () => {
	const w = await world();
	await webProfile(w);
	await w.save('release', { skills: { extra: ['questions', 'netlify'] }, handlers: [{ name: 'read', event: 'agent_started', text: 'Then read the release skill.' }, { name: 'tell', event: 'landed', text: 'Tell {{user}} the version.' }],
		actions: [{ name: 'release', label: 'Release', view: 'repo', task: 'Release {{repo}}.' }] });
	const p = w.system.skills.view().profiles.find((x) => x.name === 'release')!;
	expect(p.actions).toEqual([{ name: 'release', description: '', label: 'Release', view: 'repo', task: 'Release {{repo}}.' }]);
	expect((await refusal(() => w.system.messaging.send(USER, 'start', { type: 'free', track: 'r', task: 't', repo: API, profile: 'gone' }))).message).toMatch(/no Profile gone/);
	const s = await w.system.launcher.start('free', 'work', 'do it', USER, API, 'gated', false, null, 'release');
	expect(w.system.bus.session(s.id).profile).toBe('release');
	const prompt = readFileSync(join(w.system.launcher.state, 'agents', s.id, 'prompt.md'), 'utf8');
	expect(prompt).toMatch(/Run the dev server first\.\n\nThen read the release skill\./);
	const resolved = w.system.skills.resolve(API, w.system.launcher.typeOf(s), 'release');
	expect(resolved.profile).toBe('web-app');
	expect(resolved.handlers.landed).toEqual(['Post the preview link.', 'Tell {{user}} the version.']);
	const alone = w.system.skills.resolve(null, w.system.launcher.typeOf(s), 'release');
	expect(alone.skills.map((k) => k.name).sort()).toEqual([...DEFAULT, 'netlify', 'questions'].sort());
});

test('Profiles from before apply until moved, then move into the Repo picked as one change', async () => {
	const w = await world();
	w.system.bus.setMovingProfiles([{ name: 'old', description: 'From the Home.', skills: { extra: ['serve'] }, on_for: [API], handlers: [{ name: 'hi', event: 'agent_started', text: 'Hello.' }], actions: [] }]);
	expect(w.system.skills.view().profiles.find((p) => p.name === 'old')).toMatchObject({ moving: true, kept: { save: 'never' } });
	expect(w.system.skills.resolve(API, w.system.types.free).handlers.agent_started).toEqual(['Hello.']);
	expect((await refusal(() => w.save('old', { description: 'x' }))).message).toMatch(/move it into a Repo first/);
	expect(await w.system.messaging.send(USER, 'profiles_move', { repo: API })).toMatchObject({ moved: ['old'], left: [], state: 'saved' });
	expect(w.system.bus.movingProfiles()).toEqual([]);
	expect(w.system.skills.view().profiles.find((p) => p.name === 'old')).toMatchObject({ kept: { repo: API, save: 'at_once' }, handlers: [{ name: 'hi', event: 'agent_started', text: 'Hello.' }] });
});

test("a Profile kept in a Repo git tracks is committed onto origin's default branch and pushed, touching no checkout", async () => {
	const w = await world();
	const api = w.system.repos.checkout(API);
	writeFileSync(join(api, '.git', 'info', 'exclude'), '');
	const origin = join(w.tmp, 'origin.git');
	execFileSync('git', ['clone', '-q', '--bare', api, origin]);
	execFileSync('git', ['-C', api, 'remote', 'add', 'origin', origin]);
	execFileSync('git', ['-C', api, 'fetch', '-q', 'origin']);
	execFileSync('git', ['-C', api, 'config', 'user.name', 't']);
	execFileSync('git', ['-C', api, 'config', 'user.email', 't@t']);
	w.system.bus.putRepo({ ...w.system.bus.repo(API)!, settings: { ...w.system.bus.repo(API)!.settings, landing: 'push' } });
	(w.system.writes as { pushes: boolean }).pushes = true;
	await w.system.skills.reread(API);
	const out = await w.save('tracked', { description: 'In git.' });
	expect(out).toMatchObject({ state: 'landed' });
	expect(execFileSync('git', ['-C', origin, 'log', '-1', '--format=%s', 'main'], { encoding: 'utf8' }).trim()).toBe('chore(profiles): add the tracked Profile');
	expect(execFileSync('git', ['-C', origin, 'show', 'main:.coord_repo/profiles/tracked/profile.toml'], { encoding: 'utf8' })).toMatch(/description = "In git\."/);
	expect(w.system.skills.view().profiles.find((p) => p.name === 'tracked')).toMatchObject({ kept: { repo: API, save: 'lands' } });
});

test("this repo's own Profiles all read, so none is skipped on the page", async () => {
	const { readRepo } = await import('../src/lib/server/profileFiles');
	const { profiles, problems } = readRepo(ROOT);
	expect(problems).toEqual([]);
	expect(profiles.find((p) => p.name === 'release')?.actions.map((a) => a.label)).toEqual(['Release']);
});
