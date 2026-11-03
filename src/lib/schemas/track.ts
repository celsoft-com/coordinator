/** Branches, tracks, and slots, shared by the server and the page. Git's own check of a branch name (check-ref-format)
 * runs only on the server; these are the rules of it that need no git. */

import { z } from 'zod';
import { isRepo, splitAt } from './repo';

export const TRACK_LIMIT = 100;
export const TRACK_RULE =
	`A track is a git branch name of at most ${TRACK_LIMIT} characters, such as fix-login or web/login: no spaces or ~^:?*[\\, ` +
	'no .. or //, and no part starting with a dot or ending in .lock.';
export const BRANCH_RULE = 'Not a git branch name.';

const BAD = /[\x00-\x20\x7f~^:?*[\\]|\.\.|\/\/|@\{|^[-/]|\/$|\.$|(^|\/)\.|\.lock(\/|$)/;

/** A branch name git would take, as far as can be told without git. */
export function isBranch(value: string): boolean {
	return !!value && value !== '@' && value !== 'HEAD' && !BAD.test(value);
}

export const Branch = z.string().refine(isBranch, BRANCH_RULE);

/** A track names each of its slots' branch and worktree folder, and its Herdr tab; slashes group tracks on the page. */
export const Track = z.string().max(TRACK_LIMIT, TRACK_RULE).refine(isBranch, TRACK_RULE);

export const SLOT_RULE = 'A slot is org/repo@track.';

export function isSlot(value: string): boolean {
	const [repo, track] = splitAt(value, '@');
	return isRepo(repo) && Track.safeParse(track).success;
}

export const Slot = z.string().refine(isSlot, { error: (i) => `'${String(i.input)}' is not a slot, org/repo@track` });

/** The track among known that differs from track only by case: one folder on macOS's disk, one ref in git's. */
export function caseClash(track: string, known: Iterable<string>): string | null {
	const lower = track.toLowerCase();
	for (const k of known) if (k !== track && k.toLowerCase() === lower) return k;
	return null;
}
