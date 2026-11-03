/** Text fields with a shape: one line of bounded length, a link, and a commit. */

import { z } from 'zod';

/** One line of at most max characters, such as a title or a status. */
export function oneLine(what: string, max: number) {
	return z
		.string()
		.trim()
		.min(1, `${what} is empty.`)
		.max(max, `${what} is at most ${max} characters.`)
		.regex(/^[^\r\n]*$/, `${what} is one line.`);
}

export const LINK_RULE = 'A link is an https URL.';
export const Link = z.url({ protocol: /^https$/, error: LINK_RULE });

export const COMMIT_RULE = 'A commit is its hash: 7 to 40 lowercase hexadecimal digits.';
export const Commit = z.string().regex(/^[0-9a-f]{7,40}$/, COMMIT_RULE);
