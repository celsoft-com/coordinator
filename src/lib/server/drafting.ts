/** Drafting an issue from what Sean typed: Haiku names it (a title, a type, a slug) in one bare `claude -p` call, with no
 * tools, MCP servers, settings, skills, session, or thinking, from an empty folder so no CLAUDE.md is found; about 1,400
 * input tokens. The text itself stays the description, untouched. */

import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ISSUE_TYPES, isSlug, toSlug, type IssueType } from '../schemas/issue';
import { get } from './log';

const LOG = get('drafting');
const TIMEOUT_MS = 60_000;
const PROMPT = 'Name the issue: a short sentence-case title, its type, and a slug of 1 to 40 lowercase letters, digits, or dashes.';
const SCHEMA = {
	type: 'object',
	properties: { title: { type: 'string' }, type: { type: 'string', enum: ISSUE_TYPES }, slug: { type: 'string' } },
	required: ['title', 'type', 'slug'],
	additionalProperties: false
};

export interface Draft {
	title: string;
	type: IssueType;
	slug: string;
}

/** Drafts an issue from the text, its slug none of those to avoid. */
export type Drafter = (text: string, avoid?: string[]) => Promise<Draft | null>;

const TRIES = 3;

/** A draft whose slug is free in its repo: when Haiku's is taken, it is asked again with every taken slug to avoid, up to
 * TRIES times, and only then numbered. Null when Haiku could not say. */
export async function draftFree(drafter: Drafter, text: string, taken: (slug: string) => boolean): Promise<Draft | null> {
	const avoid: string[] = [];
	let draft: Draft | null = null;
	for (let n = 0; n < TRIES; n++) {
		draft = await drafter(text, avoid);
		if (!draft) return null;
		if (!taken(draft.slug)) return draft;
		avoid.push(draft.slug);
	}
	const base = draft!.slug.slice(0, 36).replace(/-+$/, '');
	let n = 2;
	while (taken(`${base}-${n}`)) n++;
	return { ...draft!, slug: `${base}-${n}` };
}

/** Runs a command with text on its stdin; its stdout, or throws. */
export type Runner = (argv: string[], input: string, cwd: string) => Promise<string>;

const Reply = z.object({
	structured_output: z.object({ title: z.string(), type: z.enum(ISSUE_TYPES), slug: z.string() })
});

/** The bare claude call, its system prompt naming any slugs to avoid. */
export function argv(avoid: string[] = []): string[] {
	const prompt = avoid.length ? `${PROMPT} Not these slugs, which are taken: ${avoid.join(', ')}.` : PROMPT;
	return [
		'claude', '-p', '--model', 'haiku', '--effort', 'low', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
		'--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--output-format', 'json',
		'--json-schema', JSON.stringify(SCHEMA), '--system-prompt', prompt
	];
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

/** A drafter on the real claude, or on a runner a test stands in for it. Any failure is null: the page then asks for every
 * field itself. */
export function claudeDrafter(runner: Runner = run): Drafter {
	return async (text, avoid = []) => {
		if (!text.trim()) return null;
		try {
			const reply = Reply.parse(JSON.parse(await runner(argv(avoid), text, emptyFolder()))).structured_output;
			const title = reply.title.trim().slice(0, 120);
			const slug = isSlug(reply.slug) ? reply.slug : toSlug(reply.slug) || toSlug(title);
			return { title, type: reply.type, slug };
		} catch (e) {
			LOG.warning('drafting an issue failed: %s', (e as Error).message);
			return null;
		}
	};
}
