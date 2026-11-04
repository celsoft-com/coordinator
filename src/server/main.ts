/** The process: `serve` runs the live server (or one on a Home named), `sandbox` this checkout's Sandbox. Each prints
 * one JSON line saying where it serves, and runs until SIGINT or SIGTERM. */

import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { paths } from '../lib/server/paths';
import * as sandbox from '../lib/server/sandbox';
import { LIVE_HTTPS, Tailnet } from '../lib/server/tailnet';
import { BUS_PORT, LiveRefused, Server, WEB_PORT, type ServerConfig } from '../lib/server/web/server';

const USAGE = 'usage: main.ts serve [--live] [--home DIR] [--web-port N] [--bus-port N] [--herdr-socket PATH]\n' +
	'       main.ts sandbox [--home DIR] [--dev DIR] [--web-port N] [--bus-port N] [--herdr-socket PATH]';

const [command, ...rest] = process.argv.slice(2);
const { values } = parseArgs({
	args: rest,
	options: {
		live: { type: 'boolean', default: false },
		home: { type: 'string' },
		dev: { type: 'string' },
		'web-port': { type: 'string' },
		'bus-port': { type: 'string' },
		'herdr-socket': { type: 'string' }
	}
});
const port = (value: string | undefined) => (value === undefined ? undefined : Number(value));

function configFor(): ServerConfig {
	if (command === 'serve')
		return {
			home: values.home ? resolve(values.home) : paths.liveHome(),
			legacy: values.live ? paths.liveLegacy() : null,
			webPort: port(values['web-port']) ?? WEB_PORT,
			busPort: port(values['bus-port']) ?? BUS_PORT,
			herdrSocket: values['herdr-socket'] ?? null,
			live: values.live
		};
	if (command === 'sandbox')
		return sandbox.config({
			home: values.home,
			development: values.dev,
			webPort: port(values['web-port']),
			busPort: port(values['bus-port']),
			herdrSocket: values['herdr-socket'] ?? null
		});
	console.error(USAGE);
	process.exit(2);
}

let server: Server;
let config: ServerConfig;
try {
	config = configFor();
	server = new Server(config);
	await server.start();
} catch (e) {
	if (e instanceof LiveRefused) {
		console.error(`refused: ${e.message}`);
		process.exit(2);
	}
	throw e;
}

const sandboxed = command === 'sandbox';
const [busPort, webPort] = server.ports;
// The live page keeps its tailnet port across restarts; a Sandbox's is its own web port, given up when it stops.
const https = config.live ? LIVE_HTTPS : sandboxed ? webPort : null;
const tailnet = new Tailnet();
const onTailnet = https ? tailnet.serve(https, webPort) : null;
const local = `http://127.0.0.1:${webPort}/`;
const out: Record<string, unknown> = { serving: true, home: server.home.path, web: onTailnet ?? local, local, bus: `http://127.0.0.1:${busPort}/` };
if (sandboxed) {
	out.development = config.developmentRoot;
	out.pair = server.auth.newCode();
	out.start_agent = `mise run claude <org/repo> <track> --bus-port ${busPort}`;
	out.instructions = sandbox.instructions(out.web as string, out.pair as string, webPort, busPort);
}
console.log(JSON.stringify(out, null, sandboxed ? 1 : undefined));

let stopping = false;
async function stop(): Promise<void> {
	if (stopping) return;
	stopping = true;
	if (onTailnet && sandboxed) tailnet.unserve(https!, webPort);
	await server.stop();
	console.log(JSON.stringify({ serving: false }));
	process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
