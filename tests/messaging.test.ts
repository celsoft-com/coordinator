import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { Bus } from '../src/lib/server/bus';
import { Refused, USER } from '../src/lib/server/model';
import { System } from '../src/lib/server/system';
import { add, makeSystem, refusal, tmpPath } from './helpers';

const [A, B] = ['acme/api@a', 'acme/api@b'];

type Answer = Record<string, any>;

/** A system with two slots of acme/api, each with an agent running. */
function two(): System {
	const { system } = makeSystem();
	add(system, 'sa', { repo: 'acme/api', track: 'a' });
	add(system, 'sb', { repo: 'acme/api', track: 'b' });
	return system;
}

function send(system: System, sender: string, typeName: string, body: Record<string, unknown>): Promise<Answer> {
	return system.messaging.send(sender, typeName, body) as Promise<Answer>;
}

async function refused(act: () => unknown, why: string): Promise<void> {
	const e = await refusal(act);
	expect(e).toBeInstanceOf(Refused);
	expect(e.message).toContain(why);
}

test('a message reaches a slot and is read once', async () => {
	const s = two();
	expect((await send(s, A, 'message', { to: B, text: 'hello' })).to).toBe(B);
	const got = await send(s, B, 'read', {});
	expect(got.messages.map((m: Answer) => [m.from, m.body.text])).toEqual([[A, 'hello']]);
	expect(await send(s, B, 'read', {})).toEqual({ messages: [] });
	expect(s.bus.snapshot().messages[0].delivered).toBeTruthy();
});

test('a message to a slot the bus never knew is refused', async () => {
	const s = two();
	await refused(() => send(s, A, 'message', { to: 'acme/api@nowhere', text: 'x' }), 'no record of the slot acme/api@nowhere');
	await refused(() => send(s, A, 'message', { to: 'sb', text: 'x' }), 'is not a slot');
});

test('a message can say which issue it is about', async () => {
	const s = two();
	await s.issues.open(A, 'fix-login', 'Fix login', '', null);
	await send(s, A, 'message', { to: B, text: 'see this', about: 'acme/api#fix-login' });
	expect((await send(s, B, 'read', {})).messages[0].body.about).toBe('acme/api#fix-login');
	await refused(() => send(s, A, 'message', { to: B, text: 'x', about: 'acme/api#nope' }), 'no issue acme/api#nope');
});

test('a message to user is kept for the page', async () => {
	const s = two();
	await send(s, A, 'message', { to: USER, text: 'done' });
	expect(s.bus.snapshot().messages.at(-1)!.to).toBe(USER);
});

test('status is shown and logged', async () => {
	const s = two();
	await send(s, A, 'status', { stage: 'planning', text: 'reading' });
	expect(s.bus.session('sa').status).toBe('reading');
	expect(s.bus.snapshot().messages.at(-1)!.type).toBe('status');
});

test('start and stop are logged by slot', async () => {
	const s = two();
	const out = await send(s, A, 'start', { type: 'free', track: 'fix-login', task: 'x' });
	expect(out.started).toBe('acme/api@fix-login');
	expect(s.bus.snapshot().messages.at(-1)!.started).toBe('acme/api@fix-login');
	await send(s, USER, 'stop', { to: 'acme/api@fix-login' });
	expect(s.bus.snapshot().messages.at(-1)!.body).toEqual({ to: 'acme/api@fix-login' });
});

test('a start naming an issue gives it to the new slot and tells the agent so', async () => {
	const s = two();
	await s.issues.open(USER, 'fix-login', 'Fix login', '', 'acme/api');
	const out = await send(s, USER, 'start', { type: 'free', track: 'fix-login', task: 'x', repo: 'acme/api', issue: 'acme/api#fix-login' });
	expect(out.started).toBe('acme/api@fix-login');
	expect(s.bus.issue('acme/api#fix-login')!.holder).toBe('acme/api@fix-login');
	expect(s.bus.liveAt('acme/api@fix-login')!.task).toContain('You hold the issue acme/api#fix-login.');
});

test('a start naming an issue it cannot hold is refused whole, and nothing starts', async () => {
	const s = two();
	await s.issues.open(USER, 'held', 'Held', '', 'acme/api', A);
	await s.issues.open(USER, 'done', 'Done', '', 'acme/api');
	s.issues.close(USER, 'acme/api#done', 'done');
	await refused(() => send(s, USER, 'start', { type: 'free', track: 't1', task: 'x', repo: 'acme/api', issue: 'acme/api#held' }), 'held by acme/api@a');
	await refused(() => send(s, USER, 'start', { type: 'free', track: 't2', task: 'x', repo: 'acme/api', issue: 'acme/api#done' }), 'is closed');
	await refused(() => send(s, USER, 'start', { type: 'free', track: 't3', task: 'x', repo: 'acme/api', issue: 'acme/api#nope' }), 'no issue acme/api#nope');
	await refused(() => send(s, USER, 'start', { type: 'free', track: 'b', task: 'x', repo: 'acme/api', issue: 'acme/api#held' }), 'already has an agent running');
	expect(s.bus.sessions().map((x) => x.track)).toEqual(['a', 'b']);
	expect(s.bus.issue('acme/api#held')!.holder).toBe(A);
});

test('a start whose launch fails lets go of the issue it was given', async () => {
	const s = two();
	await s.issues.open(USER, 'fix-login', 'Fix login', '', 'acme/api');
	vi.spyOn(s.launcher, 'start').mockRejectedValueOnce(new Error('herdr is down'));
	await expect(send(s, USER, 'start', { type: 'free', track: 'fix-login', task: 'x', repo: 'acme/api', issue: 'acme/api#fix-login' })).rejects.toThrow('herdr is down');
	expect(s.bus.issue('acme/api#fix-login')!.holder).toBeNull();
});

test('a start naming related issues gives every one to the new slot and names them in its task', async () => {
	const s = two();
	for (const slug of ['fix-login', 'session-expiry', 'remember-me']) await s.issues.open(USER, slug, slug, '', 'acme/api');
	const also = ['acme/api#session-expiry', 'acme/api#remember-me'];
	await send(s, USER, 'start', { type: 'free', track: 'fix-login', task: 'x', repo: 'acme/api', issue: 'acme/api#fix-login', also });
	for (const a of ['acme/api#fix-login', ...also]) expect(s.bus.issue(a)!.holder).toBe('acme/api@fix-login');
	const task = s.bus.liveAt('acme/api@fix-login')!.task;
	expect(task).toContain('You hold the issue acme/api#fix-login, and with it the related issues acme/api#session-expiry, acme/api#remember-me');
	expect(task).toContain('also: the related issues you finished');
});

test('a start whose related issue cannot be held is refused whole, holding none of them', async () => {
	const s = two();
	await s.issues.open(USER, 'fix-login', 'Fix login', '', 'acme/api');
	await s.issues.open(USER, 'held', 'Held', '', 'acme/api', A);
	await s.issues.open(USER, 'led', 'Led', '', 'acme/api');
	s.bus.changeIssue('acme/api#led', (i) => void (i.followers = ['acme/web']));
	const start = (also: string[], track: string, issue: string | null = 'acme/api#fix-login') =>
		send(s, USER, 'start', { type: 'free', track, task: 'x', repo: 'acme/api', ...(issue ? { issue } : {}), also });
	await refused(() => start(['acme/api#held'], 't1'), 'held by acme/api@a');
	await refused(() => start(['acme/api#led'], 't2'), 'names follower repos');
	await refused(() => start(['acme/api#held'], 't4', null), 'name the issue too');
	expect(s.bus.issue('acme/api#fix-login')!.holder).toBeNull();
	expect(s.bus.sessions().map((x) => x.track)).toEqual(['a', 'b']);
});

test('a start whose launch fails lets go of its related issues too', async () => {
	const s = two();
	await s.issues.open(USER, 'fix-login', 'Fix login', '', 'acme/api');
	await s.issues.open(USER, 'remember-me', 'Remember me', '', 'acme/api');
	vi.spyOn(s.launcher, 'start').mockRejectedValueOnce(new Error('herdr is down'));
	await expect(send(s, USER, 'start', {
		type: 'free', track: 'fix-login', task: 'x', repo: 'acme/api', issue: 'acme/api#fix-login', also: ['acme/api#remember-me']
	})).rejects.toThrow('herdr is down');
	expect(s.bus.issue('acme/api#remember-me')!.holder).toBeNull();
});

test('a catalog change is a message to every running slot, read with the new catalog', async () => {
	const s = two();
	s.messaging.announceCatalog();
	expect(s.bus.snapshot().messages.filter((m) => m.type === 'catalog').map((m) => m.to)).toEqual([A, B]);
	const got = await send(s, A, 'read', {});
	expect(got.messages).toEqual([]);
	expect(got.catalog.startsWith('The bus catalog changed.')).toBe(true);
	expect(await send(s, A, 'read', {})).not.toHaveProperty('catalog');
});

test('a restart with changed types announces the catalog and an unchanged one does not', () => {
	const tmp = tmpPath();
	const bus = new Bus(join(tmp, 'bus.json'));
	new System(bus, tmp, 'http://x', { launches: false });
	bus.addSession({ id: 'sa', repo: 'acme/api', track: 'a' });
	new System(bus, tmp, 'http://x', { launches: false });
	expect(bus.snapshot().messages.filter((m) => m.type === 'catalog')).toEqual([]);
	bus.fingerprintCatalog('an older catalog');
	new System(bus, tmp, 'http://x', { launches: false });
	expect(bus.snapshot().messages.filter((m) => m.type === 'catalog').map((m) => m.to)).toEqual([A]);
});

test('a bad body never reaches a handler', async () => {
	const s = two();
	await refused(() => send(s, A, 'start', { type: 'free' }), 'start: ');
	expect(s.bus.snapshot().messages).toEqual([]);
	expect(s.bus.sessions().map((x) => x.id)).toEqual(['sa', 'sb']);
});

test('slots lists each slot once, by track, repo, or live', async () => {
	const system = two();
	add(system, 'old', { repo: 'acme/api', track: 'a', started: '2020-01-01T00:00:00+00:00', ended: '2020-01-02T00:00:00+00:00' });
	add(system, 'gone', { repo: 'acme/api', track: 'c', ended: '2020-01-02T00:00:00+00:00', state: 'stopped' });
	const all = await send(system, USER, 'slots', {});
	expect(all.slots.map((s: Answer) => s.slot)).toEqual([A, B, 'acme/api@c']);
	expect((await send(system, USER, 'slots', { live: true })).slots.map((s: Answer) => s.slot)).toEqual([A, B]);
	expect((await send(system, USER, 'slots', { track: 'c' })).slots[0]).toMatchObject({ live: false, state: 'stopped' });
	expect((await refusal(() => send(system, USER, 'slots', { repo: 'acme/other' }))).message).toMatch(/no repo acme\/other; the bus keeps acme\/api/);
	expect((await refusal(() => send(system, USER, 'issues', { repo: 'Acme/API' }))).message).toMatch(/no repo Acme\/API; it is spelled acme\/api/);
});

test('history shows Messages with a slot, about an issue, or unread, and marks nothing read', async () => {
	const system = two();
	await send(system, USER, 'issue_open', { slug: 'x', title: 'X', repo: 'acme/api' });
	await send(system, A, 'message', { to: B, text: 'one' });
	await send(system, B, 'message', { to: USER, text: 'two', about: 'acme/api#x' });
	const texts = (out: Answer) => out.messages.filter((m: Answer) => m.type === 'message').map((m: Answer) => m.body.text);
	expect(texts(await send(system, USER, 'history', { with: B }))).toEqual(['one', 'two']);
	expect(texts(await send(system, USER, 'history', { about: 'acme/api#x' }))).toEqual(['two']);
	expect(texts(await send(system, USER, 'history', { with: USER, unread: true }))).toEqual(['two']);
	expect(texts(await send(system, USER, 'history', { limit: 1 }))).toEqual(['two']);
	expect(system.bus.pending(USER)).toHaveLength(1);
});

test("the console's catalog shows only its Message Types and never the console itself", async () => {
	const system = two();
	const text = (await system.catalogs.current(system.types.console.messages)).render(false);
	expect(text).toContain('- slots (');
	expect(text).not.toContain('- status (');
	expect(text).not.toContain('- console:');
	expect((await system.catalogs.current()).render(false)).toContain('- status (');
});
