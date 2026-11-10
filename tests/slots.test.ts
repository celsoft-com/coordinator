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

const CLAUDE = '0b6f2a4e-6c1d-4c0e-9a51-3d2f9e7a1c55';

/** A worktree of acme/api on track, made with git at path (its slot's place unless named). */
function worktree(system: System, track: string, path = system.launcher.worktree(API, track)): string {
	execFileSync('git', ['-C', system.launcher.checkout(API), 'worktree', 'add', '-q', '-b', track, path]);
	return path;
}

test('adopting with session records the slot under that Claude Session, so bringing it up resumes its conversation', async () => {
	const { system, herdr } = makeSystem();
	worktree(system, 'old/work');
	await system.messaging.send(USER, 'adopt', { type: 'free', track: 'old/work', repo: API, task: 'finish it', session: CLAUDE });
	const rec = system.bus.latestAt('acme/api@old/work')!;
	expect([rec.id, rec.adopted, isLive(rec)]).toEqual([CLAUDE, false, false]);
	system.launcher.launches = true;
	await system.slots.bringUp('acme/api@old/work', true);
	const argv = typed(herdr.relaunched[0][2]);
	expect(argv[argv.indexOf('--resume') + 1]).toBe(CLAUDE);
	expect(system.bus.liveAt('acme/api@old/work')!.id).toBe(CLAUDE);
});

test("an adopted Session whose Claude still runs is the slot's agent until stopped, then resumes", async () => {
	const { system, herdr } = makeSystem();
	worktree(system, 'old/work');
	await system.messaging.send(USER, 'adopt', { type: 'free', track: 'old/work', repo: API, task: 'finish it', session: CLAUDE });
	system.launcher.launches = true;
	herdr.panesNow = [pane('w1:p30', { claudeSession: CLAUDE })];
	await system.slots.bringUp('acme/api@old/work', true);
	expect(system.bus.liveAt('acme/api@old/work')!.pane).toBe('w1:p30');
	await expect(system.messaging.send(USER, 'adopt', { type: 'free', track: 'old/work', repo: API, task: 'x' })).rejects.toThrow(
		/has an agent running.*stop it first/
	);
	herdr.panesNow = [];
	await system.launcher.stop('acme/api@old/work');
	await system.messaging.send(USER, 'resume', { to: 'acme/api@old/work' });
	await untilLive(system, 'acme/api@old/work');
	const argv = typed(herdr.relaunched[0][2]);
	expect(argv[argv.indexOf('--resume') + 1]).toBe(CLAUDE);
});

test('adopting again replaces the latest record of a slot with no agent running, keeping its properties', async () => {
	const { system } = makeSystem();
	worktree(system, 'old/work');
	await system.messaging.send(USER, 'adopt', { type: 'free', track: 'old/work', repo: API, task: 'first' });
	const first = system.bus.latestAt('acme/api@old/work')!;
	await system.messaging.send(USER, 'slot_property', { slot: 'acme/api@old/work', name: 'Version', value: '1' });
	await system.messaging.send(USER, 'adopt', { type: 'free', track: 'old/work', repo: API, task: 'second', session: CLAUDE });
	expect(system.bus.find({ id: first.id })).toBeNull();
	const now = system.bus.latestAt('acme/api@old/work')!;
	expect([now.id, now.task, now.properties.map((p) => p.value)]).toEqual([CLAUDE, 'second', ['1']]);
	await system.messaging.send(USER, 'adopt', { type: 'free', track: 'old/work', repo: API, task: 'third', session: CLAUDE });
	expect(system.bus.latestAt('acme/api@old/work')!.task).toBe('third');
});

test("a session already another slot's is refused", async () => {
	const { system } = makeSystem();
	worktree(system, 'a');
	worktree(system, 'b');
	await system.messaging.send(USER, 'adopt', { type: 'free', track: 'a', repo: API, task: 'x', session: CLAUDE });
	await expect(system.messaging.send(USER, 'adopt', { type: 'free', track: 'b', repo: API, task: 'x', session: CLAUDE })).rejects.toThrow(
		/already acme\/api@a's on the bus/
	);
});

test('a branch checked out outside its slot place is refused for adopt and start, naming the move that fixes it', async () => {
	const { system } = makeSystem();
	const elsewhere = join(dirname(system.launcher.checkout(API)), 'herdr-wt');
	worktree(system, 'old/work', elsewhere);
	const move = new RegExp(`checked out at .*herdr-wt.*mkdir -p .*worktrees/old/work/acme && git .*worktree move .*herdr-wt .*worktrees/old/work/acme/api`);
	await expect(system.messaging.send(USER, 'adopt', { type: 'free', track: 'old/work', repo: API, task: 'x' })).rejects.toThrow(move);
	await expect(system.launcher.start('free', 'old/work', 'x', USER, API)).rejects.toThrow(move);
	const place = system.launcher.worktree(API, 'old/work');
	mkdirSync(dirname(place), { recursive: true });
	execFileSync('git', ['-C', elsewhere, 'worktree', 'move', elsewhere, place]);
	await expect(system.messaging.send(USER, 'adopt', { type: 'free', track: 'old/work', repo: API, task: 'x' })).resolves.toEqual({
		adopted: 'acme/api@old/work'
	});
});
