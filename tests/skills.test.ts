/** Profiles and event handlers: stored on the bus, managed by user, choosing from skills by source, loaded at launch, and given at events. */

import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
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

function world(herdr = new FakeHerdr()) {
	const { system, tmp } = makeSystem(undefined, herdr, { skills: () => SHIPPED });
	const save = (kind: string, name: string, change: Record<string, unknown>) => system.messaging.send(USER, 'profile_save', { kind, name, change });
	return { system, tmp, herdr, save };
}

/** A web profile: three Extra Skills, a shared plan_approved handler, and ad hoc ones at start and landed. */
async function webProfile(w: ReturnType<typeof world>) {
	await w.save('handler', 'screenshots', { event: 'plan_approved', text: 'Take screenshots.' });
	await w.save('profile', 'web-app', {
		skills: { extra: ['netlify', 'serve', 'questions'] },
		handlers: [{ event: 'agent_started', text: 'Run the dev server first.' }, { handler: 'screenshots' }, { event: 'plan_approved', text: 'Then write tests.' }, { event: 'landed', text: 'Post the preview link.' }]
	});
	await w.system.repos.summaries();
	await w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { profiles: ['web-app'] } });
}

const pluginDirs = (argv: string[]) => argv.flatMap((a, i) => (argv[i - 1] === '--plugin-dir' ? [a] : []));
const userPlugin = (argv: string[]) => pluginDirs(argv).find((p) => p.endsWith(join('user-skills', 'coordinator')))!;
const launched = (system: System, id: string) => JSON.parse(readFileSync(join(system.launcher.state, 'agents', id, 'launch.json'), 'utf8')) as string[];

test('a fresh bus has the base and extra sources, and the base profile every agent gets first', () => {
	const { system } = world();
	const v = system.skills.view();
	expect(v.skill_groups.map((g) => [g.name, g.skills])).toEqual([['base', DEFAULT], ['extra', EXTRA]]);
	expect(v.profiles).toEqual([expect.objectContaining({ name: 'base', base: true, skills: { base: 'all' }, handlers: [] })]);
	expect(v.skills).toEqual(SHIPPED.map(({ name, kind, description, path }) => ({ name, kind, description, folder: path, group: kind === 'default' ? 'base' : 'extra' })));
});

test('only user saves and deletes, and every name a resource links to must exist', async () => {
	const w = world();
	await expect(w.system.messaging.send(SLOT, 'profile_save', { kind: 'profile', name: 'x', change: {} })).rejects.toThrow(/only user/);
	expect((await refusal(() => w.save('skill_group', 'web', { skills: ['nope'] }))).message).toMatch(/kind/);
	expect((await refusal(() => w.save('profile', 'p', { skills: { missing: 'all' } }))).message).toMatch(/no skill group missing/);
	expect((await refusal(() => w.save('profile', 'p', { handlers: [{ handler: 'gone' }] }))).message).toMatch(/no event handler gone/);
	expect((await refusal(() => w.save('profile', 'p', { skills: { base: ['github', 'github'] } }))).message).toMatch(/github named twice/);
	expect((await refusal(() => w.save('handler', 'h', { event: 'deployed' }))).message).toMatch(/event/);
	expect((await refusal(() => w.save('profile', 'Bad Name', {}))).message).toMatch(/lowercase words/);
	expect((await refusal(() => w.save('profile', 'p', { colour: 'red' }))).message).toMatch(/colour/);
	expect(await w.save('profile', 'p', { description: 'A profile.' })).toMatchObject({ kind: 'profile', name: 'p', description: 'A profile.', skills: {} });
	expect((await refusal(() => w.save('profile', 'p', { skills: { extra: 'some' } }))).message).toMatch(/skills/);
	expect(await w.save('profile', 'p', { skills: { extra: ['serve'] } })).toMatchObject({ description: 'A profile.', skills: { extra: ['serve'] } });
});

test('a resource in use is not deleted, and the view says what uses each', async () => {
	const w = world();
	await webProfile(w);
	const v = w.system.skills.view();
	expect(v.profiles.find((p) => p.name === 'web-app')!.used_by).toEqual([API]);
	expect(v.skill_groups.find((g) => g.name === 'extra')!.used_by).toEqual(['web-app']);
	expect(v.skill_groups.find((g) => g.name === 'base')!.used_by).toEqual(['base']);
	expect(v.handlers[0].used_by).toEqual(['web-app']);
	expect((await refusal(() => w.system.messaging.send(USER, 'profile_delete', { kind: 'profile', name: 'web-app' }))).message).toMatch(/used by acme\/api/);
	expect((await refusal(() => w.system.messaging.send(USER, 'profile_delete', { kind: 'handler', name: 'screenshots' }))).message).toMatch(/used by web-app/);
	await w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { profiles: [] } });
	expect(await w.system.messaging.send(USER, 'profile_delete', { kind: 'profile', name: 'web-app' })).toEqual({ deleted: 'web-app', kind: 'profile' });
	expect(w.system.bus.skills().profiles).toEqual({});
});

test("a repo's profile must exist", async () => {
	const w = world();
	await w.system.repos.summaries();
	expect((await refusal(() => w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { profiles: ['nope'] } }))).message).toMatch(/no profile nope/);
});

test("an agent loads base, then its repo's profiles' skills, and is told its start handlers", async () => {
	const w = world();
	await webProfile(w);
	const s = await w.system.launcher.start('free', 'work', 'do it', USER, API);
	const argv = launched(w.system, s.id);
	const plugin = userPlugin(argv);
	expect(plugin).toBe(join(w.system.launcher.state, 'agents', s.id, 'user-skills', 'coordinator'));
	expect(readdirSync(join(plugin, 'skills')).sort()).toEqual([...DEFAULT, ...EXTRA].sort());
	expect(readlinkSync(join(plugin, 'skills', 'serve'))).toBe(folder('extra', 'serve'));
	expect(JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8')).name).toBe('coordinator');
	for (const p of [plugin, join(plugin, '.claude-plugin'), join(plugin, 'skills'), join(plugin, '.claude-plugin', 'plugin.json')])
		expect(lstatSync(p).mode & 0o077, `${p} is private`).toBe(0);
	const prompt = readFileSync(join(w.system.launcher.state, 'agents', s.id, 'prompt.md'), 'utf8');
	expect(prompt).toMatch(/From this repo's profile, at start:\n\nRun the dev server first\./);
	expect(prompt).not.toMatch(/Take screenshots/);
	expect(w.system.bus.messages().find((m) => m.type === 'event')).toMatchObject({ from: BUS, to: SLOT, body: { name: 'agent_started', handlers: ['Run the dev server first.'] } });
});

test('an agent in a repo with no profile loads the Default Skills, and its Agent Skills once', async () => {
	const w = world();
	const s = await w.system.launcher.start('free', 'work', 'do it', USER, API);
	const argv = launched(w.system, s.id);
	expect(readdirSync(join(userPlugin(argv), 'skills')).sort()).toEqual(DEFAULT);
	expect(pluginDirs(argv)).toEqual([join(ROOT, 'skills', 'agents'), userPlugin(argv)]);
	expect(readFileSync(join(w.system.launcher.state, 'agents', s.id, 'prompt.md'), 'utf8')).not.toMatch(/From this repo's profile/);
});

test('an approved plan fires plan_approved: its handlers, shared then ad hoc, reach the holder in one unread bus event', async () => {
	const w = world();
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
	const w = world(herdr);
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
	const w = world();
	await webProfile(w);
	add(w.system, 'a1', { track: 'work', repo: API, type: 'free', state: 'working', pane: 'w1:p1' });
	expect(w.system.events.fire(SLOT, 'pr_feedback')).toEqual([]);
	expect(w.system.bus.pending(SLOT)).toEqual([]);
	expect(w.system.bus.messages().find((m) => m.type === 'event')).toMatchObject({ body: { name: 'pr_feedback', handlers: [] } });
});

test("a lead event gives the coordinator's built-in handler first, then the profile's with its variables filled in", async () => {
	const w = world();
	await webProfile(w);
	await w.save('profile', 'web-app', { handlers: [{ event: 'lead_given', text: 'Tell {{lead}} what {{slot}} has changed, {{user}}.' }] });
	add(w.system, 'a1', { track: 'work', repo: API, type: 'free', state: 'working', pane: 'w1:p1' });
	const handlers = w.system.events.fire(SLOT, 'lead_given', null, undefined, 'acme/web@work');
	expect(handlers).toHaveLength(2);
	expect(handlers[0]).toMatch(/acme\/web@work/);
	expect(handlers[1]).toBe(`Tell acme/web@work what ${SLOT} has changed, ${w.system.config.info().user.name}.`);
});

test("a handler naming a variable its event lacks is refused, naming the ones it has; agent_started's are filled in the start prompt", async () => {
	const w = world();
	const bad = await refusal(() => w.save('handler', 'oops', { event: 'plan_approved', text: 'Ask {{lead}} first.' }));
	expect(bad.message).toMatch(/plan_approved has no variable \{\{lead\}\}; it has .*\{\{issue\}\}/);
	expect((await refusal(() => w.save('profile', 'p', { handlers: [{ event: 'landed', text: '{{turns}}' }] }))).message).toMatch(/landed has no variable \{\{turns\}\}/);
	await webProfile(w);
	await w.save('profile', 'web-app', { handlers: [{ event: 'agent_started', text: 'You work on {{slot}}.' }] });
	const s = await w.system.launcher.start('free', 'work', 'do it', USER, API);
	expect(readFileSync(join(w.system.launcher.state, 'agents', s.id, 'prompt.md'), 'utf8')).toMatch(`You work on ${SLOT}.`);
});

test('the view lists the built-in handlers, written with variables', () => {
	const view = world().system.skills.view();
	expect(view.builtins.map((b) => [b.name, b.event])).toEqual([
		['bus-rules', 'agent_started'], ['working', 'agent_started'], ['handover', 'lead_given'], ['released', 'lead_cleared'], ['briefing', 'follower_added'], ['unled', 'follower_removed']
	]);
	expect(view.builtins.find((b) => b.name === 'handover')!.text).toMatch(/\{\{lead\}\}/);
});

test('a Reminder comes due by turns as one quiet Message: never waking, never two waiting, dropped on landing', async () => {
	const herdr = new FakeHerdr();
	const w = world(herdr);
	await webProfile(w);
	await w.save('profile', 'web-app', { handlers: [{ event: 'turn_ended', every: 2, text: 'Turn {{turns}}: keep the style.' }] });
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

/** A release profile and an action that gives it, on acme/api's repo view. */
async function releaseAction(w: ReturnType<typeof world>) {
	await w.save('profile', 'release', { skills: { extra: ['questions'] }, handlers: [{ event: 'landed', text: 'Tell {{user}} the version.' }] });
	await w.system.repos.summaries();
	await w.save('action', 'release', { label: 'Release', view: 'repo', task: 'Release {{repo}}.', profile: 'release', repos: [API] });
}

test('an action is saved with its label, view, task, profile, and repos, each checked; the view lists it', async () => {
	const w = world();
	await releaseAction(w);
	expect(w.system.skills.view().actions).toEqual([{ name: 'release', description: '', label: 'Release', view: 'repo', task: 'Release {{repo}}.', profile: 'release', repos: [API] }]);
	expect(w.system.skills.view().profiles.find((p) => p.name === 'release')!.actions).toEqual(['release']);
	expect((await refusal(() => w.save('action', 'plain', { label: 'Plain', view: 'repo' }))).message).toMatch(/needs its task/);
	expect((await refusal(() => w.save('action', 'r2', { label: 'R', view: 'repo', task: 't', profile: 'gone' }))).message).toMatch(/no profile gone/);
	expect((await refusal(() => w.save('action', 'r2', { label: 'R', view: 'repo', task: 't', repos: ['acme/nope'] }))).message).toMatch(/no kept repo acme\/nope/);
	expect((await refusal(() => w.save('action', 'r2', { label: 'R', view: 'repo', task: 'Review {{slot}}.' }))).message).toMatch(/repo view has no variable \{\{slot\}\}/);
	await w.save('action', 'release', { repos: [] });
	expect(w.system.skills.view().actions[0]).toMatchObject({ label: 'Release', repos: [] });
	await expect(w.system.messaging.send(SLOT, 'profile_save', { kind: 'action', name: 'x', change: {} })).rejects.toThrow(/only user/);
});

test("a profile an action gives is not deleted, an action is, and forgetting a repo takes it off every action", async () => {
	const w = world();
	await releaseAction(w);
	expect((await refusal(() => w.system.messaging.send(USER, 'profile_delete', { kind: 'profile', name: 'release' }))).message).toMatch(/the release action/);
	w.system.bus.forgetRepo(API);
	expect(w.system.skills.view().actions[0].repos).toEqual([]);
	await w.system.messaging.send(USER, 'profile_delete', { kind: 'action', name: 'release' });
	expect(w.system.skills.view().actions).toEqual([]);
	await w.system.messaging.send(USER, 'profile_delete', { kind: 'profile', name: 'release' });
});

test("an agent started with a profile gets its skills and handlers on top of its repo's, and keeps it", async () => {
	const w = world();
	await webProfile(w);
	await w.save('profile', 'release', { skills: { extra: ['questions', 'netlify'] }, handlers: [{ event: 'agent_started', text: 'Then read the release skill.' }, { event: 'landed', text: 'Tell {{user}} the version.' }] });
	expect((await refusal(() => w.system.messaging.send(USER, 'start', { type: 'free', track: 'r', task: 't', repo: API, profile: 'gone' }))).message).toMatch(/no profile gone/);
	const s = await w.system.launcher.start('free', 'work', 'do it', USER, API, 'gated', false, null, 'release');
	expect(w.system.bus.session(s.id).profile).toBe('release');
	const prompt = readFileSync(join(w.system.launcher.state, 'agents', s.id, 'prompt.md'), 'utf8');
	expect(prompt).toMatch(/Run the dev server first\.\n\nThen read the release skill\./);
	const resolved = w.system.skills.resolve(API, w.system.launcher.typeOf(s), 'release');
	expect(resolved.profile).toBe('web-app');
	expect(resolved.handlers.landed).toEqual(['Post the preview link.', 'Tell {{user}} the version.']);
	expect(readdirSync(join(userPlugin(launched(w.system, s.id)), 'skills')).sort()).toEqual([...DEFAULT, ...EXTRA].sort());
	const alone = w.system.skills.resolve(null, w.system.launcher.typeOf(s), 'release');
	expect(alone.skills.map((k) => k.name).sort()).toEqual([...DEFAULT, 'netlify', 'questions'].sort());
	expect(alone.profile).toBeNull();
});
