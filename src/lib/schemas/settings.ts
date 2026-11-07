/** The server's settings as Field Schemas, shared by the server and the page's Settings view: each a title, what it
 * does, its category and unit, its type, its default, and its schema. The server adds what needs its disk (settings.ts). */

import { z } from 'zod';

export const CATEGORIES = {
	agents: { title: 'Agents', description: 'Where agents start and how you reach them. Each change is saved on the bus and applies at once.', icon: 'users' },
	throttle: { title: 'Throttle', description: 'When memory, disk, or load run short, new work waits and agents are closed or paused.', icon: 'activity' }
} as const;

export type Category = keyof typeof CATEGORIES;

export interface SettingField {
	label: string;
	description: string;
	category: Category;
	unit?: string;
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
		category: 'agents',
		type: 'string',
		default: '~/Development',
		schema: z.string().min(1, 'Name a folder.')
	},
	user_name: {
		label: 'Your name',
		description: "What agents call you. Left empty, it is your account's full name. Your address on the bus is always user.",
		category: 'agents',
		type: 'string',
		default: '',
		schema: z.string().max(80, 'At most 80 characters.')
	},
	agent_plugins: {
		label: 'Agent plugins',
		description:
			'Plugin folders every agent on a slot loads whole beside the coordinator\'s own, separated by commas: your Attached Skills. ' +
			'A folder may start with ~ or $COORDINATOR_ROOT. Each agent loads them when it starts or is resumed.',
		category: 'agents',
		type: 'string',
		default: '',
		schema: z.string()
	},
	console: {
		label: 'Console',
		description:
			'Keep your console running: a Claude Session in a Herdr workspace of its own that can do through the bus only ' +
			'what this page can, and nothing else. Turn on Remote Control for it in Herdr to reach it from the Claude app.',
		category: 'agents',
		type: 'boolean',
		default: true,
		schema: z.boolean()
	},
	wake_budget: {
		label: 'Wake budget',
		description: 'How many times in an hour the bus may wake one agent. Past it, the bus stops waking that agent until you message it, and tells you.',
		category: 'agents',
		unit: 'per hour',
		type: 'integer',
		default: 12,
		schema: whole(1, 120)
	},
	idle_warning_minutes: {
		label: 'Idle warning',
		description: 'An agent at rest this long with nothing asked, nothing unread, and not kept open is flagged gone quiet on this page; nothing is typed into it.',
		category: 'agents',
		unit: 'minutes',
		type: 'integer',
		default: 10,
		schema: whole(1, 1440)
	},
	throttle: {
		label: 'Throttle',
		description: 'When memory runs short, hold new work and close idle agents; when it runs out, pause working agents and bring them back once it recovers.',
		category: 'throttle',
		type: 'boolean',
		default: true,
		schema: z.boolean()
	},
	soft_available_percent: percent('Soft limit: available memory', 'Memory is short at or below this share of RAM available.', 15, '% of RAM'),
	hard_available_percent: percent('Hard limit: available memory', 'Memory is nearly out at or below this share of RAM available.', 5, '% of RAM'),
	soft_swap_percent: percent('Soft limit: swap', 'Memory is short at or above this much swap in use.', 50, '% of RAM'),
	hard_swap_percent: percent('Hard limit: swap', 'Memory is nearly out at or above this much swap in use.', 75, '% of RAM'),
	low_disk_percent: percent('Low disk', 'New work is held at or below this share of the disk free.', 10, '% free'),
	high_load_per_core: {
		label: 'High load',
		description: 'New work is held while the 1-minute load is at or above this many times the cores.',
		category: 'throttle',
		unit: 'per core',
		type: 'integer',
		default: 2,
		schema: whole(1, 100)
	}
};

function percent(label: string, description: string, value: number, unit: string): SettingField {
	return { label, description, category: 'throttle', unit, type: 'integer', default: value, schema: whole(0, 100) };
}

/** The settings as the kit's Settings reads them: a z.object of categories, each a z.object of its settings. */
export const SETTINGS_SCHEMA = z.object(
	Object.fromEntries(
		Object.entries(CATEGORIES).map(([id, c]) => [
			id,
			z
				.object(
					Object.fromEntries(
						Object.entries(SETTINGS)
							.filter(([, f]) => f.category === id)
							.map(([name, f]) => [
								name,
								f.schema.default(f.default as never).meta({ title: f.label, description: f.description, unit: f.unit, mono: f.type === 'string' })
							])
					)
				)
				.meta(c)
		])
	)
);
