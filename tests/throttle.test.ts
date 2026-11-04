/** The throttle: its rules on one sample, a level that moves only when samples hold, and what it does at each level. */

import { expect, test, vi } from 'vitest';
import { BUS, USER, type SessionInput } from '../src/lib/server/model';
import { agentMemory, parsePs } from '../src/lib/server/resources';
import * as settings from '../src/lib/server/settings';
import { ASK_MS, PACE_MS, PAUSE_TEXT, RESUME_MS } from '../src/lib/server/system/throttle';
import { highLoad, LEAVE_MS, lowDisk, memoryLevel, Steady } from '../src/lib/server/throttle';
import type { Resources } from '../src/lib/view';
import { add, FakeHerdr, makeSystem, refusal } from './helpers';
import { pane } from '../src/lib/server/herdr/pane';

const S = settings.load({});

/** A sample of an 8 GB Mac, with whatever a test changes. */
function reading(change: Partial<{ available: number; pressure: Resources['memory']['pressure']; swap: number; free: number; load: number }> = {}): Resources {
	return {
		memory: { available: change.available ?? 4, total: 8, pressure: change.pressure ?? 'normal' },
		swap: change.swap ?? 0,
		disk: { free: change.free ?? 200, total: 400 },
		load: { now: change.load ?? 2, cores: 8 }
	};
}
const SOFT = reading({ available: 1.2 });
const HARD = reading({ pressure: 'critical' });
const OK = reading();

test('memory is short by available memory, swap, or a critical pressure, each against its own limit; a warning pressure alone is not', () => {
	expect(memoryLevel(OK, S)).toBe('ok');
	expect(memoryLevel(reading({ pressure: 'warning' }), S)).toBe('ok');
	expect(memoryLevel(SOFT, S)).toBe('soft');
	expect(memoryLevel(HARD, S)).toBe('hard');
	expect(memoryLevel(reading({ available: 1.2 }), S)).toBe('soft');
	expect(memoryLevel(reading({ available: 0.4 }), S)).toBe('hard');
	expect(memoryLevel(reading({ swap: 4 }), S)).toBe('soft');
	expect(memoryLevel(reading({ swap: 6 }), S)).toBe('hard');
	expect(memoryLevel(reading({ available: 1.2 }), { ...S, soft_available_percent: 10 })).toBe('ok');
	expect(lowDisk(reading({ free: 40 }), S)).toBe(true);
	expect(lowDisk(reading({ free: 41 }), S)).toBe(false);
	expect(highLoad(reading({ load: 16 }), S)).toBe(true);
	expect(highLoad(reading({ load: 15.9 }), S)).toBe(false);
});

test('a level rises after two samples in a row above it, to the lower of them, and falls only after a minute below', () => {
	const s = new Steady();
	expect(s.next('hard', 0)).toBe('ok');
	expect(s.next('ok', 5)).toBe('ok');
	expect(s.next('hard', 10)).toBe('ok');
	expect(s.next('soft', 15)).toBe('soft');
	expect(s.next('hard', 20)).toBe('soft');
	expect(s.next('hard', 25)).toBe('hard');
	expect(s.next('soft', 30)).toBe('hard');
	expect(s.next('hard', 35)).toBe('hard');
	expect(s.next('ok', 40)).toBe('hard');
	expect(s.next('ok', 40 + LEAVE_MS - 1)).toBe('hard');
	expect(s.next('ok', 40 + LEAVE_MS)).toBe('ok');
});

/** A system whose throttle has agents in Herdr: live sessions with panes, at rest or working. */
function withAgents(agents: (SessionInput & { id: string })[], memory: Record<string, number> = {}) {
	const herdr = new FakeHerdr(agents.filter((a) => a.pane).map((a) => pane(a.pane!, { claudeSession: a.id, state: 'idle' })));
	const made = makeSystem(undefined, herdr);
	for (const a of agents) add(made.system, a.id, { type: 'free', parent: 'acme/api@planning', repo: 'acme/api', ...a });
	const t = made.system.throttle;
	(t as unknown as { memory: unknown }).memory = async (ids: string[]) => new Map(ids.map((id) => [id, memory[id] ?? 0]));
	return { ...made, t };
}

/** Feed samples until the level holds, one action allowed at the end. */
async function at(t: { step: (r: Resources, at: number) => Promise<void> }, r: Resources, when: number): Promise<void> {
	await t.step(r, when - 5);
	await t.step(r, when);
}

test('past soft, new work is held: a start, a message bringing a slot up, and a resume, each slot once', async () => {
	const { system, t } = withAgents([{ id: 'x', track: 'old', ended: '2099-01-01T00:00:00+00:00', state: 'stopped' }]);
	await at(t, SOFT, 1_000_000);
	expect(t.holding()).toBe('memory is short');
	const started = await system.messaging.send(USER, 'start', { type: 'free', track: 'later', task: 'T', repo: 'acme/api' });
	expect(started).toEqual({ held: 1, reason: 'memory is short, so the throttle starts it once resources recover and tells you by message' });
	const sent = await system.messaging.send(USER, 'message', { to: 'acme/api@old', text: 'hi' });
	expect(sent.held).toContain('memory is short');
	await system.messaging.send(USER, 'resume', { to: 'acme/api@old' });
	expect(system.bus.throttle().held.map((h) => [h.kind, h.body.to ?? h.body.track])).toEqual([['start', 'later'], ['bring_up', 'acme/api@old']]);
	expect(system.bus.pending('acme/api@old').map((m) => m.body.text)).toEqual(['hi']);
});

test('a held start naming an issue holds the issue for its slot at once, and gives it the task line when it runs', async () => {
	const { system, t } = withAgents([]);
	await system.issues.open(USER, 'later', 'Later', '', 'acme/api');
	await at(t, SOFT, 1_000_000);
	const started = await system.messaging.send(USER, 'start', { type: 'free', track: 'later', task: 'T', repo: 'acme/api', issue: 'acme/api#later' });
	expect(started.held).toBe(1);
	expect(system.bus.issue('acme/api#later')!.holder).toBe('acme/api@later');
	await system.messaging.release(system.bus.throttle().held[0]);
	expect(system.bus.liveAt('acme/api@later')!.task).toContain('You hold the issue acme/api#later.');
});

test('past soft, idle agents are closed one at a time, longest idle first, never one with Messages to read, and the user\'s last', async () => {
	const { system, t } = withAgents([
		{ id: 'user', track: 'mine', parent: USER, pane: 'w:1', state: 'idle', idle_since: '2026-01-01T00:00:00+00:00' },
		{ id: 'old', track: 'old', pane: 'w:2', state: 'idle', idle_since: '2026-01-02T00:00:00+00:00' },
		{ id: 'new', track: 'new', pane: 'w:3', state: 'done', idle_since: '2026-01-03T00:00:00+00:00' },
		{ id: 'mail', track: 'mail', pane: 'w:4', state: 'idle', idle_since: '2026-01-01T00:00:00+00:00' },
		{ id: 'busy', track: 'busy', pane: 'w:5', state: 'working' },
		{ id: 'ask', track: 'ask', pane: 'w:6', state: 'blocked' }
	]);
	system.bus.record('acme/api@planning', 'acme/api@mail', 'message', { to: 'acme/api@mail', text: 'read me' });
	const T = 1_000_000;
	await at(t, SOFT, T);
	const ended = () => system.bus.sessions().filter((s) => s.ended).map((s) => s.id);
	expect(ended()).toEqual(['old']);
	expect(system.bus.session('old').state).toBe('stopped');
	expect(system.bus.pending('acme/api@old')[0].body.text).toContain('while you were idle, because memory was short (pressure normal, 1.2 GB available (15%, soft at 15%), swap 0.0 GB (0%, soft at 50%)).');
	await t.step(SOFT, T + PACE_MS - 1);
	expect(ended()).toEqual(['old']);
	await t.step(SOFT, T + PACE_MS);
	expect(system.bus.throttle().last).toBe('closed idle acme/api@new (pressure normal, 1.2 GB available (15%, soft at 15%), swap 0.0 GB (0%, soft at 50%))');
	await t.step(SOFT, T + 2 * PACE_MS);
	expect(system.bus.throttle().last).toBe('closed idle acme/api@mine (pressure normal, 1.2 GB available (15%, soft at 15%), swap 0.0 GB (0%, soft at 50%))');
	await t.step(SOFT, T + 3 * PACE_MS);
	expect(ended()).not.toContain('busy');
	expect(ended()).not.toContain('ask');
	expect(ended()).not.toContain('mail');
});

test('an idle agent closed before its work landed is held to come back once resources recover; a landed one is not', async () => {
	const { system, t } = withAgents([
		{ id: 'mid', track: 'mid', pane: 'w:1', state: 'idle', stage: 'building', idle_since: '2026-01-01T00:00:00+00:00' },
		{ id: 'done', track: 'done', pane: 'w:2', state: 'idle', stage: 'landed', idle_since: '2026-01-02T00:00:00+00:00' }
	]);
	const release = vi.fn(async () => {});
	t.release = release;
	const T = 1_000_000;
	await at(t, SOFT, T);
	await t.step(SOFT, T + PACE_MS);
	expect(system.bus.session('mid').ended).not.toBeNull();
	expect(system.bus.session('done').ended).not.toBeNull();
	expect(system.bus.pending('acme/api@mid')[0].body.text).toContain('You are brought back once resources recover.');
	expect(system.bus.pending('acme/api@done')[0].body.text).not.toContain('brought back');
	expect(system.bus.throttle().held.map((h) => [h.kind, h.sender, h.body.to])).toEqual([['bring_up', BUS, 'acme/api@mid']]);
	await t.step(OK, T + 2 * PACE_MS);
	expect(release).not.toHaveBeenCalled();
	await t.step(OK, T + 2 * PACE_MS + LEAVE_MS);
	expect(release).toHaveBeenCalledWith(expect.objectContaining({ kind: 'bring_up', body: { to: 'acme/api@mid' } }));
	expect(system.bus.throttle().held).toEqual([]);
});

test('a dip that sets the level closes nothing once a sample is fine again, though the level stays up for a minute', async () => {
	const { system, t } = withAgents([
		{ id: 'a', track: 'a', pane: 'w:1', state: 'idle', idle_since: '2026-01-01T00:00:00+00:00' },
		{ id: 'b', track: 'b', pane: 'w:2', state: 'idle', idle_since: '2026-01-02T00:00:00+00:00' },
		{ id: 'w', track: 'w', pane: 'w:3', state: 'working' }
	]);
	const T = 1_000_000;
	await at(t, SOFT, T);
	expect(system.bus.session('a').ended).not.toBeNull();
	for (let when = T + 5000; when < T + LEAVE_MS; when += 5000) await t.step(OK, when);
	expect(system.bus.throttle().level).toBe('soft');
	expect(t.holding()).toBe('memory is short');
	expect(system.bus.session('b').ended).toBeNull();
	await at(t, HARD, T + 2 * LEAVE_MS);
	await t.step(SOFT, T + 2 * LEAVE_MS + PACE_MS);
	expect(system.bus.throttle().level).toBe('hard');
	expect(system.bus.session('b').ended).not.toBeNull();
	expect(system.bus.throttle().pausing).toBeNull();
});

test('past hard, the biggest working agent is asked to pause, the user\'s last; it is closed as paused once it says so', async () => {
	const { system, herdr, t } = withAgents(
		[
			{ id: 'small', track: 'small', pane: 'w:1', state: 'working' },
			{ id: 'big', track: 'big', pane: 'w:2', state: 'working' },
			{ id: 'seans', track: 'seans', parent: USER, pane: 'w:3', state: 'working' }
		],
		{ small: 100, big: 900, seans: 5000 }
	);
	await at(t, HARD, 1_000_000);
	expect(system.bus.throttle().pausing).toMatchObject({ slot: 'acme/api@big', session: 'big' });
	expect(system.bus.pending('acme/api@big')[0].body.text).toBe(PAUSE_TEXT);
	expect(herdr.woken).toEqual([['w:2', 'BUS: resources are critical. Read your Messages now with the bus send tool, type read.']]);
	expect((await refusal(() => system.messaging.send('acme/api@small', 'paused', {}))).message).toBe('the throttle has not asked you to pause');
	expect(await system.messaging.send('acme/api@big', 'paused', { note: 'committed' })).toMatchObject({ paused: 'acme/api@big' });
	expect(system.bus.session('big')).toMatchObject({ state: 'paused' });
	expect(system.bus.throttle().pausing).toBeNull();
	// The next waits a full pace from the close, not from the ask: memory takes time to free.
	await t.step(HARD, 1_000_000 + PACE_MS);
	expect(system.bus.throttle().pausing).toBeNull();
	await t.step(HARD, 1_000_000 + 2 * PACE_MS - 1);
	expect(system.bus.throttle().pausing).toBeNull();
	await t.step(HARD, 1_000_000 + 2 * PACE_MS);
	expect(system.bus.throttle().pausing?.slot).toBe('acme/api@small');
});

test('leaders, slots with followers not yet landed, are closed and paused after every other agent, the user\'s still last', async () => {
	const { t } = withAgents(
		[
			{ id: 'lead', track: 'road', repo: 'acme/api', pane: 'w:1', state: 'idle', idle_since: '2026-01-01T00:00:00+00:00' },
			{ id: 'follower', track: 'road', repo: 'acme/web', lead: 'acme/api@road', pane: 'w:2', state: 'idle', idle_since: '2026-01-02T00:00:00+00:00' },
			{ id: 'seans', track: 'mine', parent: USER, pane: 'w:3', state: 'idle', idle_since: '2026-01-01T00:00:00+00:00' },
			{ id: 'done', track: 'done', repo: 'acme/api', pane: 'w:4', state: 'idle', idle_since: '2026-01-03T00:00:00+00:00' },
			{ id: 'landed', track: 'done', repo: 'acme/web', lead: 'acme/api@done', stage: 'landed', state: 'stopped', ended: '2026-01-03T00:00:00+00:00' }
		]
	);
	expect(t.idle().map((s) => s.id)).toEqual(['follower', 'done', 'lead', 'seans']);
	const working = withAgents(
		[
			{ id: 'lead', track: 'road', repo: 'acme/api', pane: 'w:1', state: 'working' },
			{ id: 'follower', track: 'road', repo: 'acme/web', lead: 'acme/api@road', pane: 'w:2', state: 'working' },
			{ id: 'seans', track: 'mine', parent: USER, pane: 'w:3', state: 'working' }
		],
		{ lead: 5000, follower: 100, seans: 9000 }
	);
	expect((await working.t.biggestWorking())!.id).toBe('follower');
	await at(working.t, HARD, 1_000_000);
	expect(working.system.bus.throttle().pausing).toMatchObject({ slot: 'acme/web@road' });
});

test('an asked agent that does not answer is interrupted and paused once the deadline passes', async () => {
	const { system, t } = withAgents([{ id: 'big', track: 'big', pane: 'w:2', state: 'working' }]);
	const T = Date.now();
	await at(t, HARD, T);
	await t.step(HARD, T + ASK_MS - 10_000);
	expect(system.bus.session('big').ended).toBeNull();
	await t.step(HARD, T + ASK_MS + 1000);
	expect(system.bus.session('big').state).toBe('paused');
	expect(system.bus.throttle().last).toBe('paused acme/api@big, interrupted after it did not answer in 3 minutes');
});

test('below hard, paused agents come back one a minute, oldest first, told to carry on; held work runs once all is clear', async () => {
	const { system, t } = withAgents([
		{ id: 'p2', track: 'p2', state: 'paused', ended: '2026-01-02T00:00:00+00:00' },
		{ id: 'p1', track: 'p1', state: 'paused', ended: '2026-01-01T00:00:00+00:00' }
	]);
	// Bringing a slot up makes its Session live again, as resuming it does.
	const up = vi.spyOn(system.slots, 'bringUp').mockImplementation(async (slot) => {
		system.bus.updateSession(slot === 'acme/api@p1' ? 'p1' : 'p2', { ended: null, state: 'starting' });
	});
	const release = vi.fn(async () => {});
	t.release = release;
	t.hold('start', USER, { type: 'free', track: 'later', task: 'T' });
	const T = 1_000_000;
	await t.step(OK, T);
	expect(up.mock.calls).toEqual([['acme/api@p1']]);
	expect(system.bus.pending('acme/api@p1')[0].body.text).toBe('The throttle paused you at 2026-01-01T00:00:00+00:00; memory has recovered, so carry on where you left off.');
	await t.step(OK, T + PACE_MS);
	expect(up).toHaveBeenCalledTimes(1);
	await t.step(OK, T + RESUME_MS);
	expect(up.mock.calls[1]).toEqual(['acme/api@p2']);
	expect(release).not.toHaveBeenCalled();
	await t.step(OK, T + RESUME_MS + PACE_MS);
	expect(release).toHaveBeenCalledTimes(1);
	expect(system.bus.throttle().held).toEqual([]);
});

test('a held start tells its sender how it went once it runs', async () => {
	const { system } = withAgents([]);
	vi.spyOn(system.launcher, 'start').mockRejectedValueOnce(new Error('no such type')).mockResolvedValueOnce({ id: 'n', repo: 'acme/api', track: 'later' } as never);
	await system.messaging.release({ id: 1, kind: 'start', sender: 'acme/api@planning', body: { type: 'free', track: 'later', task: 'T' }, at: '' });
	await system.messaging.release({ id: 2, kind: 'start', sender: USER, body: { type: 'free', track: 'later', task: 'T' }, at: '' });
	expect(system.bus.pending('acme/api@planning')[0].body.text).toBe('Your held start of free on later failed: no such type');
	expect(system.bus.pending(USER)[0].body.text).toBe('Your held start of free on later is running now, at acme/api@later.');
});

test('off, the throttle holds and closes nothing, but still runs held work and brings paused agents back', async () => {
	const { system, t } = withAgents([{ id: 'i', track: 'i', pane: 'w:1', state: 'idle' }]);
	system.config.change({ throttle: false });
	const release = vi.fn(async () => {});
	t.release = release;
	t.hold('start', USER, { type: 'free', track: 'later', task: 'T' });
	await at(t, HARD, 1_000_000);
	expect(t.holding()).toBeNull();
	expect(system.bus.session('i').ended).toBeNull();
	expect(release).toHaveBeenCalledTimes(1);
	expect(t.view().notices.map((n) => n.kind)).toEqual(['off']);
});

test('a low disk holds new work and tells the user once, and again only after it clears and comes back', async () => {
	const { system, t } = withAgents([]);
	const low = reading({ free: 20 });
	await t.step(low, 1);
	await t.step(low, 2);
	expect(t.holding()).toBe('the disk is nearly full');
	await t.step(OK, 3);
	await t.step(low, 4);
	const told = system.bus.pending(USER).filter((m) => m.from === BUS).map((m) => m.body.text);
	expect(told).toEqual([expect.stringContaining('Disk is nearly full (20.0 GB free)'), expect.stringContaining('Disk is nearly full')]);
});

test('the banner says what is in force and what the throttle is doing', async () => {
	const { system, t } = withAgents([{ id: 'w', track: 'w', pane: 'w:1', state: 'working' }]);
	t.hold('start', USER, { type: 'free', track: 'later', task: 'T', repo: 'acme/api' });
	await at(t, reading({ pressure: 'critical', available: 0.3, free: 20, load: 20 }), Date.now());
	const notices = t.view().notices;
	expect(notices.map((n) => [n.kind, n.tone])).toEqual([['hard', 'danger'], ['disk', 'warning'], ['load', 'warning']]);
	expect(notices[0].text).toMatch(/^Memory is nearly out \(pressure critical, 0\.3 GB available\)\. New work is held \(1 waiting\); idle agents are closed and working agents paused, biggest first\. Waiting on acme\/api@w to stop at a safe point \(\d:\d\d left\)\. Last: asked acme\/api@w to pause \(pressure critical, 0\.3 GB available \(4%, soft at 15%\), swap 0\.0 GB \(0%, soft at 50%\)\)\.$/);
	expect(t.view().held).toEqual([expect.objectContaining({ kind: 'start', what: 'start of free on later in acme/api', sender: USER })]);
	expect(t.view().marks).toEqual({ memory: [85, 95], swap: [50, 75], disk: [90] });
	system.bus.updateSession('w', { ended: '2026-01-01T00:00:00+00:00', state: 'paused' });
	system.bus.changeThrottle((x) => ((x.pausing = null), (x.level = 'ok'), (x.held = []), (x.last = null)));
	t.latest = OK;
	expect(t.view().notices).toEqual([{ kind: 'recovering', tone: 'info', title: 'Recovering', text: 'Memory has recovered. Bringing paused agents back one a minute: 1 left.' }]);
});

test('with memory short and nothing left to close, the user is told other apps are using it', async () => {
	const { system, t } = withAgents([]);
	await at(t, HARD, 1_000_000);
	expect(t.view().notices.map((n) => n.kind)).toEqual(['hard', 'stuck']);
	expect(system.bus.pending(USER).map((m) => m.body.text)).toEqual(['Memory is still short, but the throttle has no agent left to close; other apps are using it.']);
});

test('the level survives a restart, since it is on the bus', async () => {
	const { system, t } = withAgents([]);
	await at(t, SOFT, 1_000_000);
	const { Throttle } = await import('../src/lib/server/system/throttle');
	const again = new Throttle(system.bus, system.herdr, system.config, system.launcher, system.slots);
	await again.step(OK, 2_000_000);
	expect(system.bus.throttle().level).toBe('soft');
});

test("each agent's memory is its own processes and everything they started", async () => {
	const out = [
		'  1     0  1000 /sbin/launchd',
		' 10     1  2000 node claude --session-id aaa --name x',
		' 11    10   500 npm test',
		' 12    11   300 node vitest',
		' 20     1  4000 node claude --resume bbb',
		' 30     1  9000 Google Chrome'
	].join('\n');
	expect(parsePs(out)[1]).toEqual({ pid: 10, ppid: 1, rss: 2000, args: 'node claude --session-id aaa --name x' });
	expect(await agentMemory(['aaa', 'bbb', 'ccc'], async () => out)).toEqual(new Map([['aaa', 2800 * 1024], ['bbb', 4000 * 1024], ['ccc', 0]]));
});

test('the tracker records when an agent came to rest, and clears it once it works', async () => {
	const { system } = makeSystem();
	add(system, 'a', { repo: 'acme/api', track: 't', state: 'working' });
	system.tracker.sync([pane('w:1', { claudeSession: 'a', state: 'idle' })]);
	const rested = system.bus.session('a').idle_since;
	expect(rested).not.toBeNull();
	system.tracker.sync([pane('w:1', { claudeSession: 'a', state: 'done' })]);
	expect(system.bus.session('a').idle_since).toBe(rested);
	system.tracker.sync([pane('w:1', { claudeSession: 'a', state: 'working' })]);
	expect(system.bus.session('a').idle_since).toBeNull();
});

test('one bad sample never brings a paused agent back or starts held work, even before the level rises', async () => {
	const { system, t } = withAgents([{ id: 'p1', track: 'p1', state: 'paused', ended: '2026-01-01T00:00:00+00:00' }]);
	const up = vi.spyOn(system.slots, 'bringUp').mockResolvedValue();
	const release = vi.fn(async () => {});
	t.release = release;
	t.hold('start', USER, { type: 'free', track: 'later', task: 'T' });
	await t.step(HARD, 1_000_000);
	expect(system.bus.throttle().level).toBe('ok');
	expect(up).not.toHaveBeenCalled();
	system.bus.updateSession('p1', { state: 'stopped' });
	await t.step(SOFT, 1_000_000 + PACE_MS);
	expect(release).not.toHaveBeenCalled();
});

test("the console is never closed or paused, at any level, and never counts as an agent left to close", async () => {
	const { system, herdr, t } = withAgents([{ id: 'other', track: 'other', pane: 'w:1', state: 'idle', idle_since: '2026-01-02T00:00:00+00:00' }]);
	system.bus.addSession({ id: 'con', type: 'console', track: 'console', pane: 'w:9', state: 'idle', idle_since: '2026-01-01T00:00:00+00:00' });
	herdr.panesNow.push(pane('w:9', { claudeSession: 'con', state: 'idle' }));
	const T = 1_000_000;
	await at(t, SOFT, T);
	expect(system.bus.session('other').ended).not.toBeNull();
	for (const [i, r] of [SOFT, HARD, HARD, HARD].entries()) await t.step(r, T + (i + 1) * PACE_MS);
	system.bus.updateSession('con', { state: 'working' });
	await t.step(HARD, T + 6 * PACE_MS);
	expect(system.bus.session('con')).toMatchObject({ ended: null });
	expect(system.bus.throttle().pausing).toBeNull();
	expect(herdr.ended).not.toContain('w:9');
	expect(system.bus.pending('user').map((m) => m.body.text).join()).toContain('other apps are using it');
});

test('throttle shows the level, notices, and held work; start_now runs one at once, for user alone', async () => {
	const { system, t } = withAgents([]);
	await at(t, SOFT, 1_000_000);
	const held = await system.messaging.send(USER, 'start', { type: 'free', track: 'later', task: 'T', repo: 'acme/api' });
	const seen = await system.messaging.send('acme/api@planning', 'throttle', {});
	expect(seen).toMatchObject({ level: 'soft', on: true, held: [{ id: held.held, kind: 'start', sender: USER }] });
	expect((seen.notices as { kind: string }[]).map((n) => n.kind)).toContain('soft');
	const refused = await refusal(() => system.messaging.send('acme/api@planning', 'start_now', { held: held.held }));
	expect(refused.message).toContain('only user');
	expect(await system.messaging.send(USER, 'start_now', { held: held.held })).toEqual({ released: held.held });
	expect(system.bus.liveAt('acme/api@later')).not.toBeNull();
	expect(system.bus.throttle().held).toEqual([]);
	expect((await refusal(() => system.messaging.send(USER, 'start_now', { held: held.held }))).message).toContain('nothing held as');
});
