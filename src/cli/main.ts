/** The coordinator command: every command a person runs, written once here; npm scripts and mise tasks only launch it. */

import { parseArgs } from 'node:util';
import { LiveRefused } from '../lib/server/web/server';
import { Unconverted } from '../lib/server/upgrades';
import { version } from '../lib/server/paths';
import { check, report } from './check';
import * as control from './control';
import { Folder, Refusal } from './folder';
import { init } from './init';
import { runSandbox, serve } from './serve';

const USAGE = `usage: coordinator <command> [options]

  init <folder> [--from TARBALL] [--development DIR]   make a coordinator folder, and check this machine
       [--no-check]                                   without the check
  check                                               what this machine needs, and how to get it
  start | stop | restart | status                     the folder's server, in a Herdr tab of its own
  open                                                open the page, with a pairing code
  pair | revoke                                       pair a browser, or sign every one out
  logs [-f]                                           the server's log
  agent <org/repo> <track> [--type T] [--task TEXT]   start an agent on a track
  git apply [DIR]                                     give a clone the GitHub login the bus keeps for its org
  serve                                               run the server in this terminal
  sandbox                                             a Sandbox of this checkout (development only)
  version

  --root DIR names the folder (default: the one this coordinator is installed in).`;

const [command, ...rest] = process.argv.slice(2);
const { values, positionals } = parseArgs({
	args: rest,
	allowPositionals: true,
	options: {
		root: { type: 'string' },
		home: { type: 'string' },
		from: { type: 'string' },
		development: { type: 'string' },
		'no-check': { type: 'boolean', default: false },
		dev: { type: 'string' },
		follow: { type: 'boolean', short: 'f', default: false },
		type: { type: 'string' },
		task: { type: 'string' },
		'web-port': { type: 'string' },
		'bus-port': { type: 'string' },
		'herdr-socket': { type: 'string' }
	}
});
const port = (value: string | undefined) => (value === undefined ? undefined : Number(value));
const folder = () => Folder.of({ root: values.root, home: values.home, busPort: port(values['bus-port']) });
const print = (text: string) => console.log(text);

async function main(): Promise<number> {
	switch (command) {
		case 'init': {
			if (positionals.length !== 1) throw new Refusal('name the folder to make: coordinator init <folder>');
			const made = await init(positionals[0], { from: values.from, development: values.development });
			const { text, ok } = values['no-check'] ? { text: '', ok: true } : report(await check(made));
			if (text) print(text + '\n');
			print(`Made ${made.root}. Next:\n  cd ${made.root}\n  npm start`);
			return ok ? 0 : 1;
		}
		case 'check': {
			const { text, ok } = report(await check(folder()));
			print(text);
			return ok ? 0 : 1;
		}
		case 'start': {
			const { ok, text } = report(await check(folder()));
			if (!ok) {
				print(text);
				return 1;
			}
			const running = await control.start(folder());
			print(`serving ${running.web}; pair a browser with: npm run pair`);
			return 0;
		}
		case 'stop':
			print((await control.stop(folder())) ? 'stopped' : 'not running');
			return 0;
		case 'restart':
			await control.stop(folder());
			print(`serving ${(await control.start(folder())).web}`);
			return 0;
		case 'status':
			print(await control.status(folder()));
			return 0;
		case 'open':
			print(await control.open(folder()));
			return 0;
		case 'pair':
			print(control.pair(folder()));
			return 0;
		case 'revoke':
			control.revoke(folder());
			print('every paired browser is signed out');
			return 0;
		case 'logs':
			control.logs(folder(), values.follow);
			return values.follow ? -1 : 0;
		case 'agent': {
			if (positionals.length !== 2) throw new Refusal('name the repo and track: coordinator agent <org/repo> <track>');
			print(JSON.stringify(await control.agent(folder(), positionals[0], positionals[1], { type: values.type, task: values.task })));
			return 0;
		}
		case 'git': {
			if (positionals[0] !== 'apply' || positionals.length > 2) throw new Refusal('usage: coordinator git apply [DIR]');
			print(await control.gitApply(folder(), positionals[1] ?? process.cwd()));
			return 0;
		}
		case 'serve':
			await serve(folder(), { home: values.home, herdrSocket: values['herdr-socket'] });
			return -1;
		case 'sandbox':
			await runSandbox({
				home: values.home,
				development: values.dev,
				webPort: port(values['web-port']),
				busPort: port(values['bus-port']),
				herdrSocket: values['herdr-socket'] ?? null
			});
			return -1;
		case 'version':
			print(version());
			return 0;
		default:
			console.error(USAGE);
			return 2;
	}
}

try {
	const code = await main();
	// A server keeps running until a signal; every other command is done, once what it printed is out (a pipe on macOS
	// is written asynchronously, so exiting at once would cut it short).
	if (code >= 0) process.stdout.write('', () => process.exit(code));
} catch (e) {
	if (e instanceof Refusal || e instanceof LiveRefused || e instanceof Unconverted) {
		console.error(`refused: ${e.message}`);
		process.stderr.write('', () => process.exit(2));
	}
	throw e;
}
