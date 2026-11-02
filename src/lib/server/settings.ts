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
		label: 'Remote Control for agents',
		description: 'Every agent runs with Remote Control, so you can answer it in its own session from the Claude app.',
		type: 'boolean',
		default: true,
		schema: z.boolean()
	},
	console: {
		label: 'Console',
		description:
			'Keep your console running: a Claude Session with Remote Control, for the Claude app, that can do through the bus only ' +
			'what this page can, and nothing else.',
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
	},
	idle_nudge_minutes: {
		label: 'Idle nudge (minutes)',
		description: 'An agent at rest this long with nothing asked, nothing unread, and not kept open is nudged once.',
		type: 'integer',
		default: 10,
		schema: z.number().int().min(1).max(1440)
	},
	idle_tell_minutes: {
		label: 'Idle alert (minutes)',
		description: 'This long after the nudge, if it is still at rest, you are told and the page flags it.',
		type: 'integer',
		default: 10,
		schema: z.number().int().min(1).max(1440)
	},
	throttle: {
		label: 'Throttle',
		description: 'When memory runs short, hold new work and close idle agents; when it runs out, pause working agents and bring them back once it recovers.',
		type: 'boolean',
		default: true,
		schema: z.boolean()
	},
	soft_available_percent: percent('Soft limit: available memory (%)', 'Memory is short at or below this share of RAM available.', 15),
	hard_available_percent: percent('Hard limit: available memory (%)', 'Memory is nearly out at or below this share of RAM available.', 5),
	soft_swap_percent: percent('Soft limit: swap (% of RAM)', 'Memory is short at or above this much swap in use.', 50),
	hard_swap_percent: percent('Hard limit: swap (% of RAM)', 'Memory is nearly out at or above this much swap in use.', 75),
	low_disk_percent: percent('Low disk (%)', 'New work is held at or below this share of the disk free.', 10),
	high_load_per_core: {
		label: 'High load (per core)',
		description: 'New work is held while the 1-minute load is at or above this many times the cores.',
		type: 'integer',
		default: 2,
		schema: z.number().int().min(1).max(100)
	}
};

function percent(label: string, description: string, value: number): Field {
	return { label, description, type: 'integer', default: value, schema: z.number().int().min(0).max(100) };
}

export interface Settings {
	development_root: string;
	remote_control_for_sean: boolean;
	console: boolean;
	wake_retry_seconds: number;
	idle_nudge_minutes: number;
	idle_tell_minutes: number;
	throttle: boolean;
	soft_available_percent: number;
	hard_available_percent: number;
	soft_swap_percent: number;
	hard_swap_percent: number;
	low_disk_percent: number;
	high_load_per_core: number;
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
