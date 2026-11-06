/** Drafting with Haiku from what the user typed: an issue's title, type, and slug, a distinctive name for a new track, or,
 * on Sonnet, the groups of a repo's issues one agent should do together. Each is
 * one bare `claude -p` call, with no tools, MCP servers, settings, skills, session, or thinking, from an empty folder so no
 * CLAUDE.md is found; one round trip, about 860 input tokens and a second. Haiku only names: The user's own text is its input,
 * never its output, and is never changed. */

import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ISSUE_TYPES, IssueTitle, Slug, SLUG_RULE, TITLE_MAX, type IssueType } from '../schemas/issue';
import { get } from './log';

const LOG = get('drafting');
const TIMEOUT_MS = 120_000;
const TRIES = 3;

// Plain JSON replies, not --json-schema: the schema's tool call costs a second round trip. A reply is checked here
// against the same rules the prompt states, and one that breaks them is asked for again, once, told what was wrong; a
// slug or track that is only too long is shortened instead.
const ASKS = 2;
const WORDS = 4;
const MAX = 24;

/** Its first words, at most WORDS, that fit in MAX characters; a first word longer than MAX is cut. */
export function shorten(name: string): string {
	const [first, ...rest] = name.split('-').slice(0, WORDS);
	let out = first.slice(0, MAX);
	for (const word of rest) {
		if (out.length + 1 + word.length > MAX) break;
		out += `-${word}`;
	}
	return out;
}

/** A slug or track: lowercase words joined by dashes, shortened here rather than asked for again, since Haiku often runs
 * long; then a valid slug of at least min characters. */
const name = (min: number) =>
	z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, SLUG_RULE).transform(shorten).pipe(Slug.min(min, `at least ${min} characters`));
const IssueReply = z.object({
	title: IssueTitle,
	type: z.enum(ISSUE_TYPES),
	slug: name(1)
});
const TrackReply = z.object({ track: name(3) });
const GroupsReply = z.object({ groups: z.array(z.object({ issues: z.array(Slug), why: z.string().trim().min(1).max(160) })) });

// Slugs and tracks as short as they can be and still say what the work is.
const SHORT =
	`descriptive and easy to remember, but leaning short: at most ${WORDS} words, usually 2 or 3; keep the words that tell ` +
	'this work apart, drop the rest, and use common abbreviations (int, mgmt, config, auth, repo, msg, impl, perms, env, dev, ' +
	'docs), but never go generic (int-repo-mgmt, not internal-repo-management or repo-fix)';
const ISSUE_PROMPT =
	`Name the issue. Reply with only JSON, no prose: {"title": a short sentence-case title, one line of at most ${TITLE_MAX} ` +
	`characters, "type": ${ISSUE_TYPES.map((t) => `"${t}"`).join('|')}, "slug": ${SHORT}; 1 to ${MAX} lowercase letters, digits, ` +
	'or dashes}.';
const TRACK_PROMPT =
	`Name a git branch for this work: ${SHORT}; 3 to ${MAX} lowercase letters, digits, or dashes, specific to this work so it is ` +
	'not confused with existing branches. Reply with only JSON, no prose: {"track": the name}.';

/** The most issues in one group: past a few, a batch stops being one piece of work. */
export const GROUP_MAX = 4;
const GROUPS_PROMPT =
	'These are the free issues of one code repository, each to be given to an agent. Find the few groups of them that one agent ' +
	`should do together, in one branch, because they share context: the same kind of work for the same purpose, so one mental ` +
	'model covers them all. Good groups: small visual fixes or polish, parts of one feature, symptoms of one bug, or a handful ' +
	'of quick, low-risk bug fixes, even in different areas. Touching the same files, module, or page alone never qualifies: a ' +
	'bug fix and an unrelated feature in the same file do not belong together. Each group has 2 to ' + GROUP_MAX + ' issues, an ' +
	'issue is in at most one group, and an issue that fits no group is left out; when in doubt, leave it out, since most issues ' +
	'stand alone. Reply with only JSON, no prose: {"groups": [{"issues": the issues\' slugs, "why": one short plain sentence ' +
	'saying why one agent should do them together, such as "All are small visual fixes on the slot page."}]}; an empty list ' +
	'when there are none.';

/** An issue for the grouping call: its slug and its words. */
export interface IssueText {
	slug: string;
	text: string;
}

/** A few issues the model finds share context, by slug, and why one agent should do them together. */
export interface Group {
	issues: string[];
	why: string;
}

/** Groups a repo's issues; null when it could not say. */
export type Grouper = (issues: IssueText[]) => Promise<Group[] | null>;

export interface Draft {
	title: string;
	type: IssueType;
	slug: string;
}

/** Drafts an issue from the text, its slug none of those to avoid. */
export type Drafter = (text: string, avoid?: string[]) => Promise<Draft | null>;

/** Names a track for the work the text describes, none of those to avoid. */
export type TrackNamer = (text: string, avoid?: string[]) => Promise<string | null>;

/** Runs a command with text on its stdin; its stdout, or throws. */
export type Runner = (argv: string[], input: string, cwd: string) => Promise<string>;

/** The bare claude call: the model (Haiku unless named) with this system prompt, and nothing else. */
function bare(prompt: string, model = 'haiku'): string[] {
	return [
		'claude', '-p', '--model', model, '--effort', 'low', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
		'--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--output-format', 'json',
		'--system-prompt', prompt
	];
}

/** The issue call, its system prompt naming any slugs to avoid. */
export function argv(avoid: string[] = []): string[] {
	return bare(avoid.length ? `${ISSUE_PROMPT} Not these slugs, which are taken: ${avoid.join(', ')}.` : ISSUE_PROMPT);
}

/** The track call, its system prompt naming the tracks that exist under similar names. */
export function trackArgv(avoid: string[] = []): string[] {
	return bare(avoid.length ? `${TRACK_PROMPT} These are taken: ${avoid.join(', ')}.` : TRACK_PROMPT);
}

/** The grouping call's input: each issue, by slug. */
export function groupsInput(issues: IssueText[]): string {
	return issues.map((i) => `${i.slug}:\n${i.text}`).join('\n\n');
}

/** The JSON object in a reply, whatever prose or code fence surrounds it. */
export function objectIn(reply: string): unknown {
	const start = reply.indexOf('{');
	const end = reply.lastIndexOf('}');
	if (start < 0 || end < start) throw new Error(`no JSON object in the reply: ${reply.slice(0, 120)}`);
	return JSON.parse(reply.slice(start, end + 1));
}

/** A name nothing has yet: drafted, then drafted again with every taken one to avoid, up to TRIES times, and only then
 * numbered. Null when Haiku could not say. */
async function untaken<T>(
	draft: (avoid: string[]) => Promise<T | null>, nameOf: (t: T) => string, renamed: (t: T, name: string) => T,
	taken: (name: string) => boolean, avoid: string[] = []
): Promise<T | null> {
	avoid = [...avoid];
	let last: T | null = null;
	for (let n = 0; n < TRIES; n++) {
		last = await draft(avoid);
		if (!last) return null;
		if (!taken(nameOf(last))) return last;
		avoid.push(nameOf(last));
	}
	const base = nameOf(last!).slice(0, MAX - 4).replace(/-+$/, '');
	let n = 2;
	while (taken(`${base}-${n}`)) n++;
	return renamed(last!, `${base}-${n}`);
}

/** A draft whose slug is free in its repo. */
export function draftFree(drafter: Drafter, text: string, taken: (slug: string) => boolean): Promise<Draft | null> {
	return untaken((avoid) => drafter(text, avoid), (d) => d.slug, (d, slug) => ({ ...d, slug }), taken);
}

/** A track for an issue: its slug when no track has that name, else one Haiku names to stand apart from the taken ones,
 * free of every track the bus knows. suggested says which it is. */
export async function trackFor(
	namer: TrackNamer, slug: string, text: string, taken: (track: string) => boolean
): Promise<{ track: string; suggested: boolean } | null> {
	if (!taken(slug)) return { track: slug, suggested: false };
	const track = await untaken((avoid) => namer(text, avoid), (t) => t, (_t, name) => name, taken, [slug]);
	return track ? { track, suggested: true } : null;
}

const run: Runner = (argv, input, cwd) =>
	new Promise((resolve, reject) => {
		const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ['pipe', 'pipe', 'pipe'], timeout: TIMEOUT_MS });
		let out = '';
		let err = '';
		child.stdout.on('data', (c) => (out += c));
		child.stderr.on('data', (c) => (err += c));
		child.on('error', reject);
		child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`claude exited ${code}: ${err.trim().slice(-300)}`))));
		child.stdin.end(input);
	});

let empty: string | null = null;

/** An empty folder to run claude in, so it finds no project CLAUDE.md. */
function emptyFolder(): string {
	return (empty ??= mkdtempSync(join(tmpdir(), 'coordinator-draft-')));
}

/** What was wrong with a reply, to tell Haiku when asking again. */
function wrongWith(reply: string, shape: z.ZodType): string {
	let found: unknown;
	try {
		found = objectIn(reply);
	} catch {
		return 'it was not one JSON object';
	}
	const checked = shape.safeParse(found);
	return checked.success ? '' : checked.error.issues.map((i) => `${i.path.join('.') || 'reply'}: ${i.message}`).join('; ');
}

/** Haiku's JSON reply to a bare call, checked against its shape: asked again once when it does not fit, told what was
 * wrong, and null when it never fits, logged. */
async function ask<T>(runner: Runner, argv: string[], text: string, shape: z.ZodType<T>, what: string): Promise<T | null> {
	if (!text.trim()) return null;
	let wrong = '';
	for (let n = 1; n <= ASKS; n++) {
		const asked = wrong ? [...argv, '--append-system-prompt', `Your last reply was wrong (${wrong}). Keep to every rule.`] : argv;
		let reply: string;
		try {
			reply = z.object({ result: z.string() }).parse(JSON.parse(await runner(asked, text, emptyFolder()))).result;
		} catch (e) {
			wrong = '';
			LOG.warning('%s, try %s of %s, failed: %s', what, n, ASKS, (e as Error).message);
			continue;
		}
		wrong = wrongWith(reply, shape);
		if (!wrong) return shape.parse(objectIn(reply));
		LOG.warning('%s, try %s of %s, was wrong: %s', what, n, ASKS, wrong);
	}
	return null;
}

/** An issue drafter on the real claude, or on a runner a test stands in for it. Any failure is null: the page then asks for
 * every field itself. */
export function claudeDrafter(runner: Runner = run): Drafter {
	return (text, avoid = []) => ask(runner, argv(avoid), text, IssueReply, 'drafting an issue');
}

/** A track namer on the real claude, or on a runner a test stands in for it; its name is always a valid slug, so a valid
 * branch. */
export function claudeTrackNamer(runner: Runner = run): TrackNamer {
	return async (text, avoid = []) => (await ask(runner, trackArgv(avoid), text, TrackReply, 'naming a track'))?.track ?? null;
}

/** A grouper on Sonnet through the real claude, or on a runner a test stands in for it: groups of 2 to GROUP_MAX of the
 * issues' own slugs, none in two groups. Sonnet, since telling shared purpose from shared files is judgment Haiku gets wrong. */
export function claudeGrouper(runner: Runner = run): Grouper {
	return async (issues) => {
		if (issues.length < 2) return [];
		const out = await ask(runner, bare(GROUPS_PROMPT, 'sonnet'), groupsInput(issues), GroupsReply, 'grouping issues');
		if (!out) return null;
		const known = new Set(issues.map((i) => i.slug));
		const taken = new Set<string>();
		return out.groups.flatMap((g) => {
			const kept = [...new Set(g.issues)].filter((s) => known.has(s) && !taken.has(s)).slice(0, GROUP_MAX);
			if (kept.length < 2) return [];
			kept.forEach((s) => taken.add(s));
			return [{ issues: kept, why: g.why }];
		});
	};
}
