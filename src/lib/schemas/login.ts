/** A GitHub login's fields as Field Schemas, shared by the login dialog, the login Message Types, and the bus record. */

import { z } from 'zod';
import { ORG } from './repo';

/** A GitHub login or org name: GitHub's own rule, letters, digits, and single dashes, at most 39. */
export const GitHubName = z.string().trim().regex(ORG, 'Use a GitHub name: letters, digits, and single dashes, at most 39.');
export const CommitName = z.string().trim().min(1, 'Name is required.').max(200, 'Keep the name under 200 characters.');
export const CommitEmail = z.email('Enter an email address, like you@example.com.');
/** A private key's path, ~/ allowed; none asks for a new key. */
export const SshKey = z.string().trim().max(1000).regex(/^(~\/|\/)[^\0\n]+$/, 'Name a key file by its full path, or ~/.ssh/....').nullable();

/** What the page's Sign in to GitHub picks instead of a login gh already has. */
export const SIGN_IN = '+sign-in';

/** A login as login_set takes it: the login, its key (none to make one), its identity, and its orgs. */
export const LoginInput = z.object({
	login: GitHubName,
	ssh_key: SshKey.default(null),
	name: CommitName,
	email: CommitEmail,
	orgs: z.array(GitHubName).default([])
});
export type LoginInput = z.infer<typeof LoginInput>;
