/** Serving the Web Page on the tailnet with `tailscale serve`, when Tailscale is installed and connected: an HTTPS port of this
 * Mac's tailnet name proxied to the page on 127.0.0.1. A port already proxied somewhere else is never taken over. */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { get } from './log';

const LOG = get('tailnet');
const APP = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
export const LIVE_HTTPS = 8443;

export interface Ran {
	code: number;
	stdout: string;
	stderr: string;
}
export type Runner = (argv: string[]) => Ran;

function which(name: string): string | null {
	try {
		return execFileSync('/usr/bin/which', [name], { encoding: 'utf8' }).trim() || null;
	} catch {
		return null;
	}
}

const realRun: Runner = (argv) => {
	try {
		return { code: 0, stdout: execFileSync(argv[0], argv.slice(1), { encoding: 'utf8', timeout: 15_000, stdio: 'pipe' }), stderr: '' };
	} catch (e) {
		const err = e as { status?: number; stdout?: string; stderr?: string; message: string };
		return { code: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? err.message };
	}
};

export class Tailnet {
	binary: string | null;

	constructor(
		private readonly run: Runner = realRun,
		binary?: string | null
	) {
		this.binary = binary === undefined ? (which('tailscale') ?? (existsSync(APP) ? APP : null)) : binary;
	}

	private call(...args: string[]): Ran | null {
		return this.binary ? this.run([this.binary, ...args]) : null;
	}

	private json(...args: string[]): Record<string, any> {
		const done = this.call(...args, '--json');
		try {
			return done && done.code === 0 && done.stdout.trim() ? JSON.parse(done.stdout) : {};
		} catch {
			return {};
		}
	}

	/** This Mac's tailnet name while Tailscale is connected. */
	name(): string | null {
		const status = this.json('status');
		if (status.BackendState !== 'Running') return null;
		return (status.Self?.DNSName ?? '').replace(/\.$/, '') || null;
	}

	private target(name: string, https: number): string | null {
		return this.json('serve', 'status').Web?.[`${name}:${https}`]?.Handlers?.['/']?.Proxy ?? null;
	}

	/** Proxy https on the tailnet name to the page on local; its URL, or null when Tailscale is absent or not connected, or
	 * the port already proxies somewhere else. */
	serve(https: number, local: number): string | null {
		const name = this.name();
		if (!name) return null;
		const want = `http://127.0.0.1:${local}`;
		const target = this.target(name, https);
		if (target && target !== want) {
			LOG.warning('tailnet port %s already proxies %s; serving on localhost only', https, target);
			return null;
		}
		if (!target) {
			const done = this.call('serve', '--bg', `--https=${https}`, want);
			if (!done || done.code) {
				LOG.warning('tailscale serve on %s failed: %s', https, done ? (done.stderr || done.stdout).trim() : 'not run');
				return null;
			}
		}
		return `https://${name}:${https}/`;
	}

	/** Stop proxying https, only while it still proxies the page on local. */
	unserve(https: number, local: number): void {
		const name = this.name();
		if (name && this.target(name, https) === `http://127.0.0.1:${local}`) this.call('serve', `--https=${https}`, 'off');
	}
}
