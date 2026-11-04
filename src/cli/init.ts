/** init: make a Coordinator Folder, one pinned version of the coordinator with its own private .coord, ready to start. */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, join, resolve } from 'node:path';
import { stringify as toToml } from 'smol-toml';
import { expandHome } from '../lib/server/settings';
import { version } from '../lib/server/paths';
import { FORMAT } from '../lib/server/upgrades';
import { Folder, Refusal } from './folder';

/** The commands a folder runs with npm, each only naming the coordinator's own. */
export const SCRIPTS = Object.fromEntries(
	['start', 'stop', 'restart', 'status', 'open', 'pair', 'revoke', 'logs', 'check', 'agent', 'serve'].map((c) => [c, `coordinator ${c}`])
);

export const PACKAGE = '@seanodell/coordinator';

export interface InitOptions {
	/** A tarball to install in place of the published version, for trying a release before publishing it. */
	from?: string | null;
	development?: string | null;
	/** How the folder's packages are installed; npm unless a test stands in. */
	install?: (folder: string) => void;
	ports?: () => Promise<[number, number]>;
}

function freePort(): Promise<number> {
	return new Promise((ok, fail) => {
		const s = createServer();
		s.once('error', fail);
		s.listen(0, '127.0.0.1', () => {
			const port = (s.address() as { port: number }).port;
			s.close(() => ok(port));
		});
	});
}

const npmInstall = (folder: string) => execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: folder, stdio: 'inherit' });

export async function init(path: string, options: InitOptions = {}): Promise<Folder> {
	const root = resolve(path);
	if (existsSync(join(root, '.coord'))) throw new Refusal(`${root} is already a coordinator folder`);
	if (existsSync(root) && readdirSync(root).length) throw new Refusal(`${root} is not empty; name a new folder`);
	const from = options.from ? resolve(options.from) : null;
	if (from && !existsSync(from)) throw new Refusal(`no tarball at ${from}`);
	const development = options.development ?? '~/Development';
	mkdirSync(join(expandHome(development), 'repos'), { recursive: true });
	mkdirSync(root, { recursive: true });
	const name = basename(root).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'folder';
	const pkg = {
		name: `coordinator-${name}`,
		private: true,
		description: 'A coordinator folder: one pinned version of the coordinator and its private .coord.',
		scripts: SCRIPTS,
		dependencies: { [PACKAGE]: from ? `file:${from}` : version() }
	};
	writeFileSync(join(root, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
	(options.install ?? npmInstall)(root);
	const folder = new Folder(root);
	folder.home.prepare();
	const [web, bus] = options.ports ? await options.ports() : [await freePort(), await freePort()];
	const config = {
		format: FORMAT,
		server: { web_port: web, bus_port: bus, tailnet_port: web },
		settings: { development_root: development }
	};
	writeFileSync(folder.home.config, toToml(config) + '\n', { mode: 0o600 });
	return folder;
}
