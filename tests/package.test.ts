/** The package as a user gets it: built, checked as safe to share, packed, installed into a coordinator folder from its
 * tarball, and served from there, page, Port, and all, with nothing from this checkout. */

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { beforeAll, expect, test } from 'vitest';
import { allowed, check, FORBIDDEN, pack, packagesOf, privateNames, REPOSITORY, SHIPPED, stage } from '../src/pack/package';
import { Folder } from '../src/cli/folder';
import { ROOT } from '../src/lib/server/paths';
import { tarballOf } from '../src/pack/release';
import { throttleOff, tmpPath } from './helpers';

const exec = promisify(execFile);
let tmp: string;
let staged: string;
let tarball: string;
let files: string[];

beforeAll(async () => {
	tmp = tmpPath();
	staged = await stage(join(tmp, 'stage'));
	({ tarball, files } = pack(staged, join(tmp, 'out')));
}, 180_000);

test('the package holds only the shipped files, no source map, test, or TypeScript source of the server', () => {
	expect([...new Set(files.map((f) => f.split('/')[0]))].sort()).toEqual([...SHIPPED].sort());
	expect(files.filter((f) => f.endsWith('.map') || /(^|\/)tests?\//.test(f) || f.startsWith('src/'))).toEqual([]);
	expect(JSON.parse(readFileSync(join(staged, 'package.json'), 'utf8'))).toMatchObject({ name: '@celsoft/coordinator', bin: { coordinator: 'dist/cli.js' }, license: 'MIT', publishConfig: { access: 'public' }, repository: { url: REPOSITORY } });
	expect(JSON.parse(readFileSync(join(staged, 'package.json'), 'utf8')).private).toBeUndefined();
	expect(tarball).toBe(tarballOf(join(tmp, 'out'), JSON.parse(readFileSync(join(staged, 'package.json'), 'utf8')).version));
	expect(JSON.parse(readFileSync(join(staged, 'package.json'), 'utf8')).dependencies).toBeUndefined();
});

test('the package is safe to share: no forbidden name, no secret, and every bundled package noticed', () => {
	expect(check(staged, [])).toEqual([]);
	const notices = readFileSync(join(staged, 'THIRD_PARTY_NOTICES.md'), 'utf8');
	for (const name of ['zod', 'svelte', '@modelcontextprotocol/sdk', 'smol-toml', '@lucide/svelte']) expect(notices).toContain(`## ${name} `);
});

test('the checks catch a stray file, a forbidden or private name, a source map, and a secret', () => {
	const bad = join(tmp, 'bad');
	mkdirSync(join(bad, 'dist'), { recursive: true });
	writeFileSync(join(bad, 'notes.txt'), 'x');
	writeFileSync(join(bad, 'dist', 'a.js'), 'const org = "SeanOdell";');
	writeFileSync(join(bad, 'dist', 'c.js'), 'const org = "Widgetco";');
	writeFileSync(join(bad, 'dist', 'a.js.map'), '{}');
	writeFileSync(join(bad, 'dist', 'b.js'), `const key = "ghp_${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'}";`);
	const found = check(bad, privateNames('gadgetly\nwidgetco\n'));
	const problems = found.map((p) => `${p.check} ${p.file}`);
	expect(problems).toEqual(expect.arrayContaining(['files notes.txt', 'names dist/a.js', 'names dist/c.js', 'files dist/a.js.map', expect.stringMatching(/^secrets dist\/b\.js$/)]));
	expect(problems.filter((p) => p.startsWith('names'))).toHaveLength(2);
	expect(JSON.stringify(found)).not.toMatch(/widgetco|gadgetly/i);
	expect(FORBIDDEN.some((w) => w.test('@celsoft/coordinator'))).toBe(false);
	expect(FORBIDDEN.some((w) => w.test('celsoft-com/platform'))).toBe(true);
	expect(FORBIDDEN.some((w) => w.test(REPOSITORY))).toBe(false);
	expect(FORBIDDEN.some((w) => w.test('seanodell/coordinator'))).toBe(true);
});

test('the check fails without its list of private names, and no error shows one', () => {
	const none = process.env.PRIVATE_NAMES;
	try {
		delete process.env.PRIVATE_NAMES;
		expect(() => check(staged)).toThrow(/PRIVATE_NAMES is not set/);
		process.env.PRIVATE_NAMES = '\n \n';
		expect(() => check(staged)).toThrow(/PRIVATE_NAMES is not set/);
		process.env.PRIVATE_NAMES = 'gadgetly\nwidgetco(';
		expect(() => check(staged)).toThrow(/^PRIVATE_NAMES line 2 is not a regular expression$/);
		process.env.PRIVATE_NAMES = 'gadgetly\n';
		expect(check(staged)).toEqual([]);
	} finally {
		if (none === undefined) delete process.env.PRIVATE_NAMES;
		else process.env.PRIVATE_NAMES = none;
	}
});

test('a release gives the check its private names from the repo secret', () => {
	const workflow = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
	expect(workflow).toMatch(/run: mise run release\n(\s+#.*\n)*\s+env:\n\s+PRIVATE_NAMES: \$\{\{ secrets\.PRIVATE_NAMES \}\}/);
});

test('package folders are found from the files the bundles carry', () => {
	expect(packagesOf(['/r/node_modules/.pnpm/zod@4/node_modules/zod/v4/a.js', '/r/node_modules/@scope/pkg/x.js', '/r/src/a.ts'])).toEqual([
		'/r/node_modules/.pnpm/zod@4/node_modules/zod',
		'/r/node_modules/@scope/pkg'
	]);
});

test('a folder made from the tarball serves the page and runs the bundled Port, with nothing from this checkout', async () => {
	mkdirSync(join(tmp, 'my coordinator'));
	const folder = realpathSync(join(tmp, 'my coordinator'));
	rmSync(folder, { recursive: true });
	const env = { ...process.env, npm_config_cache: join(tmp, 'npm-cache'), npm_config_offline: 'true' };
	await exec(process.execPath, [join(staged, 'dist', 'cli.js'), 'init', folder, '--from', tarball, '--development', join(tmp, 'Dev'), '--no-check'], { env, timeout: 120_000 });
	throttleOff(join(folder, '.coord', 'config.toml'));
	const installed = join(folder, 'node_modules', '@celsoft', 'coordinator');
	expect(existsSync(join(installed, 'dist', 'cli.js'))).toBe(true);
	expect(existsSync(join(folder, 'node_modules', '.bin', 'coordinator'))).toBe(true);
	expect(readdirSync(join(folder, 'node_modules')).sort()).toEqual(['.bin', '.package-lock.json', '@celsoft']);
	const bin = join(folder, 'node_modules', '.bin', 'coordinator');
	// The folder's own commands, never the coordinator a test runs under, as an agent's COORDINATOR_ROOT would name.
	const own = { cwd: folder, env: { ...process.env, COORDINATOR_ROOT: '' } };
	const server = spawn(bin, ['serve', '--herdr-socket', join(tmp, 'no-herdr.sock')], own);
	const f = new Folder(folder);
	try {
		for (let i = 0; i < 160 && !f.running(); i++) await new Promise((r) => setTimeout(r, 250));
		const running = f.running();
		expect(running).toMatchObject({ root: folder, version: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version });
		const page = await fetch(running!.local);
		expect(page.status).toBe(200);
		expect(await page.text()).toContain('Coordinator');
		const status = await exec(bin, ['status'], own);
		expect(status.stdout).toContain(`folder: ${folder}`);
		expect(status.stdout).toContain('agents: 0 running');
		expect((await exec(bin, ['pair'], own)).stdout.trim()).toMatch(/^[A-Z0-9]{8}$/);
		const mcp = readdirSync(join(f.home.state, 'agents'))
			.map((id) => join(f.home.state, 'agents', id, 'mcp.json'))
			.filter(existsSync)
			.map((p) => JSON.parse(readFileSync(p, 'utf8')).mcpServers.bus);
		expect(mcp[0]?.args).toEqual([join(installed, 'dist', 'port.js')]);
		const port = spawn(process.execPath, mcp[0].args, { env: { ...process.env, ...mcp[0].env } });
		const answer = new Promise<string>((ok) => port.stdout.once('data', (d) => ok(String(d))));
		port.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) + '\n');
		expect(JSON.parse(await answer).result.serverInfo.name).toBe('bus');
		port.kill();
		expect((await exec(bin, ['stop'], own)).stdout.trim()).toBe('stopped');
	} finally {
		server.kill();
	}
}, 180_000);

test('a license may be bundled when it, or any choice it offers, is one we allow', () => {
	expect(allowed('MIT')).toBe(true);
	expect(allowed('(BSD-2-Clause OR MIT OR Apache-2.0)')).toBe(true);
	expect(allowed('GPL-3.0-only OR MIT')).toBe(true);
	expect(allowed('GPL-3.0-only')).toBe(false);
	expect(allowed('GPL-3.0-only AND MIT')).toBe(false);
	expect(allowed('UNKNOWN')).toBe(false);
});
