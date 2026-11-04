/** Where things live: this checkout, the main checkout, and the live and Sandbox Homes. */

import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const AGENTS = join(ROOT, 'agents');
export const SKILLS = join(ROOT, 'harness', 'skills');

let main: string | undefined;

/** The main checkout of this repo, even when this code runs from a linked worktree. */
export function mainRoot(): string {
	if (main === undefined) {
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
	isMainCheckout: (): boolean => ROOT === mainRoot(),
	/** The live bus's Home, in the main checkout. */
	liveHome: (): string => join(mainRoot(), '.coord'),
	/** Where the live bus kept its state before Homes, copied into its Home once. */
	liveLegacy: (): string => join(mainRoot(), 'tmp', 'v1'),
	/** This checkout's own Sandbox, so each worktree has one of its own. */
	sandboxHome: (): string => join(ROOT, 'tmp', 'sandbox')
};

export function now(): string {
	return new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
}
