import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Bus } from '../src/lib/server/bus';
import { pane } from '../src/lib/server/herdr/pane';
import { CONSOLE, isLive } from '../src/lib/server/model';
import { System } from '../src/lib/server/system';
import { INTRO } from '../src/lib/server/system/console';
import { devRoot, FakeHerdr, tmpPath } from './helpers';

/** A system that launches into a fake Herdr, as the live server does. */
function launching(herdr = new FakeHerdr(), name?: string): System {
	const tmp = tmpPath();
	const state = join(tmp, 'state');
	const system = new System(new Bus(join(state, 'bus.json')), state, 'http://127.0.0.1:1', { herdr, launches: true, console: name });
	system.config.change({ development_root: devRoot(tmp) });
	return system;
}

test('the console is started in a folder of its own, outside any slot, and kept there', async () => {
	const herdr = new FakeHerdr();
	const system = launching(herdr);
	await system.console.keep();
	const s = system.console.latest()!;
	expect([s.type, s.track, s.repo, s.parent, s.task, s.cwd]).toEqual([CONSOLE, 'console', null, null, INTRO, system.console.folder]);
	expect(herdr.inFolder).toHaveLength(1);
	const [folder, label, command] = herdr.inFolder[0];
	expect([folder, label]).toEqual([join(system.state, 'console'), 'console']);
	const argv = JSON.parse(readFileSync(join(system.state, 'agents', s.id, 'launch.json'), 'utf8'));
	expect(command).toEqual(['sh', join(system.state, 'agents', s.id, 'launch.sh')]);
	expect(argv).not.toContain('--remote-control');
	expect(argv.at(-1)).toBe(INTRO);
	await system.console.keep();
	expect(herdr.inFolder).toHaveLength(1);
});

test('an ended console is reconnected, else resumed, else started fresh', async () => {
	const herdr = new FakeHerdr();
	const system = launching(herdr);
	await system.console.keep();
	const first = system.console.latest()!;
	system.bus.updateSession(first.id, { ended: '2026-01-01T00:00:00+00:00', state: 'gone' });
	herdr.panesNow = [pane('w9:p5', { claudeSession: first.id, state: 'idle' })];
	await system.console.keep();
	expect(system.bus.session(first.id)).toMatchObject({ ended: null, pane: 'w9:p5' });
	expect(herdr.inFolder).toHaveLength(1);

	herdr.panesNow = [];
	system.bus.updateSession(first.id, { ended: '2026-01-01T00:00:00+00:00', state: 'gone' });
	await system.console.keep();
	expect(isLive(system.bus.session(first.id))).toBe(true);
	expect(herdr.inFolder[1][2][1]).toContain(first.id);
	const resumed = JSON.parse(readFileSync(join(system.state, 'agents', first.id, 'launch.json'), 'utf8'));
	expect(resumed[resumed.indexOf('--resume') + 1]).toBe(first.id);

	system.bus.updateSession(first.id, { ended: '2026-01-01T00:00:00+00:00', state: 'gone' });
	herdr.fails.add(first.id);
	await system.console.keep();
	const fresh = system.console.latest()!;
	expect(fresh.id).not.toBe(first.id);
	expect(isLive(fresh)).toBe(true);
	expect(system.bus.session(first.id).state).toBe('failed');
});

test('a console that will not come up is tried again only after a wait', async () => {
	const herdr = new FakeHerdr();
	const system = launching(herdr);
	herdr.waitFor = async () => false;
	await system.console.keep();
	await system.console.keep();
	expect(herdr.inFolder).toHaveLength(1);
});

test('turning the setting off ends the console, and no launches means no console', async () => {
	const herdr = new FakeHerdr();
	const system = launching(herdr);
	await system.console.keep();
	const s = system.console.latest()!;
	herdr.panesNow = [pane('w9:p11', { claudeSession: s.id })];
	system.config.change({ console: false });
	await system.console.keep();
	expect(herdr.ended).toEqual(['w9:p11']);
	expect(system.bus.session(s.id).state).toBe('stopped');
	system.config.change({ console: true });
	system.launcher.launches = false;
	await system.console.keep();
	expect(system.console.latest()!.id).toBe(s.id);
});

test("a Sandbox's console is named apart from the live one", async () => {
	const herdr = new FakeHerdr();
	const system = launching(herdr, 'console-sandbox');
	await system.console.keep();
	expect(system.console.latest()!.track).toBe('console-sandbox');
	expect(herdr.inFolder[0][1]).toBe('console-sandbox');
});
