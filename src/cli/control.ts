/** The everyday commands on a folder's server: start it in a Herdr tab of its own, stop, restart, and status; open its page;
 * pair and revoke browsers; read its log; and start an agent through it. */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, watchFile } from 'node:fs';
import { basename, join } from 'node:path';
import { Herdr, HerdrApi, Transport, type HerdrService } from '../lib/server/herdr';
import { version } from '../lib/server/paths';
import { Auth } from '../lib/server/web/auth';
import isInSsh from 'is-in-ssh';
import openUrl from 'open';
import { Folder, Refusal, type Running } from './folder';
import { repoFrom } from '../lib/schemas/repo';
import type { Login } from '../lib/server/model';
import { configFor } from '../lib/server/system/logins';

const WAIT_SECONDS = 60;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The argv that runs this same command again with args: the bundle, or the sources through the loader they run on. */
export function self(args: string[]): string[] {
	return [process.execPath, ...process.execArgv, process.argv[1], ...args];
}

async function waitFor<T>(seconds: number, probe: () => T | null): Promise<T | null> {
	for (let i = 0; i < seconds * 4; i++) {
		const found = probe();
		if (found) return found;
		await sleep(250);
	}
	return null;
}

/** Start the folder's server in a Herdr tab of its own, where its output stays in view, and wait for it to serve. */
export async function start(folder: Folder, herdr: HerdrService = new Herdr(new HerdrApi(new Transport()))): Promise<Running> {
	const already = folder.running();
	if (already) throw new Refusal(`already serving ${already.web} (pid ${already.pid}); restart it with restart`);
	await herdr.launchInFolder(folder.root, `coordinator ${basename(folder.root)}`, self(['serve', '--root', folder.root]));
	const running = await waitFor(WAIT_SECONDS, () => folder.running());
	if (!running) throw new Refusal(`the server did not come up in ${WAIT_SECONDS} seconds; see its Herdr tab, or run logs`);
	return running;
}

export async function stop(folder: Folder): Promise<boolean> {
	const running = folder.running();
	if (!running) return false;
	process.kill(running.pid, 'SIGTERM');
	if (!(await waitFor(30, () => (folder.running() ? null : true)))) throw new Refusal(`pid ${running.pid} did not stop in 30 seconds`);
	return true;
}

export async function status(folder: Folder): Promise<string> {
	const running = folder.running();
	const lines = [`folder: ${folder.root}`, `version: ${version()}`];
	if (!running) return [...lines, 'server: stopped; start it with start'].join('\n');
	lines.push(`server: serving ${running.web} (pid ${running.pid}, version ${running.version}, since ${running.started})`);
	if (running.root !== folder.root) lines.push(`moved: it was started at ${running.root}; restart it here`);
	if (running.version !== version()) lines.push(`upgraded: ${version()} is installed; restart to run it`);
	try {
		const state = await folder.state();
		const live = Object.values(state.sessions as Record<string, { ended: string | null; repo: string | null }>).filter((s) => s.repo && !s.ended).length;
		lines.push(`agents: ${live} running`);
	} catch (e) {
		lines.push(`agents: unknown (${(e as Error).message})`);
	}
	return lines.join('\n');
}

export function pair(folder: Folder): string {
	return new Auth(join(folder.home.state, 'web')).newCode();
}

export function revoke(folder: Folder): void {
	new Auth(join(folder.home.state, 'web')).revoke();
}

/** Open the page in the browser, with a pairing code for a browser not yet paired. Over SSH it only says the link, since a
 * browser would open on the remote machine's screen, where no one sees it. */
export async function open(folder: Folder, opener: (url: string) => Promise<unknown> = openUrl, remote = isInSsh): Promise<string> {
	const running = folder.running();
	if (!running) throw new Refusal('the server is not running; start it with start');
	const opened = remote ? 'open in a browser:' : await opener(running.web).then(() => 'opened', () => 'open in a browser:');
	return `${opened} ${running.web}; if it asks, pair with ${pair(folder)}`;
}

/** The server's log: its last lines, then, following, each new line as it is written. */
export function logs(folder: Folder, follow: boolean, write: (text: string) => void = (t) => process.stdout.write(t)): void {
	const file = join(folder.home.logs, 'server.log');
	if (!existsSync(file)) throw new Refusal(`no log yet at ${file}`);
	let shown = readFileSync(file, 'utf8');
	write(shown.split('\n').slice(-50).join('\n'));
	if (!follow) return;
	watchFile(file, { interval: 500 }, () => {
		const now = existsSync(file) ? readFileSync(file, 'utf8') : '';
		write(now.startsWith(shown) ? now.slice(shown.length) : now);
		shown = now;
	});
}

export async function agent(folder: Folder, repo: string, track: string, options: { type?: string; task?: string } = {}): Promise<Record<string, unknown>> {
	const task = options.task ?? 'You were started from the command line. Say with a message that you are ready, then wait for instructions.';
	try {
		return await folder.send('start', { type: options.type ?? 'free', track, repo, task });
	} catch (e) {
		if (e instanceof Refusal) throw e;
		throw new Refusal(`the server is not reachable on port ${folder.ports().bus}: ${(e as Error).message}; start it with start`);
	}
}

/** Write the GitHub login the bus keeps for a clone's org into that clone's own config, as the server does for the repos it
 * keeps, for a clone it does not: its identity, its key, and the login gh-org reads. */
export async function gitApply(folder: Folder, dir: string): Promise<string> {
	const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
	let origin: string;
	try {
		origin = git('remote', 'get-url', 'origin');
	} catch {
		throw new Refusal(`${dir} is not a git clone with an origin`);
	}
	const repo = repoFrom(origin);
	if (!repo) throw new Refusal(`${dir}'s origin, ${origin}, is not a GitHub repo`);
	const org = repo.split('/')[0];
	let state: Record<string, any>;
	try {
		state = await folder.state();
	} catch (e) {
		if (e instanceof Refusal) throw e;
		throw new Refusal(`the server is not reachable on port ${folder.ports().bus}: ${(e as Error).message}; start it with start`);
	}
	const login = Object.values((state.logins ?? {}) as Record<string, Login>).find((l) => l.orgs.some((o) => o.toLowerCase() === org.toLowerCase()));
	if (!login) throw new Refusal(`${org} has no GitHub login on the bus; set one in Settings, GitHub`);
	for (const [key, value] of Object.entries(configFor(login))) git('config', '--local', key, value);
	return `${repo} now commits as ${login.name} <${login.email}> and pushes with ${login.ssh_key}, as ${login.login}`;
}
