/** Bringing a known slot back up, taking the first step that works: reconnect, resume, then a fresh Claude told it was restarted. */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { pane } from '../src/lib/server/herdr/pane';
import { isLive, USER, slotOf, type Session } from '../src/lib/server/model';
import type { System } from '../src/lib/server/system';
import { makeSystem, type FakeHerdr } from './helpers';

const API = 'acme/api';

/** The claude argv the launch script a pane is told to run execs, from the launch.json beside it. */
function typed(command: string[]): string[] {
	return JSON.parse(readFileSync(join(dirname(command[1]), 'launch.json'), 'utf8'));
}

/** A system with launches on and an agent in acme/api@web/login whose Claude has gone. */
async function withEnded(): Promise<{ system: System; herdr: FakeHerdr; ended: Session; slot: string }> {
	const { system, herdr } = makeSystem();
	system.launcher.launches = true;
	const s = await system.launcher.start('free', 'web/login', 'fix the login', USER, API);
	system.bus.updateSession(s.id, { ended: '2026-01-01T00:00:00+00:00', state: 'gone' });
	return { system, herdr, ended: system.bus.session(s.id), slot: slotOf(s)! };
}

async function untilLive(system: System, slot: string): Promise<void> {
	for (let i = 0; i < 50 && !system.bus.liveAt(slot); i++) await new Promise((r) => setTimeout(r, 50));
}

test('a slot the bus never knew is refused', async () => {
	const { system } = makeSystem();
	await expect(system.slots.bringUp('acme/api@nowhere')).rejects.toThrow(/no record of the slot acme\/api@nowhere/);
});

test('a slot whose Claude still runs is reconnected without a launch', async () => {
	const { system, herdr, ended, slot } = await withEnded();
	herdr.panesNow = [pane('w1:p30', { claudeSession: ended.id })];
	await system.slots.bringUp(slot, true);
	const s = system.bus.liveAt(slot)!;
	expect(s.id).toBe(ended.id);
	expect(s.pane).toBe('w1:p30');
	expect(herdr.relaunched).toEqual([]);
});

test('a slot resumes its own conversation first', async () => {
	const { system, herdr, ended, slot } = await withEnded();
	await system.slots.bringUp(slot, true);
	const s = system.bus.liveAt(slot)!;
	expect(s.id).toBe(ended.id);
	const [branch, path, command] = herdr.relaunched[0];
	const argv = typed(command);
	expect([branch, path]).toEqual(['web/login', ended.cwd]);
	expect(argv[argv.indexOf('--resume') + 1]).toBe(ended.id);
	expect(argv).not.toContain('--session-id');
});

test('when resume fails, a fresh Claude is told it was restarted', async () => {
	const { system, herdr, ended, slot } = await withEnded();
	herdr.fails = new Set([ended.id]);
	await system.slots.bringUp(slot, true);
	const s = system.bus.liveAt(slot)!;
	expect(s.id).not.toBe(ended.id);
	expect([s.track, s.parent, s.task]).toEqual(['web/login', USER, 'fix the login']);
	const argv = typed(herdr.relaunched[1][2]);
	expect(argv[argv.indexOf('--session-id') + 1]).toBe(s.id);
	expect(argv.at(-1)).toContain('You were restarted in your slot');
	expect(argv.at(-1)).toContain('Your task was: fix the login');
	expect(system.bus.session(ended.id).state).toBe('failed');
});

test('a missing clone is cloned before the fresh start', async () => {
	const { system, herdr, ended, slot } = await withEnded();
	const cloned: string[] = [];
	herdr.fails = new Set([ended.id]);
	rmSync(system.launcher.checkout(API), { recursive: true, force: true });
	system.catalogs.repos.git.clone = async (_root: string, repo: string) => {
		cloned.push(repo);
		mkdirSync(join(system.launcher.checkout(repo), '.git'), { recursive: true });
		return system.launcher.checkout(repo);
	};
	await system.slots.bringUp(slot, true);
	expect(cloned).toEqual([API]);
	expect(system.bus.liveAt(slot)).toBeTruthy();
});

test('a message to a known slot with no agent is held and brings it up', async () => {
	const { system, slot } = await withEnded();
	const out = await system.messaging.send(USER, 'message', { to: slot, text: 'carry on' });
	expect(out).toHaveProperty('held');
	await untilLive(system, slot);
	expect(system.bus.liveAt(slot)).toBeTruthy();
	expect(system.bus.pending(slot).map((m) => m.body.text)).toEqual(['carry on']);
});

test('resume brings a slot back up and is refused while it runs', async () => {
	const { system, slot } = await withEnded();
	await system.messaging.send(USER, 'resume', { to: slot });
	await untilLive(system, slot);
	await expect(system.messaging.send(USER, 'resume', { to: slot })).rejects.toThrow(/already has an agent running/);
});

test('an existing worktree is adopted as a slot and comes up fresh when messaged', async () => {
	const { system, herdr } = makeSystem();
	const checkout = system.launcher.checkout(API);
	const path = system.launcher.worktree(API, 'old/work');
	execFileSync('git', ['-C', checkout, 'worktree', 'add', '-q', '-b', 'old/work', path]);
	const out = await system.messaging.send(USER, 'adopt', { type: 'free', track: 'old/work', repo: API, task: 'finish the old work' });
	expect(out).toEqual({ adopted: 'acme/api@old/work' });
	const rec = system.bus.latestAt('acme/api@old/work')!;
	expect(rec.adopted).toBe(true);
	expect(isLive(rec)).toBe(false);
	expect(rec.cwd).toBe(path);
	await expect(system.messaging.send(USER, 'adopt', { type: 'free', track: 'old/work', repo: API, task: 'x' })).rejects.toThrow(
		/already knows/
	);
	system.launcher.launches = true;
	await system.slots.bringUp('acme/api@old/work', true);
	const s = system.bus.liveAt('acme/api@old/work')!;
	expect(herdr.relaunched).toHaveLength(1);
	expect(typed(herdr.relaunched[0][2])).not.toContain('--resume');
	expect(typed(herdr.relaunched[0][2]).at(-1)).toContain('You were given this slot');
	expect(system.bus.find({ id: rec.id })).toBeNull();
	expect(s.adopted).toBe(false);
});

test('adopting needs the worktree at its slot place', async () => {
	const { system } = makeSystem();
	await expect(system.messaging.send(USER, 'adopt', { type: 'free', track: 'nowhere', repo: API, task: 'x' })).rejects.toThrow(
		/no worktree of acme\/api on branch nowhere/
	);
});
