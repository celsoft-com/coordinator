import { expect, test } from 'vitest';
import * as settings from '../src/lib/server/settings';
import { makeSystem } from './helpers';

test('settings have defaults, are checked, and are saved', () => {
	const { system } = makeSystem();
	expect(system.config.current().wake_retry_seconds).toBe(60);
	for (const [changes, why] of [
		[{ wake_retry_seconds: 'soon' }, /Wake-Up retry: A whole number\./],
		[{ wake_retry_seconds: 2 }, /Wake-Up retry: At least 5\./],
		[{ development_root: '/no/such' }, /Development folder: no repos folder in \/no\/such/],
		[{ colour: 'red' }, /colour: not a setting/]
	] as const)
		expect(() => system.config.change(changes)).toThrow(why);
	system.config.change({ wake_retry_seconds: 30 });
	expect(system.config.current().wake_retry_seconds).toBe(30);
	expect(system.bus.storedSettings().wake_retry_seconds).toBe(30);
});

test('a stored value that no longer fits falls back to its default', () => {
	const loaded = settings.load({ default_folder: '/old', development_root: '/gone/now', wake_retry_seconds: 45 });
	expect(loaded.wake_retry_seconds).toBe(45);
	expect(loaded.development_root).toBe(settings.FIELDS.development_root.default);
});

test('describe gives the page each setting typed', () => {
	const rows = Object.fromEntries(settings.describe(settings.load({})).map((r) => [r.name, r]));
	expect(rows.wake_retry_seconds.type).toBe('integer');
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
	config.change({ agent_plugins: ' ~/skills , $COORDINATOR_ROOT/harness,,/abs ' });
	expect(config.agentPlugins()).toEqual([join(homedir(), 'skills'), '/coord/harness', '/abs']);
});
