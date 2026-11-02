/** The system's records: Sessions, Messages, and Issues, typed, as the bus keeps them. */

import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import { now } from './paths';

export const SEAN = 'sean';
export const BUS = 'bus';
export const KEY_LIMIT = 100;

const branchNames = new Map<string, boolean>();

/** git's own rule for a branch name, asked of git itself. */
export function isBranchName(value: string): boolean {
	let ok = branchNames.get(value);
	if (ok === undefined) {
		try {
			execFileSync('git', ['check-ref-format', '--branch', value], { stdio: 'ignore' });
			ok = true;
		} catch {
			ok = false;
		}
		branchNames.set(value, ok);
	}
	return ok;
}

const KEY_RULE = `a key must be a git branch name of at most ${KEY_LIMIT} characters, such as fix-login or web/login`;

/** A Session's key labels it, names its Herdr tab, and is used as-is for its worktree branch, so it must be a valid
 * branch name; slashes group keys on the page. */
export function keyOk(value: string): string {
	if (!value || value.length > KEY_LIMIT || value.startsWith('-') || !isBranchName(value)) throw new Error(KEY_RULE);
	return value;
}

const valid = (check: (v: string) => unknown) => (value: string, ctx: z.RefinementCtx) => {
	try {
		check(value);
	} catch (e) {
		ctx.addIssue({ code: 'custom', message: (e as Error).message });
	}
};

export const Key = z.string().superRefine(valid(keyOk));

export const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A lane address: the repo and the lane, which together name one line of work. */
export function address(repo: string, lane: string): string {
	return `${repo}@${lane}`;
}

/** The repo and lane of a lane address such as seanodell/coordinator@web/login. */
export function parseAddress(value: string): [string, string] {
	const at = value.indexOf('@');
	const repo = at < 0 ? '' : value.slice(0, at);
	if (at < 0 || !REPO_PATTERN.test(repo)) throw new Error(`'${value}' is not a lane address, org/repo@lane`);
	return [repo, keyOk(value.slice(at + 1))];
}

export const Address = z.string().superRefine(valid(parseAddress));

export const SessionState = z.enum(['starting', 'idle', 'working', 'blocked', 'done', 'unknown', 'gone', 'stopped', 'failed']);
export type SessionState = z.infer<typeof SessionState>;

/** An agent: a Claude Session the server started in a lane. Only Sessions the server started are ever recorded. */
export const SessionSchema = z.object({
	id: z.string(),
	key: Key.default('session'),
	type: z.string().nullable().default(null),
	parent: z.string().nullable().default(null),
	task: z.string().nullable().default(null),
	repo: z.string().nullable().default(null),
	cwd: z.string().nullable().default(null),
	pane: z.string().nullable().default(null),
	workspace: z.string().nullable().default(null),
	token: z.string().nullable().default(null),
	state: SessionState.default('starting'),
	status: z.string().nullable().default(null),
	status_at: z.string().nullable().default(null),
	started: z.string().default(() => now()),
	ended: z.string().nullable().default(null),
	adopted: z.boolean().default(false)
});
export type Session = z.infer<typeof SessionSchema>;
export type SessionInput = z.input<typeof SessionSchema>;

export function session(fields: SessionInput): Session {
	return SessionSchema.parse(fields);
}

/** Its lane address, org/repo@lane, which Messages and issues use; none for a Session outside a repo. */
export function sessionAddress(s: Session): string | null {
	return s.repo ? address(s.repo, s.key) : null;
}

export function isLive(s: Session): boolean {
	return s.ended === null;
}

export function ageSeconds(s: Session): number {
	return (Date.now() - Date.parse(s.started)) / 1000;
}

export const MessageSchema = z.object({
	id: z.number().int(),
	at: z.string().default(() => now()),
	from: z.string(),
	to: z.string(),
	type: z.string(),
	body: z.record(z.string(), z.any()),
	delivered: z.string().nullable().default(null),
	started: z.string().nullable().default(null)
});
export type Message = z.infer<typeof MessageSchema>;

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function slugOk(value: string): string {
	if (!SLUG_PATTERN.test(value) || value.endsWith('-'))
		throw new Error('a slug is 1 to 40 lowercase letters, digits, or dashes, such as fix-login');
	return value;
}

export function issueAddress(repo: string, slug: string): string {
	return `${repo}#${slug}`;
}

/** The repo and slug of an issue address such as seanodell/coordinator#fix-login. */
export function parseIssue(value: string): [string, string] {
	const hash = value.indexOf('#');
	const repo = hash < 0 ? '' : value.slice(0, hash);
	if (hash < 0 || !REPO_PATTERN.test(repo)) throw new Error(`'${value}' is not an issue, org/repo#slug`);
	return [repo, slugOk(value.slice(hash + 1))];
}

export const Slug = z.string().superRefine(valid(slugOk));
export const IssueAddress = z.string().superRefine(valid(parseIssue));

export const IssueState = z.enum(['open', 'closed']);
export type IssueState = z.infer<typeof IssueState>;

/** Where an issue moves in its repo's order of open issues. */
export const IssueMove = z.enum(['top', 'up', 'down']);
export type IssueMove = z.infer<typeof IssueMove>;

export const NoteSchema = z.object({ by: z.string(), at: z.string().default(() => now()), text: z.string() });
export type Note = z.infer<typeof NoteSchema>;

/** A lane asking the issue's live holder to hand it over. */
export const RequestSchema = z.object({ by: z.string(), reason: z.string(), at: z.string().default(() => now()) });

/** A piece of work in one repo, named by a slug unique in that repo, held by at most one lane of that repo. */
export const IssueSchema = z.object({
	repo: z.string(),
	slug: Slug,
	title: z.string(),
	description: z.string().default(''),
	state: IssueState.default('open'),
	opened_by: z.string(),
	opened_at: z.string().default(() => now()),
	rank: z.number().int().default(0),
	holder: Address.nullable().default(null),
	request: RequestSchema.nullable().default(null),
	comments: z.array(NoteSchema).default([]),
	closed_by: z.string().nullable().default(null),
	closed_at: z.string().nullable().default(null),
	closing_note: z.string().nullable().default(null)
});
export type Issue = z.infer<typeof IssueSchema>;

export function issue(fields: z.input<typeof IssueSchema>): Issue {
	return IssueSchema.parse(fields);
}

export function addressOfIssue(i: Issue): string {
	return issueAddress(i.repo, i.slug);
}

/** Its place among its repo's issues: by repo, rank, then when it was opened. */
export function issueOrder(a: Issue, b: Issue): number {
	return cmp(a.repo.toLowerCase(), b.repo.toLowerCase()) || a.rank - b.rank || cmp(a.opened_at, b.opened_at);
}

/** Plain code-point order, as Python sorts strings, never the locale's. */
export function cmp(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/** The system will not do what was asked; the text says why. Every refusal the bus answers with is one of these. */
export class Refused extends Error {
	readonly refusal = true;
}

export function isRefusal(e: unknown): e is Error {
	return e instanceof Error && (e as { refusal?: boolean }).refusal === true;
}

/** A body that does not match its schema, as a refusal naming each field and what is wrong with it. */
export function invalid(prefix: string, error: z.ZodError): Refused {
	return new Refused(
		prefix + error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')
	);
}
export { now } from './paths';
