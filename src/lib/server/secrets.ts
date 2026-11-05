/** A checkout's `.env.secrets`: the one place that reads or writes it. Names and states go anywhere; a value leaves only
 * through `values`, which only the page's secrets route calls, and is never logged, stored, or sent as a Message. */

import { randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, constants, copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refused } from './model';
import type { SecretKeyView, SecretsView } from '../schemas/secrets';

export const SECRETS_FILE = '.env.secrets';
export const MANIFEST = 'secrets.tmpl';

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
/** A value written bare: one `source` reads it back unchanged. */
const BARE = /^[A-Za-z0-9_./:@%+=,-]*$/;

interface Line {
	name: string;
	raw: string;
}

function lines(file: string): string[] {
	return existsSync(file) ? readFileSync(file, 'utf8').split('\n') : [];
}

function entries(file: string): (Line | null)[] {
	return lines(file).map((l) => {
		const m = LINE.exec(l);
		return m ? { name: m[1], raw: m[2] } : null;
	});
}

/** A line's value as `source` reads it: single quotes taken literally, double quotes with their escapes, else as written. */
function unquote(raw: string): string {
	const v = raw.trim();
	if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replaceAll("'\\''", "'");
	if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) return v.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
	return v;
}

function quote(value: string): string {
	return BARE.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

/** Each name's last line wins, as `source` reads the file. */
function lastValues(checkout: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const e of entries(join(checkout, SECRETS_FILE))) if (e) out.set(e.name, unquote(e.raw));
	return out;
}

/** The names in the file and the manifest, each with its state, and whether the file is gitignored: never a value. */
export function view(checkout: string, ignored: boolean): SecretsView {
	const present = lastValues(checkout);
	const declared = new Set(entries(join(checkout, MANIFEST)).flatMap((e) => (e ? [e.name] : [])));
	const keys: SecretKeyView[] = [...declared].map((name) => ({
		name, declared: true, state: !present.has(name) ? 'missing' : present.get(name) ? 'filled' : 'empty'
	}));
	for (const [name, value] of present) if (!declared.has(name)) keys.push({ name, declared: false, state: value ? 'filled' : 'empty' });
	return { ignored, keys };
}

/** Every value in the file, by name. Only the page's secrets route asks, for the user's open Secrets category. */
export function values(checkout: string): Record<string, string> {
	return Object.fromEntries(lastValues(checkout));
}

const unignored = (checkout: string) =>
	new Refused(`${SECRETS_FILE} is not gitignored in ${checkout}. Add it to .gitignore, then try again.`);

/** Write the file whole through a temporary file renamed into place, so a reader never sees half of it, at mode 600. */
function write(checkout: string, text: string): void {
	const file = join(checkout, SECRETS_FILE);
	const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
	try {
		writeFileSync(temp, text, { mode: 0o600 });
		renameSync(temp, file);
		chmodSync(file, 0o600);
	} finally {
		rmSync(temp, { force: true });
	}
}

/** Set each name's value: its last line is replaced, every other line and comment kept, and a new name appended. */
export function save(checkout: string, ignored: boolean, changes: Record<string, string>): void {
	if (!ignored) throw unignored(checkout);
	const file = join(checkout, SECRETS_FILE);
	const text = lines(file);
	if (text.at(-1) === '') text.pop();
	for (const [name, value] of Object.entries(changes)) {
		const line = `${name}=${quote(value)}`;
		const at = text.findLastIndex((l) => LINE.exec(l)?.[1] === name);
		if (at >= 0) text[at] = line;
		else text.push(line);
	}
	write(checkout, text.join('\n') + '\n');
}

/** Append `NAME=` when no line names it: only ever appended, never a value, never over a line already there. */
export function addEmpty(checkout: string, ignored: boolean, name: string): 'added' | 'already there' {
	if (!ignored) throw unignored(checkout);
	if (lastValues(checkout).has(name)) return 'already there';
	const file = join(checkout, SECRETS_FILE);
	const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
	appendFileSync(file, `${before && !before.endsWith('\n') ? '\n' : ''}${name}=\n`, { mode: 0o600 });
	return 'added';
}

/** Copy a main checkout's file into a slot's worktree that has none, at mode 600: never over a file already there, and only
 * where git ignores it. True when it copied. */
export function seed(from: string, to: string, ignored: boolean): boolean {
	const source = join(from, SECRETS_FILE);
	const target = join(to, SECRETS_FILE);
	if (!ignored || !existsSync(source) || existsSync(target)) return false;
	copyFileSync(source, target, constants.COPYFILE_EXCL);
	chmodSync(target, 0o600);
	return true;
}
