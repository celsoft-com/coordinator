/** Profiles, skill groups, and event handlers: stored on the bus, managed by sean, loaded at launch, and given at events. */

import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { BUS, SEAN } from '../src/lib/server/model';
import { ROOT } from '../src/lib/server/paths';
import type { System } from '../src/lib/server/system';
import { add, FakeHerdr, makeSystem, refusal } from './helpers';

const API = 'acme/api';
const SLOT = `${API}@work`;
const HARNESS = ['plan', 'git-workflow', 'github', 'writing-style', 'code-quality', 'codebase-design', 'netlify', 'serve', 'questions'].map((name) => ({ name, description: `the ${name} skill` }));

function world(herdr = new FakeHerdr()) {
	const { system, tmp } = makeSystem(undefined, herdr, { skills: () => HARNESS });
	const save = (kind: string, name: string, change: Record<string, unknown>) => system.messaging.send(SEAN, 'profile_save', { kind, name, change });
	return { system, tmp, herdr, save };
}

/** A web profile: the web group, one single skill, a shared plan_approved handler, and ad hoc ones at start and landed. */
async function webProfile(w: ReturnType<typeof world>) {
	await w.save('skill_group', 'web', { description: 'Web pages.', skills: ['netlify', 'serve'] });
	await w.save('handler', 'screenshots', { event: 'plan_approved', text: 'Take screenshots.' });
	await w.save('profile', 'web-app', {
		skill_groups: ['web'], skills: ['questions'],
		handlers: [{ event: 'agent_started', text: 'Run the dev server first.' }, { handler: 'screenshots' }, { event: 'plan_approved', text: 'Then write tests.' }, { event: 'landed', text: 'Post the preview link.' }]
	});
	await w.system.repos.summaries();
	await w.system.messaging.send(SEAN, 'repo_settings', { repo: API, settings: { profile: 'web-app' } });
}

const launched = (system: System, id: string) => JSON.parse(readFileSync(join(system.launcher.state, 'agents', id, 'launch.json'), 'utf8')) as string[];

test('a fresh bus has the core group, which the free Agent Type always loads', () => {
	const { system } = world();
	const v = system.skills.view();
	expect(v.skill_groups.map((g) => g.name)).toEqual(['core']);
	expect(v.skill_groups[0].skills).toContain('plan');
	expect(v.base).toEqual({ free: ['core'] });
	expect(v.skills.map((s) => s.name)).toEqual(HARNESS.map((s) => s.name));
});

test('only sean saves and deletes, and every name a resource links to must exist', async () => {
	const w = world();
	await expect(w.system.messaging.send(SLOT, 'profile_save', { kind: 'profile', name: 'x', change: {} })).rejects.toThrow(/only sean/);
	expect((await refusal(() => w.save('skill_group', 'web', { skills: ['nope'] }))).message).toMatch(/no skill nope/);
	expect((await refusal(() => w.save('profile', 'p', { skill_groups: ['missing'] }))).message).toMatch(/no skill group missing/);
	expect((await refusal(() => w.save('profile', 'p', { handlers: [{ handler: 'gone' }] }))).message).toMatch(/no event handler gone/);
	expect((await refusal(() => w.save('profile', 'p', { skills: ['plan', 'plan'] }))).message).toMatch(/plan named twice/);
	expect((await refusal(() => w.save('handler', 'h', { event: 'deployed' }))).message).toMatch(/event/);
	expect((await refusal(() => w.save('profile', 'Bad Name', {}))).message).toMatch(/lowercase words/);
	expect((await refusal(() => w.save('profile', 'p', { colour: 'red' }))).message).toMatch(/colour/);
	expect(await w.save('profile', 'p', { description: 'A profile.' })).toMatchObject({ kind: 'profile', name: 'p', description: 'A profile.', skills: [] });
	expect(await w.save('profile', 'p', { skills: ['plan'] })).toMatchObject({ description: 'A profile.', skills: ['plan'] });
});

test('a resource in use is not deleted, and the view says what uses each', async () => {
	const w = world();
	await webProfile(w);
	const v = w.system.skills.view();
	expect(v.profiles[0].used_by).toEqual([API]);
	expect(v.skill_groups.find((g) => g.name === 'web')!.used_by).toEqual(['web-app']);
	expect(v.handlers[0].used_by).toEqual(['web-app']);
	expect((await refusal(() => w.system.messaging.send(SEAN, 'profile_delete', { kind: 'profile', name: 'web-app' }))).message).toMatch(/used by acme\/api/);
	expect((await refusal(() => w.system.messaging.send(SEAN, 'profile_delete', { kind: 'skill_group', name: 'core' }))).message).toMatch(/the free Agent Type/);
	expect((await refusal(() => w.system.messaging.send(SEAN, 'profile_delete', { kind: 'handler', name: 'screenshots' }))).message).toMatch(/used by web-app/);
	await w.system.messaging.send(SEAN, 'repo_settings', { repo: API, settings: { profile: null } });
	expect(await w.system.messaging.send(SEAN, 'profile_delete', { kind: 'profile', name: 'web-app' })).toEqual({ deleted: 'web-app', kind: 'profile' });
	expect(w.system.bus.skills().profiles).toEqual({});
});

test("a repo's profile must exist", async () => {
	const w = world();
	await w.system.repos.summaries();
	expect((await refusal(() => w.system.messaging.send(SEAN, 'repo_settings', { repo: API, settings: { profile: 'nope' } }))).message).toMatch(/no profile nope/);
});

test("an agent loads its type's groups and its repo's profile's skills, and is told its start handlers", async () => {
	const w = world();
	await webProfile(w);
	const s = await w.system.launcher.start('free', 'work', 'do it', SEAN, API);
	const argv = launched(w.system, s.id);
	const plugin = argv[argv.indexOf('--plugin-dir') + 1];
	expect(plugin).toBe(join(w.system.launcher.state, 'agents', s.id, 'harness'));
	const skills = readdirSync(join(plugin, 'skills')).sort();
	expect(skills).toEqual(['code-quality', 'codebase-design', 'git-workflow', 'github', 'netlify', 'plan', 'questions', 'serve', 'writing-style']);
	expect(readlinkSync(join(plugin, 'skills', 'plan'))).toBe(join(ROOT, 'harness', 'skills', 'plan'));
	expect(existsSync(join(plugin, '.claude-plugin', 'plugin.json'))).toBe(true);
	const prompt = readFileSync(join(w.system.launcher.state, 'agents', s.id, 'prompt.md'), 'utf8');
	expect(prompt).toMatch(/From this repo's profile, at start:\n\nRun the dev server first\./);
	expect(prompt).not.toMatch(/Take screenshots/);
	expect(w.system.bus.messages().find((m) => m.type === 'event')).toMatchObject({ from: BUS, to: SLOT, body: { name: 'agent_started', handlers: ['Run the dev server first.'] } });
});

test('an agent in a repo with no profile loads the whole harness, as before', async () => {
	const w = world();
	const s = await w.system.launcher.start('free', 'work', 'do it', SEAN, API);
	const argv = launched(w.system, s.id);
	expect(argv[argv.indexOf('--plugin-dir') + 1]).toBe(join(ROOT, 'harness'));
	expect(readFileSync(join(w.system.launcher.state, 'agents', s.id, 'prompt.md'), 'utf8')).not.toMatch(/From this repo's profile/);
});

test('an approved plan fires plan_approved: its handlers, shared then ad hoc, are recorded and queued for the holder', async () => {
	const w = world();
	await webProfile(w);
	add(w.system, 'a1', { track: 'work', repo: API, type: 'free', state: 'working', pane: 'w1:p1' });
	await w.system.issues.open(SLOT, 'login', 'Fix login', '', null);
	w.system.issues.take(SLOT, `${API}#login`);
	await w.system.messaging.send(SLOT, 'issue_plan', { issue: `${API}#login`, link: 'https://claude.ai/artifact/x' });
	expect(w.system.bus.session('a1').events).toEqual([]);
	await w.system.messaging.send(SLOT, 'issue_plan', { issue: `${API}#login`, link: 'https://claude.ai/artifact/x', approved: true });
	expect(w.system.bus.session('a1').events).toEqual(["From this repo's profile, on plan_approved:\n\nTake screenshots.\n\nThen write tests."]);
	const fired = w.system.bus.messages().find((m) => m.type === 'event')!;
	expect(fired).toMatchObject({ to: SLOT, body: { name: 'plan_approved', about: `${API}#login`, handlers: ['Take screenshots.', 'Then write tests.'] } });
	expect(fired.delivered).not.toBeNull();
	expect(w.system.bus.pending(SLOT)).toEqual([]);
});

test('the waker types an event handler while the agent works, and a landed agent stays up until it is typed', async () => {
	const herdr = new FakeHerdr([], ['w1:p1']);
	const w = world(herdr);
	await webProfile(w);
	add(w.system, 'a1', { track: 'work', repo: API, type: 'free', state: 'working', pane: 'w1:p1' });
	await w.system.messaging.send(SLOT, 'landed', { note: 'nothing to push' });
	expect(w.system.bus.session('a1').events).toEqual(["From this repo's profile, on landed:\n\nPost the preview link."]);
	w.system.bus.updateSession('a1', { state: 'idle' });
	await w.system.waker.step();
	await w.system.waker.watch();
	expect(herdr.ended).toEqual([]);
	herdr.blocked.clear();
	w.system.bus.updateSession('a1', { state: 'working' });
	await w.system.waker.step();
	expect(herdr.woken).toEqual([['w1:p1', "From this repo's profile, on landed:\n\nPost the preview link."]]);
	expect(w.system.bus.session('a1').events).toEqual([]);
});

test('an event with no handlers in the profile is recorded and queues nothing', async () => {
	const w = world();
	await webProfile(w);
	add(w.system, 'a1', { track: 'work', repo: API, type: 'free', state: 'working', pane: 'w1:p1' });
	expect(w.system.events.fire(SLOT, 'pr_feedback')).toEqual([]);
	expect(w.system.bus.session('a1').events).toEqual([]);
	expect(w.system.bus.messages().find((m) => m.type === 'event')).toMatchObject({ body: { name: 'pr_feedback', handlers: [] } });
});
