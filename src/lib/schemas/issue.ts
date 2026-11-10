/** The rules an issue's fields follow, shared by the server and the page so both check them the same way. */

import { z } from 'zod';
import { isRepo, splitAt } from './repo';
import { Link, oneLine } from './text';

export const ISSUE_TYPES = ['bug', 'feature', 'task', 'chore'] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];

export const SLUG_RULE = 'A slug is 1 to 40 lowercase letters, digits, or dashes, such as fix-login.';
const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const Slug = z.string().regex(SLUG_PATTERN, SLUG_RULE);

export function isIssue(value: string): boolean {
	const [repo, slug] = splitAt(value, '#');
	return isRepo(repo) && SLUG_PATTERN.test(slug);
}

export const IssueAddress = z.string().refine(isIssue, { error: (i) => `'${String(i.input)}' is not an issue, org/repo#slug` });

export const TITLE_MAX = 120;
export const IssueTitle = oneLine('A title', TITLE_MAX);

export const FOLLOWERS_MAX = 8;

/** An issue's follower repos: kept repos other than its own whose slots on its track follow its holder; each once, at most eight. */
export const FollowerRepos = z
	.array(z.string().refine(isRepo, 'Name each follower repo as org/repo.'))
	.max(FOLLOWERS_MAX, `An issue names at most ${FOLLOWERS_MAX} follower repos.`)
	.refine((r) => new Set(r.map((x) => x.toLowerCase())).size === r.length, 'Name each follower repo once.');

/** A link from an issue to its work outside the bus: its ticket, a PR, a page. */
export const IssueLink = z.strictObject({
	label: oneLine('A label', 80).describe('what it links to, such as Jira ticket WEB-142 or Confluence plan'),
	url: Link.describe('its https URL')
});
export type IssueLink = z.infer<typeof IssueLink>;
