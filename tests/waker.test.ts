import { expect, test } from 'vitest';
import { BUS, USER } from '../src/lib/server/model';
import { WAKE_LINE } from '../src/lib/server/system/waker';
import { add, makeSystem, refusal } from './helpers';

test('an idle slot is woken once for each arrival that needs it, never while working, and a Dialog is skipped', async () => {
	const { system, herdr } = makeSystem();
	herdr.blocked = new Set(['w1:p9']);
	add(system, 'b', { repo: 'acme/api', track: 'b', pane: 'w1:p2', state: 'idle' });
	add(system, 'busy', { repo: 'acme/api', track: 'busy', pane: 'w1:p3', state: 'working' });
	add(system, 'dialog', { repo: 'acme/api', track: 'dialog', pane: 'w1:p9', state: 'idle' });
	for (const slot of ['b', 'busy', 'dialog']) await system.messaging.send(USER, 'message', { to: `acme/api@${slot}`, text: 'hi' });
	expect(await system.waker.step()).toEqual(['acme/api@b']);
	expect(herdr.woken).toEqual([['w1:p2', WAKE_LINE]]);
	expect(await system.waker.step()).toEqual([]);
	await system.messaging.send(USER, 'message', { to: 'acme/api@b', text: 'again' });
	expect(await system.waker.step()).toEqual(['acme/api@b']);
	herdr.blocked.clear();
	expect(await system.waker.step()).toEqual(['acme/api@dialog']);
});

test('an unread Message the agent ignores wakes it once, never again every minute', async () => {
	const { system, herdr } = makeSystem();
	add(system, 'b', { repo: 'acme/api', track: 'b', pane: 'w1:p2', state: 'idle' });
	await system.messaging.send(USER, 'message', { to: 'acme/api@b', text: 'hi' });
	const start = Date.now();
	for (const minutes of [0, 1, 5, 60]) await system.waker.step(start + minutes * 60_000);
	expect(herdr.woken).toHaveLength(1);
});

test("the console is woken for the user's unread Messages from any slot, and reading them marks them read", async () => {
	const { system, herdr } = makeSystem();
	add(system, 'a', { repo: 'acme/api', track: 'a' });
	add(system, 'con', { type: 'console', track: 'console', pane: 'w9:p1', state: 'idle' });
	await system.messaging.send('acme/api@a', 'message', { to: USER, text: 'done' });
	expect(await system.waker.step()).toEqual([USER]);
	expect(herdr.woken).toEqual([['w9:p1', WAKE_LINE]]);
	await system.messaging.sendFrom(system.bus.session('con'), 'read', {});
	expect(system.bus.pending(USER)).toEqual([]);
});

test('Messages from slots the agent works with wake it; catalog changes and unrelated slots are quiet until its next turn', async () => {
	const { system, herdr } = makeSystem();
	add(system, 'me', { repo: 'acme/api', track: 't', pane: 'w1:p1', state: 'idle', parent: 'acme/ops@t' });
	add(system, 'other', { repo: 'acme/web', track: 't', state: 'working' });
	add(system, 'kid', { repo: 'acme/db', track: 't', state: 'working', parent: 'acme/api@t' });
	add(system, 'mom', { repo: 'acme/ops', track: 't', state: 'working' });
	await system.messaging.send('acme/web@t', 'message', { to: 'acme/api@t', text: 'fyi' });
	system.messaging.announceCatalog();
	expect(await system.waker.step()).toEqual([]);
	await system.messaging.send('acme/db@t', 'message', { to: 'acme/api@t', text: 'my result' });
	expect(await system.waker.step()).toEqual(['acme/api@t']);
	await system.messaging.send('acme/ops@t', 'message', { to: 'acme/api@t', text: 'and from the one that started you' });
	expect(await system.waker.step()).toEqual(['acme/api@t']);
	expect(herdr.woken).toHaveLength(2);
});

test('a slot woken past the wake budget in an hour is held, the user told once, and woken again once the user messages it', async () => {
	const { system, herdr } = makeSystem();
	system.config.change({ wake_budget: 2 });
	add(system, 'a', { repo: 'acme/api', track: 'a', pane: 'w1:p1', state: 'idle' });
	add(system, 'b', { repo: 'acme/web', track: 'a', state: 'working', lead: 'acme/api@a' });
	const start = Date.now();
	for (let i = 0; i < 4; i++) {
		await system.messaging.send('acme/web@a', 'message', { to: 'acme/api@a', text: `note ${i}` });
		await system.waker.step(start + i * 1000);
	}
	expect(herdr.woken).toHaveLength(2);
	const told = system.bus.pending(USER).filter((m) => m.from === BUS);
	expect(told.map((m) => m.body.text)).toEqual([expect.stringMatching(/^acme\/api@a was woken 2 times in the last hour, past the wake budget/)]);
	await system.messaging.send(USER, 'message', { to: 'acme/api@a', text: 'carry on' });
	await system.waker.step(start + 5000);
	expect(herdr.woken).toHaveLength(3);
});

test('the wake budget counts only the last hour', async () => {
	const { system, herdr } = makeSystem();
	system.config.change({ wake_budget: 1 });
	add(system, 'a', { repo: 'acme/api', track: 'a', pane: 'w1:p1', state: 'idle' });
	const start = Date.now();
	await system.messaging.send(USER, 'message', { to: 'acme/api@a', text: 'one' });
	await system.waker.step(start);
	await system.messaging.send(BUS, 'message', { to: 'acme/api@a', text: 'two' });
	await system.waker.step(start + 61 * 60_000);
	expect(herdr.woken).toHaveLength(2);
});

test('a Message to your own slot is refused', async () => {
	const { system } = makeSystem();
	add(system, 'a', { repo: 'acme/api', track: 'a', state: 'working' });
	expect((await refusal(() => system.messaging.send('acme/api@a', 'message', { to: 'acme/api@a', text: 'note to self' }))).message).toMatch(/own slot/);
});

test("waiting answers the newest unread Message's id, marks nothing read, and never moves a landing ask on", async () => {
	const { system } = makeSystem();
	add(system, 'a', { repo: 'acme/api', track: 'a', state: 'working', stage: 'land_review' });
	expect(await system.messaging.send('acme/api@a', 'waiting', {})).toEqual({ newest: null });
	await system.messaging.send('acme/api@a', 'ask', { kind: 'done', text: 'Land it?' });
	const sent = await system.messaging.send(USER, 'message', { to: 'acme/api@a', text: 'yes' });
	expect(await system.messaging.send('acme/api@a', 'waiting', {})).toEqual({ newest: sent.sent });
	expect(system.bus.pending('acme/api@a')).toHaveLength(1);
	expect(system.bus.session('a').stage).toBe('land_review');
});

test("an agent blocked on its question is released once, when the user answers on the page, and then woken", async () => {
	const { system, herdr } = makeSystem();
	add(system, 'q', { repo: 'acme/api', track: 'q', pane: 'w1:p4', state: 'blocked' });
	add(system, 'perm', { repo: 'acme/api', track: 'perm', pane: 'w1:p5', state: 'blocked' });
	await system.messaging.send('acme/api@q', 'ask', { kind: 'question', text: 'Which way?' });
	await system.waker.step();
	expect(herdr.dismissed).toEqual([]);
	await system.messaging.send(USER, 'message', { to: 'acme/api@q', text: 'the left one' });
	await system.messaging.send(USER, 'message', { to: 'acme/api@perm', text: 'hi' });
	await system.waker.step();
	await system.waker.step();
	expect(herdr.dismissed).toEqual(['w1:p4']);
	system.bus.updateSession('q', { state: 'idle' });
	expect(await system.waker.step()).toEqual(['acme/api@q']);
});
