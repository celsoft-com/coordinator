import { expect, test } from 'vitest';
import { USER } from '../src/lib/server/model';
import { add, makeSystem } from './helpers';

test('an idle slot with mail is woken once, and a Dialog is skipped', async () => {
	const { system, herdr } = makeSystem();
	herdr.blocked = new Set(['w1:p9']);
	add(system, 'b', { repo: 'acme/api', track: 'b', pane: 'w1:p2', state: 'idle' });
	add(system, 'busy', { repo: 'acme/api', track: 'busy', pane: 'w1:p3', state: 'working' });
	add(system, 'dialog', { repo: 'acme/api', track: 'dialog', pane: 'w1:p9', state: 'idle' });
	for (const slot of ['b', 'busy', 'dialog']) await system.messaging.send(USER, 'message', { to: `acme/api@${slot}`, text: 'hi' });
	expect(await system.waker.step()).toEqual(['acme/api@b']);
	expect(herdr.woken).toEqual([['w1:p2', 'BUS: 1 new from user. Read them with the bus send tool, type read.']]);
	expect(await system.waker.step()).toEqual([]);
	await system.messaging.send('acme/api@b', 'read', {});
	await system.messaging.send(USER, 'message', { to: 'acme/api@b', text: 'again' });
	expect(await system.waker.step()).toEqual(['acme/api@b']);
});

test("the console is woken for the user's unread Messages, and reading them marks them read", async () => {
	const { system, herdr } = makeSystem();
	add(system, 'a', { repo: 'acme/api', track: 'a' });
	add(system, 'con', { type: 'console', track: 'console', pane: 'w9:p1', state: 'idle' });
	await system.messaging.send('acme/api@a', 'message', { to: USER, text: 'done' });
	expect(await system.waker.step()).toEqual([USER]);
	expect(herdr.woken).toEqual([['w9:p1', 'BUS: 1 new from acme/api@a. Read them with the bus send tool, type read.']]);
	await system.messaging.sendFrom(system.bus.session('con'), 'read', {});
	expect(system.bus.pending(USER)).toEqual([]);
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
