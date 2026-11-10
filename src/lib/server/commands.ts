/** A repo's Landing Scripts: a .mjs file in the repo the user named in its settings, read from the repo's main checkout so
 * only landed code runs, run by the server's own Node in a folder of the repo, with its slot and a way to reach the bus, and
 * killed with everything it started once it runs too long. */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CLIENT } from './paths';

/** How long a Landing Script may run before it is killed and counted as failed. */
export const COMMAND_TIMEOUT_MS = 30 * 60_000;
/** How much of a script's output a refusal or message carries: its last lines. */
export const OUTPUT_LINES = 40;
const KEEP_CHARS = 64 * 1024;

export interface CommandRun {
	ok: boolean;
	code: number | null;
	timedOut: boolean;
	/** The last OUTPUT_LINES lines of its stdout and stderr together. */
	output: string;
}

/** Run the script at `script` (its path from the repo's root) as it is in `checkout`, with `cwd` as its folder. */
export async function runScript(script: string, checkout: string, cwd: string, env: Record<string, string>, timeoutMs = COMMAND_TIMEOUT_MS): Promise<CommandRun> {
	const file = join(checkout, script);
	if (!existsSync(file)) return { ok: false, code: null, timedOut: false, output: `${file} does not exist: land the script on the default branch first` };
	return new Promise((done) => {
		let out = '';
		let timedOut = false;
		const keep = (b: Buffer) => void (out = (out + b.toString()).slice(-KEEP_CHARS));
		const child = spawn(process.execPath, ['--import', pathToFileURL(join(CLIENT, 'register.mjs')).href, file], { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
		const kill = () => {
			try {
				process.kill(-child.pid!, 'SIGKILL');
			} catch {
				// It already ended.
			}
		};
		const timer = setTimeout(() => {
			timedOut = true;
			kill();
		}, timeoutMs);
		child.stdout.on('data', keep);
		child.stderr.on('data', keep);
		let ended = false;
		const finish = (code: number | null, error?: Error) => {
			if (ended) return;
			ended = true;
			clearTimeout(timer);
			if (error) out += `\n${error.message}`;
			const output = out.trimEnd().split('\n').slice(-OUTPUT_LINES).join('\n');
			done({ ok: code === 0 && !timedOut && !error, code, timedOut, output });
		};
		child.on('error', (e) => finish(null, e));
		child.on('close', (code) => finish(code));
	});
}

/** A failed run in a sentence and its output, for the agent or the user. */
export function failure(what: string, script: string, run: CommandRun, timeoutMs = COMMAND_TIMEOUT_MS): string {
	const how = run.timedOut ? `ran past ${timeoutMs / 60_000} minutes and was killed` : `failed (exit ${run.code ?? 'none'})`;
	return `${what} \`${script}\` ${how}` + (run.output ? `; the end of its output:\n${run.output}` : ', with no output.');
}
