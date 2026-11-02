/** Drafting with Haiku from what Sean typed: an issue's title, type, and slug, or a distinctive name for a new track. Each is
 * one bare `claude -p` call, with no tools, MCP servers, settings, skills, session, or thinking, from an empty folder so no
 * CLAUDE.md is found; about 1,400 input tokens. Sean's own text is never changed. */

import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ISSUE_TYPES, isSlug, toSlug, type IssueType } from '../schemas/issue';
import { get } from './log';

const LOG = get('drafting');
const TIMEOUT_MS = 60_000;
const TRIES = 3;

const ISSUE_PROMPT = 'Name the issue: a short sentence-case title, its type, and a slug of 1 to 40 lowercase letters, digits, or dashes.';
const ISSUE_SCHEMA = {
	type: 'object',
	properties: { title: { type: 'string' }, type: { type: 'string', enum: ISSUE_TYPES }, slug: { type: 'string' } },
	required: ['title', 'type', 'slug'],
	additionalProperties: false
};
const TRACK_PROMPT =
	'Name a git branch for this work: 3 to 40 lowercase letters, digits, or dashes, specific to this work so it is not confused with existing branches.';
const TRACK_SCHEMA = { type: 'object', properties: { track: { type: 'string' } }, required: ['track'], additionalProperties: false };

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

/** The bare claude call: Haiku with this system prompt and this reply schema, and nothing else. */
function bare(prompt: string, schema: object): string[] {
	return [
		'claude', '-p', '--model', 'haiku', '--effort', 'low', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
		'--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--output-format', 'json',
		'--json-schema', JSON.stringify(schema), '--system-prompt', prompt
	];
}

/** The issue call, its system prompt naming any slugs to avoid. */
export function argv(avoid: string[] = []): string[] {
	return bare(avoid.length ? `${ISSUE_PROMPT} Not these slugs, which are taken: ${avoid.join(', ')}.` : ISSUE_PROMPT, ISSUE_SCHEMA);
}

/** The track call, its system prompt naming the tracks that exist under similar names. */
export function trackArgv(avoid: string[] = []): string[] {
	return bare(avoid.length ? `${TRACK_PROMPT} These are taken: ${avoid.join(', ')}.` : TRACK_PROMPT, TRACK_SCHEMA);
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
	const base = nameOf(last!).slice(0, 36).replace(/-+$/, '');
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

/** Haiku's structured reply to one bare call, or null on any failure, logged. */
async function ask<T>(runner: Runner, argv: string[], text: string, shape: z.ZodType<T>, what: string): Promise<T | null> {
	if (!text.trim()) return null;
	try {
		return z.object({ structured_output: shape }).parse(JSON.parse(await runner(argv, text, emptyFolder()))).structured_output;
	} catch (e) {
		LOG.warning('%s failed: %s', what, (e as Error).message);
		return null;
	}
}

/** An issue drafter on the real claude, or on a runner a test stands in for it. Any failure is null: the page then asks for
 * every field itself. */
export function claudeDrafter(runner: Runner = run): Drafter {
	const shape = z.object({ title: z.string(), type: z.enum(ISSUE_TYPES), slug: z.string() });
	return async (text, avoid = []) => {
		const reply = await ask(runner, argv(avoid), text, shape, 'drafting an issue');
		if (!reply) return null;
		const title = reply.title.trim().slice(0, 120);
		return { title, type: reply.type, slug: isSlug(reply.slug) ? reply.slug : toSlug(reply.slug) || toSlug(title) };
	};
}

/** A track namer on the real claude, or on a runner a test stands in for it; its name is always a valid slug, so a valid
 * branch. */
export function claudeTrackNamer(runner: Runner = run): TrackNamer {
	return async (text, avoid = []) => {
		const reply = await ask(runner, trackArgv(avoid), text, z.object({ track: z.string() }), 'naming a track');
		return reply ? toSlug(reply.track) || null : null;
	};
}
