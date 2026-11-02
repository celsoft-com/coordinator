import { join } from 'node:path';
import { expect, test } from 'vitest';
import { pane, type Pane } from '../src/lib/server/herdr/pane';
import type { AgentState } from '../src/lib/server/herdr/types';
import { isLive } from '../src/lib/server/model';
import { add, makeSystem } from './helpers';

function claudePane(id: string, claudeSession: string, state: AgentState = 'idle', cwd = '/somewhere'): Pane {
	return pane(id, { workspace: 'w1', cwd, title: 't', claudeSession, state });
}

test('a Claude the server did not start is never recorded', () => {
	const { system } = makeSystem();
	const worktree = join(system.config.developmentPath(), 'worktrees', 'slot', 'acme', 'api');
	system.tracker.sync([claudePane('w1:p1', 'not-ours', 'idle', worktree), claudePane('w1:p2', 'elsewhere')]);
	expect(system.bus.sessions()).toEqual([]);
});

test('agents are matched by their Claude session', () => {
	const { system } = makeSystem();
	add(system, 'aaaa-1111');
	system.tracker.sync([claudePane('w1:p1', 'aaaa-1111', 'working'), claudePane('w1:p2', 'bbbbbbbb-2'), pane('w1:p3')]);
	const rec = system.bus.session('aaaa-1111');
	expect([rec.state, rec.pane]).toEqual(['working', 'w1:p1']);
	expect(system.bus.sessions().map((s) => s.id)).toEqual(['aaaa-1111']);
});

test('an agent gone from Herdr ends, and returns when resumed', () => {
	const { system } = makeSystem();
	add(system, 'bbbbbbbb-2');
	system.tracker.sync([claudePane('w1:p2', 'bbbbbbbb-2')]);
	system.tracker.sync([]);
	expect(system.bus.session('bbbbbbbb-2').state).toBe('gone');
	system.tracker.sync([claudePane('w1:p9', 'bbbbbbbb-2')]);
	const rec = system.bus.session('bbbbbbbb-2');
	expect(isLive(rec)).toBe(true);
	expect(rec.pane).toBe('w1:p9');
});

test('a just-started agent is not ended before Herdr sees it', () => {
	const { system } = makeSystem();
	add(system, 'c');
	system.tracker.sync([]);
	expect(isLive(system.bus.session('c'))).toBe(true);
});

test('an agent whose tab is open but shows no Claude is never gone', () => {
	const { system } = makeSystem();
	add(system, 'c', { pane: 'w1:p5', started: '2020-01-01T00:00:00+00:00' });
	system.tracker.sync([pane('w1:p5')]);
	expect(isLive(system.bus.session('c'))).toBe(true);
	expect(system.bus.session('c').state).toBe('starting');
	system.tracker.sync([]);
	expect(system.bus.session('c').state).toBe('gone');
});

test("run hands Herdr's panes to sync", async () => {
	const { system, herdr } = makeSystem();
	add(system, 'cccccccc-3');
	herdr.panesNow = [claudePane('w1:p2', 'cccccccc-3')];
	await system.tracker.run(() => true);
	expect(system.bus.session('cccccccc-3').pane).toBe('w1:p2');
});
