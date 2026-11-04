/** Agent Types: each defined by one file, agents/<name>.md, with TOML front matter between +++ lines and the text the agent is given. */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { z } from 'zod';
import { TYPES } from './messages';
import { CONSOLE } from './model';
import { AGENTS } from './paths';

const FENCE = '+++';

export class BadType extends Error {}

export const AgentTypeSchema = z.strictObject({
	name: z.string(),
	description: z.string().min(1),
	prompt: z.string().default(''),
	model: z.string().nullable().default(null),
	permission_mode: z.enum(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']).nullable().default(null),
	effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().default(null),
	settings: z.record(z.string(), z.any()).default({}),
	mcp: z.record(z.string(), z.record(z.string(), z.any())).default({}),
	files: z.array(z.string()).default([]),
	/** The built-in tools it has, as claude's --tools names them; all of them when unset, none when empty. */
	tools: z.array(z.string()).nullable().default(null),
	/** The skill groups its agents always load when their repo has a profile; without one they load every skill. */
	skill_groups: z.array(z.string()).default([]),
	/** Plugin folders it loads from the coordinator's own package; the Agent plugins setting adds the user's to a slot's agent. */
	plugins: z.array(z.string()).default([]),
	/** The Message Types its Port may send; all of them when unset. */
	messages: z.array(z.string().refine((m) => m in TYPES, { error: (i) => `no Message Type ${String(i.input)}` })).nullable().default(null),
	sandbox: z.boolean().default(false)
});
export type AgentType = z.infer<typeof AgentTypeSchema>;

export function catalogOf(t: AgentType): { name: string; description: string } {
	return { name: t.name, description: t.description };
}

/** Whether a start or adopt may name it: every type but the console, which the server alone runs. */
export function startable(t: AgentType): boolean {
	return t.name !== CONSOLE;
}

export function parse(name: string, text: string): AgentType {
	if (!text.startsWith(FENCE + '\n')) throw new BadType(`${name}: an Agent Type starts with ${FENCE} front matter`);
	const rest = '\n' + text.slice(FENCE.length + 1);
	const end = rest.indexOf('\n' + FENCE + '\n');
	if (end < 0) throw new BadType(`${name}: front matter has no closing ${FENCE}`);
	const data = parseToml(rest.slice(0, end)) as Record<string, unknown>;
	for (const reserved of ['name', 'prompt'])
		if (reserved in data) throw new BadType(`${name}: ${reserved} comes from the file, not the front matter`);
	const parsed = AgentTypeSchema.safeParse({ name, prompt: rest.slice(end + FENCE.length + 2).trim(), ...data });
	if (!parsed.success)
		throw new BadType(`${name}: ` + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
	return parsed.data;
}

/** The Agent Types in folder, and those in own, which add to them or replace one by its name; own may be missing. */
export function load(folder: string = AGENTS, own: string | null = null): Record<string, AgentType> {
	const read = (dir: string) =>
		existsSync(dir)
			? readdirSync(dir)
					.filter((f) => f.endsWith('.md'))
					.sort()
					.map((f) => [f.slice(0, -3), parse(f.slice(0, -3), readFileSync(join(dir, f), 'utf8'))] as const)
			: [];
	return Object.fromEntries([...read(folder), ...(own ? read(own) : [])]);
}
