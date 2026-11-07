import { expect, test } from 'vitest';
import * as settings from '../src/lib/server/settings';
import { makeSystem } from './helpers';

test('settings have defaults, are checked, and are saved', () => {
	const { system } = makeSystem();
	expect(system.config.current().wake_budget).toBe(12);
	for (const [changes, why] of [
		[{ wake_budget: 'soon' }, /Wake budget: A whole number\./],
		[{ wake_budget: 0 }, /Wake budget: At least 1\./],
		[{ development_root: '/no/such' }, /Development folder: no repos folder in \/no\/such/],
		[{ colour: 'red' }, /colour: not a setting/]
	] as const)
		expect(() => system.config.change(changes)).toThrow(why);
	system.config.change({ wake_budget: 30 });
	expect(system.config.current().wake_budget).toBe(30);
	expect(system.bus.storedSettings().wake_budget).toBe(30);
});

test('a stored value that no longer fits falls back to its default', () => {
	const loaded = settings.load({ default_folder: '/old', development_root: '/gone/now', wake_budget: 45 });
	expect(loaded.wake_budget).toBe(45);
	expect(loaded.development_root).toBe(settings.FIELDS.development_root.default);
});

test('describe gives the page each setting typed', () => {
	const rows = Object.fromEntries(settings.describe(settings.load({})).map((r) => [r.name, r]));
	expect(rows.wake_budget.type).toBe('integer');
	expect(rows.console.type).toBe('boolean');
	expect(rows.development_root.label).toBe('Development folder');
});

test('a stored Remote Control setting, now gone, is dropped on load', () => {
	expect('remote_control_for_sean' in settings.load({ remote_control_for_sean: true })).toBe(false);
});

test('Agent plugins resolve each folder from ~ or $COORDINATOR_ROOT, for agents on slots only', async () => {
	const { homedir } = await import('node:os');
	const { join } = await import('node:path');
	const { Bus } = await import('../src/lib/server/bus');
	const { Config } = await import('../src/lib/server/system/config');
	const config = new Config(new Bus(null, { root: '/coord' }));
	expect(config.agentPlugins()).toEqual([]);
	config.change({ agent_plugins: ' ~/skills , $COORDINATOR_ROOT/mine,,/abs ' });
	expect(config.agentPlugins()).toEqual([join(homedir(), 'skills'), '/coord/mine', '/abs']);
});
