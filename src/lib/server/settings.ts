/** The server's properties as one typed schema: each a title, what it does, its type, and its default. Sean changes them from the Web Page. */

import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Refused } from './model';

export function expandHome(path: string): string {
	return path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;
}

function hasRepos(value: string): boolean {
	const repos = join(expandHome(value), 'repos');
	return existsSync(repos) && statSync(repos).isDirectory();
}

interface Field {
	label: string;
	description: string;
	type: 'string' | 'boolean' | 'integer';
	default: string | boolean | number;
	schema: z.ZodType;
}

export const FIELDS: Record<string, Field> = {
	development_root: {
		label: 'Development folder',
		description: "Agents start in the git clones under its repos folder, one per org/repo, as the git-workflow skill lays them out.",
		type: 'string',
		default: '~/Development',
		schema: z.string().min(1).refine(hasRepos, { error: (i) => `no repos folder in ${String(i.input)}` })
	},
	remote_control_for_sean: {
		label: 'Remote Control for my agents',
		description: 'Agents you start from this page run with Remote Control, so you can answer them from the Claude app.',
		type: 'boolean',
		default: true,
		schema: z.boolean()
	},
	wake_retry_seconds: {
		label: 'Wake-Up retry (seconds)',
		description: 'How long to wait before typing a Wake-Up again into a Session that has not read its Messages.',
		type: 'integer',
		default: 60,
		schema: z.number().int().min(5).max(3600)
	}
};

export interface Settings {
	development_root: string;
	remote_control_for_sean: boolean;
	wake_retry_seconds: number;
}

export function developmentPath(s: Settings): string {
	return expandHome(s.development_root);
}

function defaults(): Settings {
	return Object.fromEntries(Object.entries(FIELDS).map(([name, f]) => [name, f.default])) as unknown as Settings;
}

/** The stored settings over the defaults; a stored value that no longer fits (an old name, a folder gone) is dropped. */
export function load(stored: Record<string, unknown>): Settings {
	const settings = defaults();
	for (const [name, value] of Object.entries(stored)) {
		const field = FIELDS[name];
		if (field && field.schema.safeParse(value).success) (settings as unknown as Record<string, unknown>)[name] = value;
	}
	return settings;
}

export function label(name: string): string {
	return FIELDS[name]?.label ?? name;
}

/** The current settings with the changes, each checked; a refusal names every setting that does not fit and why. */
export function changed(current: Settings, changes: Record<string, unknown>): Settings {
	const errors: string[] = [];
	const updated = { ...current } as unknown as Record<string, unknown>;
	for (const [name, value] of Object.entries(changes)) {
		const field = FIELDS[name];
		if (!field) {
			errors.push(`${name}: not a setting`);
			continue;
		}
		const parsed = field.schema.safeParse(value);
		if (parsed.success) updated[name] = parsed.data;
		else errors.push(`${field.label}: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
	}
	if (errors.length) throw new Refused(errors.join('; '));
	return updated as unknown as Settings;
}

export function describe(settings: Settings): Record<string, unknown>[] {
	return Object.entries(FIELDS).map(([name, f]) => ({
		name,
		label: f.label,
		description: f.description,
		type: f.type,
		default: f.default,
		value: (settings as unknown as Record<string, unknown>)[name]
	}));
}
