/** Turning absolute paths into Anchored Paths for storing, and back for use: each named from the most specific place it
 * lives under, the coordinator folder, the development folder, or the home folder. */

import { isAbsolute, join, relative } from 'node:path';
import { DEVELOPMENT_VAR, HOME_VAR, ROOT_VAR } from '../schemas/anchored';

export interface Anchors {
	/** The coordinator folder, or null for a bus that has none (a test's). */
	root: string | null;
	development: string;
	home: string;
}

function under(base: string, path: string): string | null {
	const rel = relative(base, path);
	return rel === '' ? '' : !rel.startsWith('..') && !isAbsolute(rel) ? rel : null;
}

/** The path as stored: anchored at the deepest place it lives under, or unchanged when it lives under none. */
export function anchor(path: string, a: Anchors): string {
	if (!isAbsolute(path)) return path;
	const places: [string, string | null][] = [
		[ROOT_VAR, a.root],
		[DEVELOPMENT_VAR, a.development],
		[HOME_VAR, a.home]
	];
	const found = places
		.filter((p): p is [string, string] => p[1] !== null)
		.map(([name, base]) => [name, base, under(base, path)] as const)
		.filter(([, , rel]) => rel !== null)
		.sort((x, y) => y[1].length - x[1].length)[0];
	if (!found) return path;
	const [name, , rel] = found;
	return rel ? `${name}/${rel}` : name;
}

/** The absolute path a stored one names; an absolute path is returned as it is. */
export function resolve(path: string, a: Anchors): string {
	const [head, ...rest] = path.split('/');
	const base = head === ROOT_VAR ? a.root : head === DEVELOPMENT_VAR ? a.development : head === HOME_VAR ? a.home : null;
	if (base === null) return path;
	return rest.length ? join(base, ...rest) : base;
}
