/** A Home keeps config, state, and logs apart and private, and brings in a state folder from before Homes without harming it. */

import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { expect, test } from 'vitest';
import { Home } from '../src/lib/server/home';
import { FORMAT } from '../src/lib/server/upgrades';
import { Server } from '../src/lib/server/web/server';
import { devRoot, plenty, tmpPath } from './helpers';

const mode = (path: string) => statSync(path).mode & 0o777;

test('a Home lays out config, state, logs, and agents, each private', () => {
	const home = new Home(join(tmpPath(), 'folder', '.coord'));
	home.prepare();
	expect(home.root).toBe(join(home.path, '..'));
	for (const dir of [home.path, home.state, home.logs, home.agents]) expect(mode(dir)).toBe(0o700);
	expect([home.config, home.bus]).toEqual([join(home.path, 'config.toml'), join(home.path, 'state', 'bus.json')]);
});

test('anything in a Home readable by others is made private, and named', () => {
	const home = new Home(join(tmpPath(), '.coord'));
	home.prepare();
	writeFileSync(home.config, 'format = 1\n');
	chmodSync(home.config, 0o644);
	mkdirSync(join(home.state, 'web'));
	chmodSync(join(home.state, 'web'), 0o755);
	expect(home.prepare().sort()).toEqual([home.config, join(home.state, 'web')].sort());
	expect([mode(home.config), mode(join(home.state, 'web'))]).toEqual([0o600, 0o700]);
	expect(home.prepare()).toEqual([]);
});

test('a state folder from before Homes is copied in and left whole', () => {
	const tmp = tmpPath();
	const legacy = join(tmp, 'tmp', 'v1');
	mkdirSync(join(legacy, 'web'), { recursive: true });
	writeFileSync(join(legacy, 'bus.json'), '{"sessions":{}}');
	writeFileSync(join(legacy, 'web', 'secret'), 's');
	writeFileSync(join(legacy, 'server.log'), 'one\n');
	writeFileSync(join(legacy, 'server.log.1'), 'zero\n');
	const home = new Home(join(tmp, '.coord'));
	home.prepare(legacy);
	expect(readFileSync(home.bus, 'utf8')).toBe('{"sessions":{}}');
	expect(readFileSync(join(home.state, 'web', 'secret'), 'utf8')).toBe('s');
	expect(readdirSync(home.logs).sort()).toEqual(['server.log', 'server.log.1']);
	expect(readdirSync(legacy).sort()).toEqual(['bus.json', 'server.log', 'server.log.1', 'web']);
});

test('an older state folder is never copied over a Home that already has a bus', () => {
	const tmp = tmpPath();
	const legacy = join(tmp, 'v1');
	mkdirSync(legacy);
	writeFileSync(join(legacy, 'bus.json'), '{"old":true}');
	const home = new Home(join(tmp, '.coord'));
	home.prepare();
	writeFileSync(home.bus, '{"new":true}');
	home.prepare(legacy);
	expect(readFileSync(home.bus, 'utf8')).toBe('{"new":true}');
});

test("a Sandbox's old state, in its own folder, is moved into place", () => {
	const path = join(tmpPath(), 'sandbox');
	mkdirSync(join(path, 'agents', 'x'), { recursive: true });
	writeFileSync(join(path, 'bus.json'), '{}');
	writeFileSync(join(path, 'server.log'), 'l\n');
	const home = new Home(path);
	home.prepare();
	expect(existsSync(join(path, 'bus.json'))).toBe(false);
	expect(existsSync(home.bus)).toBe(true);
	expect(existsSync(join(home.state, 'agents', 'x'))).toBe(true);
	expect(readdirSync(home.logs)).toEqual(['server.log']);
});

test('a server on a live bus from before Homes upgrades a copy, keeps the original and a backup, and serves it', async () => {
	const tmp = tmpPath();
	const dev = devRoot(tmp);
	const legacy = join(tmp, 'clone', 'tmp', 'v1');
	mkdirSync(legacy, { recursive: true });
	const old = {
		sessions: { a: { id: 'a', track: 't', repo: 'acme/api', cwd: join(dev, 'worktrees', 't', 'acme', 'api'), state: 'idle' } },
		settings: { development_root: dev, idle_warning_minutes: 30 }
	};
	writeFileSync(join(legacy, 'bus.json'), JSON.stringify(old));
	const server = new Server({ home: join(tmp, 'clone', '.coord'), legacy, webPort: 0, busPort: 0, track: false, launches: false, sample: plenty, page: 'none' });
	await server.start();
	await server.stop();
	expect(JSON.parse(readFileSync(join(legacy, 'bus.json'), 'utf8'))).toEqual(old);
	const stored = JSON.parse(readFileSync(server.home.bus, 'utf8'));
	expect([stored.format, stored.settings, stored.sessions.a.cwd]).toEqual([FORMAT, undefined, '$DEVELOPMENT/worktrees/t/acme/api']);
	expect(parseToml(readFileSync(server.home.config, 'utf8')).settings).toEqual(old.settings);
	expect(JSON.parse(readFileSync(`${server.home.bus}.format-0.bak`, 'utf8'))).toEqual(old);
	expect(server.system.bus.session('a').cwd).toBe(join(dev, 'worktrees', 't', 'acme', 'api'));
	expect(mode(server.home.bus)).toBe(0o600);
});

test("a Home's pairing folder is private from the start, and a Sandbox's coordinator folder is its checkout", async () => {
	const { Auth } = await import('../src/lib/server/web/auth');
	const home = new Home(join(tmpPath(), '.coord'));
	home.prepare();
	new Auth(join(home.state, 'web')).newCode();
	expect(mode(join(home.state, 'web'))).toBe(0o700);
	expect(new Home('/x/tmp/sandbox', '/x').root).toBe('/x');
	const { ROOT } = await import('../src/lib/server/paths');
	const sandbox = await import('../src/lib/server/sandbox');
	const tmp = tmpPath();
	expect(sandbox.config({ home: join(tmp, 'sb'), development: devRoot(tmp) }).root).toBe(ROOT);
});
