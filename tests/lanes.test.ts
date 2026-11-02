/** Bringing a known lane back up, taking the first step that works: reconnect, resume, then a fresh Claude told it was restarted. */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { pane } from '../src/lib/server/herdr/pane';
import { isLive, SEAN, sessionAddress, type Session } from '../src/lib/server/model';
import type { System } from '../src/lib/server/system';
import { makeSystem, type FakeHerdr } from './helpers';

const API = 'acme/api';

/** The claude argv the launch script a pane is told to run execs, from the launch.json beside it. */
function typed(command: string[]): string[] {
	return JSON.parse(readFileSync(join(dirname(command[1]), 'launch.json'), 'utf8'));
}

/** A system with launches on and an agent in acme/api@web/login whose Claude has gone. */
async function withEnded(): Promise<{ system: System; herdr: FakeHerdr; ended: Session; lane: string }> {
	const { system, herdr } = makeSystem();
	system.launcher.launches = true;
	const s = await system.launcher.start('free', 'web/login', 'fix the login', SEAN, API);
	system.bus.updateSession(s.id, { ended: '2026-01-01T00:00:00+00:00', state: 'gone' });
	return { system, herdr, ended: system.bus.session(s.id), lane: sessionAddress(s)! };
}

async function untilLive(system: System, lane: string): Promise<void> {
	for (let i = 0; i < 50 && !system.bus.liveAt(lane); i++) await new Promise((r) => setTimeout(r, 50));
}

test('a lane the bus never knew is refused', async () => {
	const { system } = makeSystem();
	await expect(system.lanes.bringUp('acme/api@nowhere')).rejects.toThrow(/no record of the lane acme\/api@nowhere/);
});

test('a lane whose Claude still runs is reconnected without a launch', async () => {
	const { system, herdr, ended, lane } = await withEnded();
	herdr.panesNow = [pane('w1:p30', { claudeSession: ended.id })];
	await system.lanes.bringUp(lane, true);
	const s = system.bus.liveAt(lane)!;
	expect(s.id).toBe(ended.id);
	expect(s.pane).toBe('w1:p30');
	expect(herdr.relaunched).toEqual([]);
});

test('a lane resumes its own conversation first', async () => {
	const { system, herdr, ended, lane } = await withEnded();
	await system.lanes.bringUp(lane, true);
	const s = system.bus.liveAt(lane)!;
	expect(s.id).toBe(ended.id);
	const [branch, path, command] = herdr.relaunched[0];
	const argv = typed(command);
	expect([branch, path]).toEqual(['web/login', ended.cwd]);
	expect(argv[argv.indexOf('--resume') + 1]).toBe(ended.id);
	expect(argv).not.toContain('--session-id');
});

test('when resume fails, a fresh Claude is told it was restarted', async () => {
	const { system, herdr, ended, lane } = await withEnded();
	herdr.fails = new Set([ended.id]);
	await system.lanes.bringUp(lane, true);
	const s = system.bus.liveAt(lane)!;
	expect(s.id).not.toBe(ended.id);
	expect([s.key, s.parent, s.task]).toEqual(['web/login', SEAN, 'fix the login']);
	const argv = typed(herdr.relaunched[1][2]);
	expect(argv[argv.indexOf('--session-id') + 1]).toBe(s.id);
	expect(argv.at(-1)).toContain('You were restarted in your lane');
	expect(argv.at(-1)).toContain('Your task was: fix the login');
	expect(system.bus.session(ended.id).state).toBe('failed');
});

test('a missing clone is cloned before the fresh start', async () => {
	const { system, herdr, ended, lane } = await withEnded();
	const cloned: string[] = [];
	herdr.fails = new Set([ended.id]);
	rmSync(system.launcher.checkout(API), { recursive: true, force: true });
	system.catalogs.repos.clone = async (_root: string, repo: string) => {
		cloned.push(repo);
		mkdirSync(join(system.launcher.checkout(repo), '.git'), { recursive: true });
	};
	await system.lanes.bringUp(lane, true);
	expect(cloned).toEqual([API]);
	expect(system.bus.liveAt(lane)).toBeTruthy();
});

test('a message to a known lane with no agent is held and brings it up', async () => {
	const { system, lane } = await withEnded();
	const out = await system.messaging.send(SEAN, 'message', { to: lane, text: 'carry on' });
	expect(out).toHaveProperty('held');
	await untilLive(system, lane);
	expect(system.bus.liveAt(lane)).toBeTruthy();
	expect(system.bus.pending(lane).map((m) => m.body.text)).toEqual(['carry on']);
});

test('resume brings a lane back up and is refused while it runs', async () => {
	const { system, lane } = await withEnded();
	await system.messaging.send(SEAN, 'resume', { to: lane });
	await untilLive(system, lane);
	await expect(system.messaging.send(SEAN, 'resume', { to: lane })).rejects.toThrow(/already has an agent running/);
});

test('an existing worktree is adopted as a lane and comes up fresh when messaged', async () => {
	const { system, herdr } = makeSystem();
	const checkout = system.launcher.checkout(API);
	const path = system.launcher.worktree(API, 'old/work');
	execFileSync('git', ['-C', checkout, 'worktree', 'add', '-q', '-b', 'old/work', path]);
	const out = await system.messaging.send(SEAN, 'adopt', { type: 'free', key: 'old/work', repo: API, task: 'finish the old work' });
	expect(out).toEqual({ adopted: 'acme/api@old/work' });
	const rec = system.bus.lane('acme/api@old/work')!;
	expect(rec.adopted).toBe(true);
	expect(isLive(rec)).toBe(false);
	expect(rec.cwd).toBe(path);
	await expect(system.messaging.send(SEAN, 'adopt', { type: 'free', key: 'old/work', repo: API, task: 'x' })).rejects.toThrow(
		/already knows/
	);
	system.launcher.launches = true;
	await system.lanes.bringUp('acme/api@old/work', true);
	const s = system.bus.liveAt('acme/api@old/work')!;
	expect(herdr.relaunched).toHaveLength(1);
	expect(typed(herdr.relaunched[0][2])).not.toContain('--resume');
	expect(typed(herdr.relaunched[0][2]).at(-1)).toContain('You were given this lane');
	expect(system.bus.find({ id: rec.id })).toBeNull();
	expect(s.adopted).toBe(false);
});

test('adopting needs the worktree at its lane place', async () => {
	const { system } = makeSystem();
	await expect(system.messaging.send(SEAN, 'adopt', { type: 'free', key: 'nowhere', repo: API, task: 'x' })).rejects.toThrow(
		/no worktree of acme\/api on branch nowhere/
	);
});
