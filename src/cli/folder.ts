/** A Coordinator Folder as the command sees it: its root, its Home, its ports from config.toml, and the record a running
 * server leaves in its state. */

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { Home } from '../lib/server/home';
import { paths } from '../lib/server/paths';
import { LIVE_HTTPS } from '../lib/server/tailnet';
import { USER_TOKEN } from '../lib/server/web/auth';
import { BUS_PORT, WEB_PORT } from '../lib/server/web/server';

/** The ports a folder serves on, from config.toml's [server] table, defaulting to the clone's own. */
export interface Ports {
	web: number;
	bus: number;
	tailnet: number;
}

/** What a running server records in its state while it serves, so the folder's other commands find it. */
export interface Running {
	pid: number;
	version: string;
	root: string;
	web: string;
	local: string;
	bus: string;
	started: string;
}

export class Folder {
	readonly home: Home;

	/** home names another Home to act on (a Sandbox's), and busPort another port to reach it on. */
	constructor(readonly root: string, home?: string | null, private readonly busPort?: number | null) {
		this.home = new Home(home ? resolve(home) : join(root, '.coord'));
	}

	/** The folder a command acts on: the one named, else the one this code serves. */
	static of(options: { root?: string | null; home?: string | null; busPort?: number | null } = {}): Folder {
		return new Folder(resolve(options.root || process.env.COORDINATOR_ROOT || paths.folder()), options.home, options.busPort);
	}

	/** Whether this code serves this folder as its live bus. */
	get live(): boolean {
		return resolve(this.home.path) === resolve(paths.liveHome());
	}

	private config(): Record<string, unknown> {
		return existsSync(this.home.config) ? (parseToml(readFileSync(this.home.config, 'utf8')) as Record<string, unknown>) : {};
	}

	ports(): Ports {
		const server = (this.config().server as Record<string, unknown>) ?? {};
		const n = (v: unknown, d: number) => (typeof v === 'number' ? v : d);
		return { web: n(server.web_port, WEB_PORT), bus: this.busPort ?? n(server.bus_port, BUS_PORT), tailnet: n(server.tailnet_port, LIVE_HTTPS) };
	}

	get runningFile(): string {
		return join(this.home.state, 'server.json');
	}

	/** The server serving this folder now, or null when none is: no record, or its process gone. */
	running(): Running | null {
		if (!existsSync(this.runningFile)) return null;
		const r = JSON.parse(readFileSync(this.runningFile, 'utf8')) as Running;
		try {
			process.kill(r.pid, 0);
			return r;
		} catch {
			rmSync(this.runningFile, { force: true });
			return null;
		}
	}

	/** The user's token for the bus API, or null before a server has made one. */
	seanToken(): string | null {
		const file = join(this.home.state, 'web', USER_TOKEN);
		return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as string) : null;
	}

	/** A Message sent as user through the folder's running server, as the Web Page sends it. */
	async send(type: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
		return this.api('/api/user', { type, body });
	}

	async state(): Promise<Record<string, any>> {
		return this.api('/api/state');
	}

	private async api(path: string, body?: unknown): Promise<Record<string, any>> {
		const token = this.seanToken();
		const r = await fetch(`http://127.0.0.1:${this.ports().bus}${path}`, {
			method: body === undefined ? 'GET' : 'POST',
			headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(60_000)
		});
		const data = (await r.json()) as Record<string, any>;
		if (!r.ok) throw new Refusal(String(data.error ?? r.statusText));
		return data;
	}
}

/** A command refused, with the reason to print. */
export class Refusal extends Error {}
