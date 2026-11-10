/** Where things live: this checkout, the main checkout, and the live and Sandbox Homes. */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The coordinator's own package: the nearest folder above this file whose package.json is the coordinator's, so it is found
 * the same from the TypeScript sources and from the bundle. */
function packageRoot(from: string): string {
	for (let dir = from; ; dir = dirname(dir)) {
		const file = join(dir, 'package.json');
		if (existsSync(file) && PACKAGE_NAMES.includes(JSON.parse(readFileSync(file, 'utf8')).name)) return dir;
		if (dirname(dir) === dir) throw new Error(`no coordinator package.json above ${from}`);
	}
}

export const PACKAGE_NAMES = ['@celsoft/coordinator', 'coordinator'];
export const ROOT = packageRoot(dirname(fileURLToPath(import.meta.url)));
export const AGENTS = join(ROOT, 'agents');
/** The Bus Client a Landing Script imports, and the hook that lets it. */
export const CLIENT = join(ROOT, 'client');
/** The shipped skills, one folder per Skill Kind, each a plugin. */
export const SKILL_KINDS = join(ROOT, 'skills');

/** The coordinator folder an installed package serves: the folder whose node_modules holds it; null for a checkout. */
export function installedFolder(root: string = ROOT): string | null {
	const at = root.lastIndexOf(`${sep}node_modules${sep}`);
	return at < 0 ? null : root.slice(0, at);
}

/** This code's own version, from its package.json. */
export function version(): string {
	return (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;
}

let main: string | undefined;

/** The main checkout of this repo, even when this code runs from a linked worktree. */
export function mainRoot(): string {
	if (main === undefined) {
		const installed = installedFolder();
		if (installed) return (main = installed);
		try {
			const common = execFileSync('git', ['-C', ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], {
				encoding: 'utf8',
				timeout: 10_000
			}).trim();
			main = dirname(common);
		} catch {
			main = ROOT;
		}
	}
	return main;
}

export const paths = {
	/** Whether this code serves its own folder's live bus: an installed package always does, a checkout only from the main one. */
	isMainCheckout: (): boolean => installedFolder() !== null || ROOT === mainRoot(),
	/** The coordinator folder this code serves: the one it is installed in, else the main checkout. */
	folder: (): string => mainRoot(),
	/** The live bus's Home, in its coordinator folder. */
	liveHome: (): string => join(mainRoot(), '.coord'),
	/** Where the live bus kept its state before Homes, copied into its Home once. */
	liveLegacy: (): string => join(mainRoot(), 'tmp', 'v1'),
	/** This checkout's own Sandbox, so each worktree has one of its own. */
	sandboxHome: (): string => join(ROOT, 'tmp', 'sandbox')
};

export function now(): string {
	return new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
}
