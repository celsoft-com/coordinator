/** serve and sandbox: run a server in this terminal until SIGINT or SIGTERM, printing one JSON line saying where it serves.
 * A served folder records it in its state, so start, stop, and status find it. */

import { rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { now, paths, version } from '../lib/server/paths';
import * as sandbox from '../lib/server/sandbox';
import { Tailnet } from '../lib/server/tailnet';
import { Server, type ServerConfig } from '../lib/server/web/server';
import { Refusal, type Folder, type Running } from './folder';

export interface SandboxOptions {
	home?: string;
	development?: string;
	webPort?: number;
	busPort?: number;
	herdrSocket?: string | null;
}

/** Serve a folder: its own live bus, or with home named, a server on that Home. */
export async function serve(folder: Folder, options: { home?: string; herdrSocket?: string | null } = {}): Promise<void> {
	const ports = folder.ports();
	const home = options.home ? resolve(options.home) : folder.home.path;
	const live = !options.home && folder.live;
	const config: ServerConfig = {
		home,
		legacy: live ? paths.liveLegacy() : null,
		webPort: ports.web,
		busPort: ports.bus,
		herdrSocket: options.herdrSocket ?? null,
		live
	};
	await run(config, live ? ports.tailnet : null, options.home ? null : folder);
}

export async function runSandbox(options: SandboxOptions): Promise<void> {
	await run(sandbox.config(options), 'own', null);
}

/** Start the server, say where it serves, and stop it cleanly on a signal; tailnet is the HTTPS port to keep on the tailnet
 * across restarts, 'own' for a Sandbox's own web port given up when it stops, or null for none. */
async function run(config: ServerConfig, tailnet: number | 'own' | null, folder: Folder | null): Promise<void> {
	const server = new Server(config);
	try {
		await server.start();
	} catch (e) {
		const err = e as NodeJS.ErrnoException & { port?: number };
		if (err.code !== 'EADDRINUSE') throw e;
		await server.stop();
		const which = err.port === config.busPort ? 'bus_port' : 'web_port';
		throw new Refusal(`port ${err.port} is taken by something else; choose another as ${which} in [server] of ${server.home.config}`);
	}
	const [busPort, webPort] = server.ports;
	const https = tailnet === 'own' ? webPort : tailnet;
	const net = new Tailnet();
	const onTailnet = https ? net.serve(https, webPort) : null;
	const local = `http://127.0.0.1:${webPort}/`;
	if (onTailnet) server.system.docs.base = onTailnet;
	const out: Record<string, unknown> = { serving: true, home: server.home.path, web: onTailnet ?? local, local, bus: `http://127.0.0.1:${busPort}/` };
	if (tailnet === 'own') {
		out.development = config.developmentRoot;
		out.pair = server.auth.newCode();
		out.start_agent = `mise run agent <org/repo> <track> --home ${server.home.path} --bus-port ${busPort}`;
		out.instructions = sandbox.instructions(out.web as string, out.pair as string, webPort, busPort);
	}
	const record = folder;
	if (record) {
		const running: Running = { pid: process.pid, version: version(), root: record.root, web: out.web as string, local, bus: out.bus as string, started: now() };
		writeFileSync(record.runningFile, JSON.stringify(running, null, 1), { mode: 0o600 });
	}
	console.log(JSON.stringify(out, null, tailnet === 'own' ? 1 : undefined));

	let stopping = false;
	const stop = async () => {
		if (stopping) return;
		stopping = true;
		if (onTailnet && tailnet === 'own') net.unserve(https!, webPort);
		if (record) rmSync(record.runningFile, { force: true });
		await server.stop();
		console.log(JSON.stringify({ serving: false }));
		process.exit(0);
	};
	process.on('SIGINT', () => void stop());
	process.on('SIGTERM', () => void stop());
}
