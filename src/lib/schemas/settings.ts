/** The server's settings as Field Schemas, shared by the server and the page's Settings dialog: each a title, what it
 * does, its type, its default, and its schema. The server adds what needs its disk (settings.ts). */

import { z } from 'zod';

export interface SettingField {
	label: string;
	description: string;
	type: 'string' | 'boolean' | 'integer';
	default: string | boolean | number;
	schema: z.ZodType;
}

/** A whole number from min to max. */
function whole(min: number, max: number): z.ZodType {
	return z.number({ error: 'A whole number.' }).int('A whole number.').min(min, `At least ${min}.`).max(max, `At most ${max}.`);
}

export const SETTINGS: Record<string, SettingField> = {
	development_root: {
		label: 'Development folder',
		description: "Agents start in the git clones under its repos folder, one per org/repo, as the git-workflow skill lays them out.",
		type: 'string',
		default: '~/Development',
		schema: z.string().min(1, 'Name a folder.')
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
		schema: whole(5, 3600)
	},
	idle_warning_minutes: {
		label: 'Idle warning (minutes)',
		description: 'An agent at rest this long with nothing asked, nothing unread, and not kept open is flagged gone quiet on this page; nothing is typed into it.',
		type: 'integer',
		default: 10,
		schema: whole(1, 1440)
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
		schema: whole(1, 100)
	}
};

function percent(label: string, description: string, value: number): SettingField {
	return { label, description, type: 'integer', default: value, schema: whole(0, 100) };
}
