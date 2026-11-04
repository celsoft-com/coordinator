/** A Sandbox: a server of this checkout's own code on a bus of its own, safe to run beside the live one from any worktree.
 *
 * Its Home is this checkout's tmp/sandbox and its ports are any free ones. It starts on the live bus's development folder,
 * so its agents work in the real repos; a worktree with a Claude Session already running in it is never reused. It runs in
 * dev mode: page changes hot-reload in the browser, and the process restarts when the server's code changes. */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { Home } from './home';
import { paths, ROOT } from './paths';
import { developmentPath, expandHome, load } from './settings';
import { LiveRefused, type ServerConfig } from './web/server';

/** The live bus's development folder, from its settings and nothing else, never written: its Home's config.toml, else the
 * bus.json it kept before Homes; so a live bus in any shape, even one awaiting conversion, never keeps a Sandbox from starting. */
export function liveDevelopment(): string {
	const config = new Home(paths.liveHome()).config;
	const legacy = join(paths.liveLegacy(), 'bus.json');
	const stored = existsSync(config)
		? ((parseToml(readFileSync(config, 'utf8')).settings as Record<string, unknown>) ?? {})
		: existsSync(legacy)
			? (JSON.parse(readFileSync(legacy, 'utf8')).settings ?? {})
			: {};
	return developmentPath(load(stored));
}

export function instructions(web: string, pair: string, webPort: number, busPort: number): string {
	return (
		`Give the user this link every time you mention the Sandbox: ${web} (pairing code ${pair}). It reloads the page and ` +
		`restarts itself when its code changes. To stop it, send SIGTERM to the process listening on ${webPort}, so it gives up its ` +
		`tailnet port; if it exits, run mise run sandbox --web-port ${webPort} --bus-port ${busPort} and give the user the link again.`
	);
}

export function config(options: { home?: string; development?: string; webPort?: number; busPort?: number; herdrSocket?: string | null } = {}): ServerConfig {
	const home = resolve(options.home ?? paths.sandboxHome());
	const development = options.development ? resolve(expandHome(options.development)) : liveDevelopment();
	const repos = join(development, 'repos');
	if (!(existsSync(repos) && statSync(repos).isDirectory())) throw new LiveRefused(`no repos folder in ${development}`);
	return {
		home,
		root: ROOT,
		webPort: options.webPort ?? 0,
		busPort: options.busPort ?? 0,
		herdrSocket: options.herdrSocket ?? null,
		developmentRoot: development,
		title: 'Coordinator sandbox',
		page: 'dev',
		// Off until the user turns it on in its settings, and named apart from the live console.
		console: false,
		consoleName: 'console-sandbox'
	};
}
