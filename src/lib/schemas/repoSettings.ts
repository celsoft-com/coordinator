/** Each repo's settings as Field Schemas, shared by the server, the repo_settings Message Type, and the repo's Settings
 * view: each a label, what it does, its category, its choices, its default, and its schema. A new setting is one entry. */

import { z } from 'zod';
import { ProfileName } from './profiles';

/** How a repo takes work: push moves the default branch to the commit and pushes it; pr pushes the slot's branch and
 * opens a PR to the default branch. */
export const LandingMethod = z.enum(['push', 'pr']);
export type LandingMethod = z.infer<typeof LandingMethod>;

/** A shell command the server runs around a landing: one line, or none. */
/** A Landing Script: a .mjs file in the repo, named by its path from the repo's root. */
export const LandScript = z.string().trim().max(300).transform((v) => v || null).nullable()
	.refine((v) => v === null || (/^[\w.@+-]+(\/[\w.@+-]+)*\.mjs$/.test(v) && !v.split('/').includes('..')), "Name a .mjs file in the repo, by its path from the repo's root, such as scripts/before-landing.mjs.");
export const DURING_EVERY = { '1': 'Every minute', '2': 'Every 2 minutes', '5': 'Every 5 minutes', '15': 'Every 15 minutes' } as const;

export const REPO_CATEGORIES = {
	work: { title: 'Work', description: "How its agents' work reaches the default branch through the bus. Each change is saved on the repo and applies at once.", icon: 'box' },
	commands: { title: 'Landing scripts', description: "Scripts in this repo, each a .mjs file, the server runs with its own Node around each landing. Each is read from the repo's checkout, so only landed code runs. Each change is saved on the repo and applies to the next land.", icon: 'terminal' },
	agents: { title: 'Agents', description: "How its Agents run: the Profiles they get after base, naming the skills they load and the Event Handlers they are told. Each change applies from the next Agent's start.", icon: 'users' }
} as const;

export type RepoCategory = keyof typeof REPO_CATEGORIES;

export interface RepoSettingField {
	label: string;
	description: string;
	category: RepoCategory;
	/** The choices, value to label; null stands for none chosen yet. A setting without choices is a line of text; one whose
	 * choices the server lists, such as the profiles, has none here and gets them from the page's state. */
	options?: Record<string, string>;
	placeholder?: string;
	default: string | null | string[];
	schema: z.ZodType;
}

export const REPO_SETTINGS = {
	order: {
		label: 'Profile order',
		description: "The order its agents get the Profiles on for it, after base: the skills of each are added, and their Event Handlers told in turn. A Profile on for it but not named here comes last.",
		category: 'agents',
		default: [] as string[],
		schema: z.array(ProfileName)
	},
	defaults: {
		label: 'defaults',
		description: 'Whether its agents get the built-in defaults Profile, the Default Skills. On unless you turn it off.',
		category: 'agents',
		options: { on: 'On', off: 'Off' },
		default: 'on',
		schema: z.enum(['on', 'off'])
	},
	landing: {
		label: 'Landing Method',
		description: "Push: agents' work moves the default branch and is pushed. Pull request: it is pushed as the slot's branch and opened as a PR. Until one is chosen, land is refused.",
		category: 'work',
		options: { push: 'Push to the default branch', pr: 'Pull request' },
		default: null,
		schema: LandingMethod.nullable()
	},
	pre_land: {
		label: 'Before landing',
		description: "Runs on the slot's worktree once land's checks pass, before anything is pushed, as the default branch has the script, never the slot's branch. If it fails, nothing lands and the agent is told why, with the end of its output.",
		category: 'commands',
		default: null,
		placeholder: 'scripts/before-landing.mjs',
		schema: LandScript
	},
	during_land: {
		label: 'During landing',
		description: "Runs in the repo's checkout while a landing's PR is open, on the schedule below, until it merges or closes. The bus expects nothing of it: it never waits on it or reads its result.",
		category: 'commands',
		default: null,
		placeholder: 'scripts/during-landing.mjs',
		schema: LandScript
	},
	during_every: {
		label: 'During landing runs',
		description: 'How often During landing runs. A run never starts while the last one is still going.',
		category: 'commands',
		options: DURING_EVERY,
		default: '2',
		schema: z.enum(Object.keys(DURING_EVERY) as ['1', '2', '5', '15'])
	},
	post_land: {
		label: 'After landing',
		description: "Runs in the repo's checkout once the work is on the default branch: after the push, or when its PR merges. If it fails, the work stays landed and you and the agent are told why.",
		category: 'commands',
		default: null,
		placeholder: 'scripts/after-landing.mjs',
		schema: LandScript
	}
} satisfies Record<string, RepoSettingField>;

export type RepoSettingName = keyof typeof REPO_SETTINGS;

/** A repo's stored settings: every one present, defaults filled in, so an old record without them loads. */
export const RepoSettingsSchema = z.object(
	Object.fromEntries(Object.entries(REPO_SETTINGS).map(([name, f]) => [name, (f.schema as z.ZodType<unknown> & { default: (d: never) => z.ZodType }).default(f.default as never)])) as {
		[K in RepoSettingName]: z.ZodDefault<(typeof REPO_SETTINGS)[K]['schema']>;
	}
);
export type RepoSettings = z.infer<typeof RepoSettingsSchema>;

/** A change to some of a repo's settings, each value checked by its own schema. */
export const RepoSettingsChange = z
	.strictObject(Object.fromEntries(Object.entries(REPO_SETTINGS).map(([name, f]) => [name, f.schema.describe(f.description).optional()])) as {
		[K in RepoSettingName]: z.ZodOptional<(typeof REPO_SETTINGS)[K]['schema']>;
	})
	.refine((c) => Object.keys(c).length > 0, 'Name at least one setting.');
export type RepoSettingsChange = z.infer<typeof RepoSettingsChange>;

/** The kit's select has no empty value, so none chosen is drawn as this one. */
export const NONE = '';
const NONE_LABEL = 'Not chosen';

/** The choices of settings the server lists, such as the profiles it knows, by setting. */
export type ListedChoices = Partial<Record<RepoSettingName, Record<string, string>>>;

/** The settings as the kit's Settings reads them: a z.object of categories, each a z.object of its settings, with none
 * chosen drawn as NONE. */
export const repoSettingsSchema = (listed: ListedChoices = {}) => z.object(
	Object.fromEntries(
		Object.entries(REPO_CATEGORIES).map(([id, c]) => [
			id,
			z
				.object(
					Object.fromEntries(
						Object.entries(REPO_SETTINGS as Record<string, RepoSettingField>)
							.filter(([, f]) => f.category === id)
							.map(([name, f]) => {
								if (Array.isArray(f.default)) return [name, z.array(z.string()).default(f.default).meta({ title: f.label, description: f.description })];
								if (!f.options) return [name, z.string().default((f.default as string | null) ?? NONE).meta({ title: f.label, description: f.description, mono: true, placeholder: f.placeholder })];
								const options = { ...f.options, ...listed[name as RepoSettingName] };
								const values = [...(f.default === null ? [NONE] : []), ...Object.keys(options)] as [string, ...string[]];
								return [name, z.enum(values).default((f.default as string | null) ?? NONE).meta({ title: f.label, description: f.description, labels: { [NONE]: NONE_LABEL, ...options } })];
							})
					)
				)
				.meta(c)
		])
	)
);

/** A repo's settings as the kit's Settings shows them, by category. */
export function shownSettings(settings: Record<string, unknown>): Record<string, Record<string, unknown>> {
	const out: Record<string, Record<string, unknown>> = {};
	for (const [name, f] of Object.entries(REPO_SETTINGS as Record<string, RepoSettingField>)) (out[f.category] ??= {})[name] = settings[name] ?? NONE;
	return out;
}

/** A value from the kit's Settings as the bus stores it. */
export const storedValue = (v: unknown): unknown => (v === NONE ? null : v);

/** A setting's value as a line of text: its choice's label, or Not chosen. */
export function settingLabel(name: RepoSettingName, value: unknown): string {
	return value == null ? NONE_LABEL : ((REPO_SETTINGS[name] as RepoSettingField).options?.[String(value)] ?? String(value));
}
