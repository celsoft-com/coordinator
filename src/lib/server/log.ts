/** The server's log: refusals, failed starts, and unexpected errors, one line each (with the stack for an error), in
 * the Home's logs/server.log, kept to a few rotated files, and on the console it runs in. */

import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 2_000_000;
const KEEP = 3;
// On globalThis, since the page's routes may load their own copy of this module (Vite's dev server does).
const KEY = Symbol.for('coordinator.log');
const holder = globalThis as unknown as Record<symbol, string | null>;

export function toFile(folder: string): string {
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	holder[KEY] = join(folder, 'server.log');
	return holder[KEY];
}

function stamp(): string {
	const d = new Date();
	const pad = (n: number, w = 2) => String(n).padStart(w, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())},${pad(d.getMilliseconds(), 3)}`;
}

function rotate(path: string): void {
	if (!existsSync(path) || statSync(path).size < MAX_BYTES) return;
	for (let n = KEEP - 1; n >= 1; n--) if (existsSync(`${path}.${n}`)) renameSync(`${path}.${n}`, `${path}.${n + 1}`);
	renameSync(path, `${path}.1`);
}

function write(level: string, name: string, text: string): void {
	const line = `${stamp()} ${level} coordinator.${name}: ${text}`;
	console.error(line);
	const file = holder[KEY];
	if (file) {
		rotate(file);
		appendFileSync(file, line + '\n', { mode: 0o600 });
	}
}

function format(text: string, args: unknown[]): string {
	let i = 0;
	return text.replace(/%s/g, () => String(args[i++]));
}

export interface Logger {
	info(text: string, ...args: unknown[]): void;
	warning(text: string, ...args: unknown[]): void;
	exception(error: unknown, text: string, ...args: unknown[]): void;
}

export function get(name: string): Logger {
	return {
		info: (text, ...args) => write('INFO', name, format(text, args)),
		warning: (text, ...args) => write('WARNING', name, format(text, args)),
		exception: (error, text, ...args) =>
			write('ERROR', name, `${format(text, args)}\n${error instanceof Error ? error.stack : String(error)}`)
	};
}
