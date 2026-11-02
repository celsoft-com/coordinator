import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Bus } from '../src/lib/server/bus';
import { Refused, SEAN } from '../src/lib/server/model';
import { System } from '../src/lib/server/system';
import { add, makeSystem, refusal, tmpPath } from './helpers';

const [A, B] = ['acme/api@a', 'acme/api@b'];

type Answer = Record<string, any>;

/** A system with two lanes of acme/api, each with an agent running. */
function two(): System {
	const { system } = makeSystem();
	add(system, 'sa', { repo: 'acme/api', key: 'a' });
	add(system, 'sb', { repo: 'acme/api', key: 'b' });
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

test('a message reaches a lane and is read once', async () => {
	const s = two();
	expect((await send(s, A, 'message', { to: B, text: 'hello' })).to).toBe(B);
	const got = await send(s, B, 'read', {});
	expect(got.messages.map((m: Answer) => [m.from, m.body.text])).toEqual([[A, 'hello']]);
	expect(await send(s, B, 'read', {})).toEqual({ messages: [] });
	expect(s.bus.snapshot().messages[0].delivered).toBeTruthy();
});

test('a message to a lane the bus never knew is refused', async () => {
	const s = two();
	await refused(() => send(s, A, 'message', { to: 'acme/api@nowhere', text: 'x' }), 'no record of the lane acme/api@nowhere');
	await refused(() => send(s, A, 'message', { to: 'sb', text: 'x' }), 'is not a lane address');
});

test('a message can say which issue it is about', async () => {
	const s = two();
	await s.issues.open(A, 'fix-login', 'Fix login', '', null);
	await send(s, A, 'message', { to: B, text: 'see this', about: 'acme/api#fix-login' });
	expect((await send(s, B, 'read', {})).messages[0].body.about).toBe('acme/api#fix-login');
	await refused(() => send(s, A, 'message', { to: B, text: 'x', about: 'acme/api#nope' }), 'no issue acme/api#nope');
});

test('a message to sean is kept for the page', async () => {
	const s = two();
	await send(s, A, 'message', { to: SEAN, text: 'done' });
	expect(s.bus.snapshot().messages.at(-1)!.to).toBe(SEAN);
});

test('status is shown and logged', async () => {
	const s = two();
	await send(s, A, 'status', { text: 'reading' });
	expect(s.bus.session('sa').status).toBe('reading');
	expect(s.bus.snapshot().messages.at(-1)!.type).toBe('status');
});

test('start and stop are logged by lane address', async () => {
	const s = two();
	const out = await send(s, A, 'start', { type: 'free', key: 'fix-login', task: 'x' });
	expect(out.started).toBe('acme/api@fix-login');
	expect(s.bus.snapshot().messages.at(-1)!.started).toBe('acme/api@fix-login');
	await send(s, SEAN, 'stop', { to: 'acme/api@fix-login' });
	expect(s.bus.snapshot().messages.at(-1)!.body).toEqual({ to: 'acme/api@fix-login' });
});

test('a catalog change is a message to every running lane, read with the new catalog', async () => {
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
	bus.addSession({ id: 'sa', repo: 'acme/api', key: 'a' });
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
