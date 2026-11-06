/** The Movable conventions in CLAUDE.md, held by tests: state stores no absolute path, a folder carried to another home finds
 * its paths, and the code that ships names no person, org, home, or machine. */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { FORBIDDEN } from '../src/pack/package';
import { Bus } from '../src/lib/server/bus';
import { USER } from '../src/lib/server/model';
import { ROOT } from '../src/lib/server/paths';
import { System } from '../src/lib/server/system';
import { devRoot, FakeHerdr, tmpPath } from './helpers';

const home = process.env.HOME;
afterEach(() => {
	process.env.HOME = home;
});

/** Every string in the value that is an absolute path, with where it is. */
function absolutes(value: unknown, at = ''): string[] {
	if (typeof value === 'string') return value.startsWith('/') ? [`${at}: ${value}`] : [];
	if (Array.isArray(value)) return value.flatMap((v, i) => absolutes(v, `${at}[${i}]`));
	if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => absolutes(v, at ? `${at}.${k}` : k));
	return [];
}

test('state stores no absolute path, but where it was last served from', async () => {
	const tmp = tmpPath();
	const root = join(tmp, 'coord');
	const state = join(root, '.coord', 'state');
	const bus = new Bus(join(state, 'bus.json'), { config: join(root, '.coord', 'config.toml'), root });
	const system = new System(bus, state, 'http://x', { herdr: new FakeHerdr(), launches: false, machine: 'mac' });
	system.config.change({ development_root: devRoot(tmp) });
	await system.repos.summaries();
	bus.addSession({ id: 'a', repo: 'acme/api', track: 't', cwd: system.launcher.worktree('acme/api', 't'), state: 'idle' });
	bus.addSession({ id: 'c', type: 'console', track: 'console', cwd: join(state, 'console') });
	await system.messaging.send(USER, 'issue_open', { repo: 'acme/api', slug: 'fix', title: 'Fix it' });
	const stored = JSON.parse(readFileSync(join(state, 'bus.json'), 'utf8'));
	expect(absolutes(stored)).toEqual([`served.root: ${root}`]);
});

test('a folder carried to another home, its development folder under that home, finds every stored path there', () => {
	const tmp = tmpPath();
	process.env.HOME = join(tmp, 'one');
	const root = join(tmp, 'one', 'coord');
	const files = { config: join(root, '.coord', 'config.toml'), root };
	const bus = new Bus(join(root, '.coord', 'state', 'bus.json'), files);
	bus.setSettings({ development_root: '~/Dev' });
	bus.addSession({ id: 'a', cwd: join(tmp, 'one', 'Dev', 'worktrees', 't', 'acme', 'api') });
	bus.putRepo({ repo: 'acme/api', path: join(tmp, 'one', 'Dev', 'repos', 'acme', 'api'), default_branch: 'main', added_by: USER });
	process.env.HOME = join(tmp, 'two');
	const there = new Bus(join(root, '.coord', 'state', 'bus.json'), files);
	expect(there.session('a').cwd).toBe(join(tmp, 'two', 'Dev', 'worktrees', 't', 'acme', 'api'));
	expect(there.repo('acme/api')!.path).toBe(join(tmp, 'two', 'Dev', 'repos', 'acme', 'api'));
});

test('the code that ships names no person, org, home, or machine', () => {
	const shipped = ['src/lib', 'src/cli', 'src/port', 'src/routes', 'agents', 'skills'];
	const found: string[] = [];
	for (const dir of shipped)
		for (const entry of readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })) {
			if (!entry.isFile() || /service-dark|\.test\./.test(join(entry.parentPath, entry.name))) continue;
			const file = join(entry.parentPath, entry.name);
			const text = readFileSync(file, 'utf8');
			for (const word of FORBIDDEN) if (word.test(text)) found.push(`${relative(ROOT, file)}: ${text.match(word)![0]}`);
		}
	expect(found).toEqual([]);
});

/** What only some OSes have: a check of the platform, a program only one OS ships, or a fixed path to one. Packages that do
 * the job on every OS stand in for them; anything none covers goes in one compatibility layer, which does not exist yet. */
const OS_SPECIFIC = [
	/\bprocess\.platform\b/,
	/\bplatform\(\)/,
	/\b(execFile|execFileSync|spawn|spawnSync|exec|execSync)\)?\(\s*['"`](sysctl|vm_stat|id|open|xdg-open|osascript|launchctl|getent|powershell|cmd|security|sw_vers)['"`]/,
	/['"`]\/(usr\/)?bin\/(?!env node)/
];

test('no code outside a compatibility layer checks the OS or runs what only one OS has', () => {
	const found: string[] = [];
	for (const entry of readdirSync(join(ROOT, 'src'), { recursive: true, withFileTypes: true })) {
		if (!entry.isFile() || !/\.(ts|svelte)$/.test(entry.name) || /service-dark/.test(entry.parentPath)) continue;
		const file = join(entry.parentPath, entry.name);
		const text = readFileSync(file, 'utf8');
		for (const rule of OS_SPECIFIC) if (rule.test(text)) found.push(`${relative(ROOT, file)}: ${text.match(rule)![0]}`);
	}
	expect(found).toEqual([]);
});
