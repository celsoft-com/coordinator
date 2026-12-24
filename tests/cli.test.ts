/** The coordinator command: init makes a pinned, private folder; check names what is missing; the commands run the real
 * process against a folder; and every launcher, npm script or mise task, only calls the command. */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { expect, test } from 'vitest';
import { check, report } from '../src/cli/check';
import { open } from '../src/cli/control';
import { Folder } from '../src/cli/folder';
import { init, PACKAGE, SCRIPTS } from '../src/cli/init';
import { ROOT, version } from '../src/lib/server/paths';
import { FORMAT } from '../src/lib/server/upgrades';
import { throttleOff, tmpPath } from './helpers';

const exec = promisify(execFile);
const noInstall = () => {};
const CLI = join(ROOT, 'src', 'cli', 'main.ts');
const TSX = join(ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs');

async function made(tmp = tmpPath(), ports: [number, number] = [0, 0]): Promise<Folder> {
	return init(join(tmp, 'my coord'), { development: join(tmp, 'Dev'), install: noInstall, ports: async () => ports });
}

test('init makes a folder pinned to exactly this version, with its scripts and a private .coord', async () => {
	const tmp = tmpPath();
	const folder = await made(tmp, [9101, 9102]);
	const pkg = JSON.parse(readFileSync(join(folder.root, 'package.json'), 'utf8'));
	expect(pkg.name).toBe('coordinator-my-coord');
	expect(pkg.dependencies).toEqual({ [PACKAGE]: version() });
	expect(pkg.scripts).toEqual(SCRIPTS);
	expect(parseToml(readFileSync(folder.home.config, 'utf8'))).toEqual({
		format: FORMAT,
		server: { web_port: 9101, bus_port: 9102, tailnet_port: 9101 },
		settings: { development_root: join(tmp, 'Dev') }
	});
	expect(folder.ports()).toEqual({ web: 9101, bus: 9102, tailnet: 9101 });
	expect(statSync(folder.home.path).mode & 0o777).toBe(0o700);
	expect(statSync(folder.home.config).mode & 0o777).toBe(0o600);
	expect(existsSync(join(tmp, 'Dev', 'repos'))).toBe(true);
});

test('init from a tarball installs that file, for trying a release before publishing it', async () => {
	const tmp = tmpPath();
	writeFileSync(join(tmp, 'c.tgz'), '');
	const folder = await init(join(tmp, 'f'), { from: join(tmp, 'c.tgz'), development: join(tmp, 'Dev'), install: noInstall, ports: async () => [1, 2] });
	expect(JSON.parse(readFileSync(join(folder.root, 'package.json'), 'utf8')).dependencies[PACKAGE]).toBe(`file:${join(tmp, 'c.tgz')}`);
	await expect(init(join(tmp, 'g'), { from: join(tmp, 'none.tgz'), install: noInstall })).rejects.toThrow(/no tarball/);
});

test('init never takes over a folder that is already a coordinator, or has anything in it', async () => {
	const tmp = tmpPath();
	const folder = await made(tmp);
	await expect(init(folder.root, { install: noInstall })).rejects.toThrow(/already a coordinator folder/);
	mkdirSync(join(tmp, 'busy'));
	writeFileSync(join(tmp, 'busy', 'x'), '');
	await expect(init(join(tmp, 'busy'), { install: noInstall })).rejects.toThrow(/not empty/);
});

test('check names each missing or old tool with how to get it, and passes when only optional ones are missing', async () => {
	const runner = (cmd: string) => ({ claude: '2.1.200 (Claude Code)', git: 'git version 2.56.0', gh: null, tailscale: null })[cmd] ?? null;
	const findings = await check(null, { runner, herdr: async () => [] });
	const byName = Object.fromEntries(findings.map((f) => [f.name, f]));
	expect(byName['Claude Code']).toMatchObject({ ok: false, required: true, detail: '2.1.200, older than 2.1.316' });
	expect(byName.gh).toMatchObject({ ok: false, required: false, detail: 'not found' });
	expect(report(findings).ok).toBe(false);
	const fine = await check(null, { runner: (cmd) => (cmd === 'claude' ? '2.1.318' : cmd === 'git' ? '2.56.0' : null), herdr: async () => [] });
	expect(report(fine).ok).toBe(true);
	const bare = await check(null, { runner, herdr: async () => Promise.reject(new Error('no socket')) });
	expect(bare.filter((f) => !f.ok && f.required).map((f) => f.name)).toEqual(['Claude Code', 'Herdr']);
});

test('every npm script and mise task of the coordinator only launches its command', () => {
	for (const [name, script] of Object.entries(SCRIPTS)) expect(script).toBe(`coordinator ${name}`);
	const tasks = join(ROOT, 'mise-tasks');
	for (const task of readdirSync(tasks).filter((t) => !['test', 'test-linux', 'install', 'pack', 'release', 'icons', 'herdr-core-check'].includes(t) && !t.startsWith('app-'))) {
		const last = readFileSync(join(tasks, task), 'utf8').trim().split('\n').at(-1)!;
		expect(last, task).toMatch(/^exec (node --import \S+|pnpm exec tsx watch .*) "?(\$MISE_PROJECT_ROOT\/)?src\/cli\/main\.ts"? [a-z]+ "\$(@|\{args\[@\]\})"$/);
	}
});

async function cli(folder: Folder, ...args: string[]) {
	return exec(process.execPath, ['--import', TSX, CLI, ...args, '--root', folder.root], { timeout: 60_000 }).catch((e) => e);
}

test('the command serves a folder, reports it, pairs, and stops it, as its own process', async () => {
	const tmp = tmpPath();
	const free = await import('node:net').then(
		(net) =>
			new Promise<number[]>((ok) => {
				const a = net.createServer().listen(0, '127.0.0.1', () => {
					const b = net.createServer().listen(0, '127.0.0.1', () => {
						const ports = [(a.address() as { port: number }).port, (b.address() as { port: number }).port];
						a.close();
						b.close(() => ok(ports));
					});
				});
			})
	);
	const folder = await made(tmp, [free[0], free[1]]);
	throttleOff(folder.home.config);
	expect((await cli(folder, 'status')).stdout).toContain('server: stopped');
	const server = execFile(process.execPath, ['--import', TSX, CLI, 'serve', '--root', folder.root, '--herdr-socket', join(tmp, 'no-herdr.sock')]);
	try {
		for (let i = 0; i < 120 && !folder.running(); i++) await new Promise((r) => setTimeout(r, 250));
		expect(folder.running()).toMatchObject({ pid: server.pid, root: folder.root, version: version() });
		const status = (await cli(folder, 'status')).stdout;
		expect(status).toContain(`serving http://127.0.0.1:${free[0]}/`);
		expect(status).toContain('agents: 0 running');
		expect((await cli(folder, 'pair')).stdout.trim()).toMatch(/^[A-Z0-9]{8}$/);
		expect((await cli(folder, 'agent', 'acme/none', 't')).stderr).toMatch(/refused: .*acme\/none/);
		const clone = join(tmp, 'clone');
		mkdirSync(clone);
		await exec('git', ['-C', clone, 'init', '-q']);
		await exec('git', ['-C', clone, 'remote', 'add', 'origin', 'git@github.com:zz-no-login-org/site.git']);
		expect((await cli(folder, 'git', 'apply', clone)).stderr).toMatch(/zz-no-login-org has no GitHub login on the bus/);
		expect((await cli(folder, 'git', 'apply', tmp)).stderr).toMatch(/is not a git clone with an origin/);
		expect((await cli(folder, 'stop')).stdout.trim()).toBe('stopped');
		expect(folder.running()).toBeNull();
		expect(statSync(join(folder.home.state, 'web', 'user-token')).mode & 0o777).toBe(0o600);
	} finally {
		server.kill();
	}
}, 90_000);

test('start runs serve for the folder in a Herdr tab of its own and waits for it to serve; a second start is refused', async () => {
	const { FakeHerdr } = await import('./helpers');
	const { start } = await import('../src/cli/control');
	const folder = await made();
	const herdr = new FakeHerdr();
	herdr.launchInFolder = async (where: string, label: string, argv: string[]) => {
		herdr.inFolder.push([where, label, argv]);
		writeFileSync(folder.runningFile, JSON.stringify({ pid: process.pid, version: version(), root: folder.root, web: 'http://w/', local: 'http://w/', bus: 'http://b/', started: 'now' }));
		return 'w1:p1';
	};
	expect((await start(folder, herdr)).web).toBe('http://w/');
	expect(herdr.inFolder).toEqual([[folder.root, 'coordinator my coord', [...process.argv.slice(0, 1).map(() => process.execPath), ...process.execArgv, process.argv[1], 'serve', '--root', folder.root]]]);
	await expect(start(folder, herdr)).rejects.toThrow(/already serving http:\/\/w\//);
});

test("an installed folder's console is named for its folder; the clone's keeps its plain name", async () => {
	const { consoleName } = await import('../src/lib/server/web/server');
	expect(consoleName('/x/my-coord')).toBe('console');
	expect(consoleName('/x/my-coord', true)).toBe('console-my-coord');
});

test('serve refuses a port something else holds, naming it and where to choose another', async () => {
	const net = await import('node:net');
	const holder = net.createServer();
	const taken = await new Promise<number>((ok) => holder.listen(0, '127.0.0.1', () => ok((holder.address() as { port: number }).port)));
	try {
		const folder = await made(tmpPath(), [taken, 0]);
		const out = await exec(process.execPath, ['--import', TSX, CLI, 'serve', '--root', folder.root, '--herdr-socket', '/nonexistent.sock'], { timeout: 60_000 }).catch((e) => e);
		expect(out.stderr).toContain(`refused: port ${taken} is taken by something else; choose another as web_port in [server] of ${folder.home.config}`);
		expect(folder.running()).toBeNull();
	} finally {
		holder.close();
	}
}, 60_000);

test('open opens the page here, but over SSH, or when no browser opens, only says the link, each with a pairing code', async () => {
	const folder = await made();
	writeFileSync(folder.runningFile, JSON.stringify({ pid: process.pid, web: 'http://127.0.0.1:9101/' }));
	const opened: string[] = [];
	const opener = async (url: string) => void opened.push(url);
	expect(await open(folder, opener, false)).toMatch(/^opened http:\/\/127\.0\.0\.1:9101\/; if it asks, pair with [A-Z0-9]{8}$/);
	expect(await open(folder, opener, true)).toMatch(/^open in a browser: http:\/\/127\.0\.0\.1:9101\/; if it asks, pair with [A-Z0-9]{8}$/);
	expect(opened).toEqual(['http://127.0.0.1:9101/']);
	expect(await open(folder, async () => Promise.reject(new Error('no xdg-open')), false)).toMatch(/^open in a browser: /);
});
