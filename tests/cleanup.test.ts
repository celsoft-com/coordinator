/** Cleaning up a Session: chosen steps run in order, the preview shows what deleting loses, and forgetting tells the slots it messaged. */

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { pane } from '../src/lib/server/herdr/pane';
import { isLive, SEAN, slotOf, type Session } from '../src/lib/server/model';
import type { System } from '../src/lib/server/system';
import { add, makeSystem, type FakeHerdr } from './helpers';

const API = 'acme/api';

/** A system with launches on and an agent started in acme/api@web/login. */
async function withAgent(): Promise<{ system: System; herdr: FakeHerdr; tmp: string; agent: Session; slot: string }> {
	const { system, herdr, tmp } = makeSystem();
	system.launcher.launches = true;
	const s = await system.launcher.start('free', 'web/login', 'x', SEAN, API);
	const agent = system.bus.session(s.id);
	return { system, herdr, tmp, agent, slot: slotOf(agent)! };
}

test('an agent whose work has not landed has every step, with its worktree and branch unticked', async () => {
	const { system, agent } = await withAgent();
	const p = await system.cleanup.preview(agent.id);
	expect(p.steps.map((s) => [s.step, s.ticked])).toEqual([
		['stop', true],
		['close', true],
		['worktree', false],
		['branch', false],
		['forget', true]
	]);
	expect(p).toMatchObject({ label: 'acme/api@web/login', stage: 'planning', landed: false });
});

test('a landed slot has every step ticked', async () => {
	const { system, agent } = await withAgent();
	system.bus.updateSession(agent.id, { stage: 'landed' });
	const p = await system.cleanup.preview(agent.id);
	expect(p.steps.every((s) => s.ticked)).toBe(true);
	expect(p.landed).toBe(true);
});

test('the preview shows uncommitted changes and commits on no remote', async () => {
	const { system, agent, tmp } = await withAgent();
	const checkout = system.launcher.checkout(API);
	const worktree = join(tmp, 'wt');
	execFileSync('git', ['-C', checkout, 'worktree', 'add', '-q', '-b', 'web/login', worktree]);
	writeFileSync(join(worktree, 'new.txt'), 'x');
	execFileSync('git', ['-C', worktree, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'local work']);
	system.bus.updateSession(agent.id, { cwd: worktree });
	const p = await system.cleanup.preview(agent.id);
	expect(p.changes).toEqual(['?? new.txt']);
	expect(p.unpushed.map((line) => line.split(' ').slice(1).join(' '))).toEqual(['local work', 'init']);
});

test('chosen steps run in order, and a partial cleanup keeps the slot', async () => {
	const { system, herdr, agent, slot } = await withAgent();
	herdr.panesNow = [pane(agent.pane!, { workspace: 'w1', cwd: agent.cwd, claudeSession: agent.id })];
	await system.cleanup.run(agent.id, ['worktree', 'stop'], true);
	expect(herdr.ended).toEqual([agent.pane]);
	expect(herdr.closed).toEqual([]);
	expect(herdr.removed).toEqual([[API, 'web/login', true]]);
	const rec = system.bus.session(agent.id);
	expect(rec.state).toBe('stopped');
	expect(isLive(rec)).toBe(false);
	expect(system.bus.latestAt(slot)).toBeTruthy();
});

test('forget releases its issues, tells the slots it messaged, then removes it and its messages', async () => {
	const { system, agent, slot } = await withAgent();
	add(system, 'other', { repo: API, track: 'other' });
	await system.messaging.send('acme/api@other', 'message', { to: slot, text: 'hi' });
	await system.messaging.send(slot, 'message', { to: SEAN, text: 'for sean' });
	await system.issues.open(slot, 'fix', 'Fix it', '', null, slot);
	await system.cleanup.run(agent.id, ['stop', 'forget'], true);
	expect(system.bus.latestAt(slot)).toBeNull();
	expect(system.bus.find({ id: agent.id })).toBeNull();
	expect(system.bus.issue('acme/api#fix')!.holder).toBeNull();
	const msgs = system.bus.snapshot().messages;
	expect(msgs.filter((m) => m.to === slot || m.from === slot)).toEqual([]);
	const told = msgs.filter((m) => m.to === 'acme/api@other');
	expect(told.at(-1)!.from).toBe('bus');
	expect(told.at(-1)!.body.text).toContain('cleaned up the slot acme/api@web/login');
	await expect(system.messaging.send(SEAN, 'message', { to: slot, text: 'x' })).rejects.toThrow(/no record of the slot/);
});

test('a cleanup with no steps or an unknown step is refused', async () => {
	const { system, agent } = await withAgent();
	await expect(system.cleanup.run(agent.id, [])).rejects.toThrow(/choose at least one/);
	await expect(system.cleanup.run(agent.id, ['explode'])).rejects.toThrow(/unknown cleanup step/);
});

test('deleting a branch that was never made is done, and the cleanup goes on', async () => {
	const { system, agent } = await withAgent();
	await system.cleanup.run(agent.id, ['branch', 'forget'], true);
	expect(system.bus.find({ id: agent.id })).toBeNull();
});

test('a pane that now runs another Claude is never stopped or closed', async () => {
	const { system, herdr, agent } = await withAgent();
	herdr.panesNow = [pane(agent.pane!, { workspace: 'w1', cwd: agent.cwd, claudeSession: 'someone-else' })];
	await system.cleanup.run(agent.id, ['stop', 'close', 'forget'], true);
	expect(herdr.ended).toEqual([]);
	expect(herdr.closed).toEqual([]);
	expect(system.bus.find({ id: agent.id })).toBeNull();
});

test('forgetting an older Session of a slot removes only its record', async () => {
	const { system, agent, slot } = await withAgent();
	system.bus.addSession({ ...agent, id: 'newer', started: '2099-01-01T00:00:00+00:00' });
	await system.messaging.send(SEAN, 'message', { to: slot, text: 'keep me' });
	await system.cleanup.run(agent.id, ['forget'], true);
	expect(system.bus.find({ id: agent.id })).toBeNull();
	expect(system.bus.latestAt(slot)!.id).toBe('newer');
	expect(system.bus.snapshot().messages.filter((m) => m.to === slot && m.type === 'message').map((m) => m.body.text)).toEqual(['keep me']);
});
