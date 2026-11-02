/** Cleaning up a Session: chosen steps run in order, the preview shows what deleting loses, and forgetting tells the lanes it messaged. */

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { pane } from '../src/lib/server/herdr/pane';
import { isLive, SEAN, sessionAddress, type Session } from '../src/lib/server/model';
import type { System } from '../src/lib/server/system';
import { add, makeSystem, type FakeHerdr } from './helpers';

const API = 'acme/api';

/** A system with launches on and an agent started in acme/api@web/login. */
async function withAgent(): Promise<{ system: System; herdr: FakeHerdr; tmp: string; agent: Session; lane: string }> {
	const { system, herdr, tmp } = makeSystem();
	system.launcher.launches = true;
	const s = await system.launcher.start('free', 'web/login', 'x', SEAN, API);
	const agent = system.bus.session(s.id);
	return { system, herdr, tmp, agent, lane: sessionAddress(agent)! };
}

test('an agent can have every step, and all but the branch are ticked', async () => {
	const { system, agent } = await withAgent();
	const p = await system.cleanup.preview(agent.id);
	expect(p.steps.map((s) => [s.step, s.ticked])).toEqual([
		['stop', true],
		['close', true],
		['worktree', true],
		['branch', false],
		['forget', true]
	]);
	expect(p.label).toBe('acme/api@web/login');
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

test('chosen steps run in order, and a partial cleanup keeps the lane', async () => {
	const { system, herdr, agent, lane } = await withAgent();
	herdr.panesNow = [pane(agent.pane!, { workspace: 'w1', cwd: agent.cwd, claudeSession: agent.id })];
	await system.cleanup.run(agent.id, ['worktree', 'stop'], true);
	expect(herdr.ended).toEqual([agent.pane]);
	expect(herdr.closed).toEqual([]);
	expect(herdr.removed).toEqual([[API, 'web/login', true]]);
	const rec = system.bus.session(agent.id);
	expect(rec.state).toBe('stopped');
	expect(isLive(rec)).toBe(false);
	expect(system.bus.lane(lane)).toBeTruthy();
});

test('forget releases its issues, tells the lanes it messaged, then removes it and its messages', async () => {
	const { system, agent, lane } = await withAgent();
	add(system, 'other', { repo: API, key: 'other' });
	await system.messaging.send('acme/api@other', 'message', { to: lane, text: 'hi' });
	await system.messaging.send(lane, 'message', { to: SEAN, text: 'for sean' });
	await system.issues.open(lane, 'fix', 'Fix it', '', null, lane);
	await system.cleanup.run(agent.id, ['stop', 'forget'], true);
	expect(system.bus.lane(lane)).toBeNull();
	expect(system.bus.find({ id: agent.id })).toBeNull();
	expect(system.bus.issue('acme/api#fix')!.holder).toBeNull();
	const msgs = system.bus.snapshot().messages;
	expect(msgs.filter((m) => m.to === lane || m.from === lane)).toEqual([]);
	const told = msgs.filter((m) => m.to === 'acme/api@other');
	expect(told.at(-1)!.from).toBe('bus');
	expect(told.at(-1)!.body.text).toContain('cleaned up the lane acme/api@web/login');
	await expect(system.messaging.send(SEAN, 'message', { to: lane, text: 'x' })).rejects.toThrow(/no record of the lane/);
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

test('forgetting an older Session of a lane removes only its record', async () => {
	const { system, agent, lane } = await withAgent();
	system.bus.addSession({ ...agent, id: 'newer', started: '2099-01-01T00:00:00+00:00' });
	await system.messaging.send(SEAN, 'message', { to: lane, text: 'keep me' });
	await system.cleanup.run(agent.id, ['forget'], true);
	expect(system.bus.find({ id: agent.id })).toBeNull();
	expect(system.bus.lane(lane)!.id).toBe('newer');
	expect(system.bus.snapshot().messages.filter((m) => m.to === lane).map((m) => m.body.text)).toEqual(['keep me']);
});
