/** A repo's landing commands: one line of shell the user set in its settings, run with sh -c in a folder of the repo, with the
 * server's environment plus what is landing, killed with everything it started once it runs too long. */

import { spawn } from 'node:child_process';

/** How long a landing command may run before it is killed and counted as failed. */
export const COMMAND_TIMEOUT_MS = 30 * 60_000;
/** How much of a command's output a refusal or message carries: its last lines. */
export const OUTPUT_LINES = 40;
const KEEP_CHARS = 64 * 1024;

export interface CommandRun {
	ok: boolean;
	code: number | null;
	timedOut: boolean;
	/** The last OUTPUT_LINES lines of its stdout and stderr together. */
	output: string;
}

export async function runCommand(command: string, cwd: string, env: Record<string, string>, timeoutMs = COMMAND_TIMEOUT_MS): Promise<CommandRun> {
	return new Promise((done) => {
		let out = '';
		let timedOut = false;
		const keep = (b: Buffer) => void (out = (out + b.toString()).slice(-KEEP_CHARS));
		const child = spawn('/bin/sh', ['-c', command], { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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
export function failure(what: string, command: string, run: CommandRun): string {
	const how = run.timedOut ? `ran past ${COMMAND_TIMEOUT_MS / 60_000} minutes and was killed` : `failed (exit ${run.code ?? 'none'})`;
	return `${what} \`${command}\` ${how}` + (run.output ? `; the end of its output:\n${run.output}` : ', with no output.');
}
