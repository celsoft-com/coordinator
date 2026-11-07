/** Profiles and the named resources they are made of, as Field Schemas shared by the bus, the Message Types that save them,
 * and the page that manages them. Each is a named record linking to others by name, never free text standing in for one:
 * a Skill Group contains Skills, an Event Handler tells the agent something when one Event happens, and a Profile includes
 * Skill Groups, Skills, and Event Handlers. A repo points at one Profile. */

import { z } from 'zod';
import { AnchoredPath } from './anchored';

const NAME_RULE = 'Name it in lowercase words joined by hyphens.';
/** A profile's, skill group's, or event handler's name. */
export const PartName = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, NAME_RULE).max(40, 'Keep it to 40 characters.');
export const ProfileName = PartName;

/** The bus's events: the moments in a slot's work it sees, by name. One registry, used by the code that fires each one, the
 * Event Handlers that answer it, the record of each firing, and the page; a new event is one entry here and one firing. */
export const EVENTS = {
	agent_started: {
		label: 'Agent started', when: 'An agent starts or resumes in the repo.', how: "Its handlers are added to the agent's start prompt, after who and where it is.",
		source: 'The launch, building the start prompt.'
	},
	plan_approved: {
		label: 'Plan approved', when: 'The agent records that the user approved its plan, before it builds.', how: 'Its handlers reach the agent in a bus Message, which wakes it.',
		source: 'issue_plan with approved: true, from the issue\'s holder.'
	},
	land_refused: {
		label: 'Land refused', when: "The bus refuses the agent's land, or the landing fails.", how: 'Its handlers reach the agent in a bus Message, which wakes it.',
		source: 'A Landing ending refused or failed.'
	},
	pr_feedback: {
		label: 'PR feedback', when: "The agent's PR gets a review, a comment, a failed check, or a conflict.", how: 'Its handlers reach the agent in a bus Message, which wakes it.',
		source: 'The PR watcher, telling the slot what changed.'
	},
	lead_given: {
		label: 'Lead given', when: "The user gives the agent's slot a lead.", how: 'Its handlers follow the handover, in a bus Message to the agent.',
		source: 'The lead Message Type, or a follower brought up under a lead.'
	},
	lead_cleared: {
		label: 'Lead cleared', when: "The user clears the agent's lead.", how: 'Its handlers follow the release, in a bus Message to the agent.',
		source: 'The lead Message Type with no lead.'
	},
	follower_added: {
		label: 'Follower added', when: "The agent's slot becomes the lead of another.", how: 'Its handlers follow the briefing, in a bus Message to the agent.',
		source: 'The lead Message Type, or a follower brought up under it.'
	},
	follower_removed: {
		label: 'Follower removed', when: "The user clears the lead of one of the agent's followers.", how: 'Its handlers follow the notice, in a bus Message to the agent.',
		source: 'The lead Message Type with no lead.'
	},
	turn_ended: {
		label: 'Turn ended', when: 'The agent finishes a turn and comes to rest; each handler of it, a Reminder, is given every so many turns, as it says.',
		how: 'Its handlers come in a quiet bus Message that never wakes the agent; it hears of it on its next turn, and no other is given while one waits.',
		source: 'The tracker, seeing the agent come to rest in Herdr.'
	},
	landed: {
		label: 'Landed', when: "The agent's work reaches the default branch, before the agent ends.", how: 'Its handlers reach the agent in a bus Message, which wakes it.',
		source: 'The bus recording the landing, from land or landed.'
	}
} as const;
export type Event = keyof typeof EVENTS;
export const Event = z.enum(Object.keys(EVENTS) as [Event, ...Event[]]);

/** The variables a handler's text may use, written {{name}}, each filled in for the agent it is given to: these at every event, */
const COMMON_VARIABLES = {
	repo: "The agent's repo, as org/repo.",
	track: "The agent's track.",
	slot: "The agent's slot, as org/repo@track.",
	worktree: "The folder the agent works in.",
	user: 'Your name.'
};
/** and these at their own events. */
const EVENT_VARIABLES: Partial<Record<Event, Record<string, string>>> = {
	plan_approved: { issue: 'The issue whose plan was approved.' },
	land_refused: { issue: 'The issue the landing was for.' },
	pr_feedback: { issue: 'The issue the PR is for.' },
	landed: { issue: 'The issue the work landed for.' },
	lead_given: { lead: "The agent's new lead, a slot." },
	lead_cleared: { lead: 'The slot that led the agent.' },
	follower_added: { follower: "The agent's new follower, a slot." },
	follower_removed: { follower: 'The slot that followed the agent.' },
	turn_ended: { turns: 'How many turns the agent has finished.' }
};
/** Every variable a handler of the event may use, by name, with what it holds. */
export const variablesOf = (event: Event): Record<string, string> => ({ ...COMMON_VARIABLES, ...EVENT_VARIABLES[event] });
const VARIABLE = /\{\{\s*([a-z_]+)\s*\}\}/g;
/** Why an action's task cannot be saved for its view: a variable the view does not have; empty when every one is known. */
export function actionVariablesError(view: keyof typeof ACTION_VIEWS, text: string): string {
	const known: readonly string[] = ACTION_VIEWS[view].variables;
	const bad = [...new Set([...text.matchAll(VARIABLE)].map((m) => m[1]).filter((n) => !known.includes(n)))];
	return bad.length ? `the ${view} view has no variable ${bad.map((n) => `{{${n}}}`).join(', ')}; it has ${known.map((n) => `{{${n}}}`).join(', ')}.` : '';
}
/** Why a handler's text cannot be saved for the event: a variable it does not have; empty when every one is known. */
export function variablesError(event: Event, text: string): string {
	const known = variablesOf(event);
	const bad = [...new Set([...text.matchAll(VARIABLE)].map((m) => m[1]).filter((n) => !(n in known)))];
	return bad.length ? `${event} has no variable ${bad.map((n) => `{{${n}}}`).join(', ')}; it has ${Object.keys(known).map((n) => `{{${n}}}`).join(', ')}.` : '';
}
/** The text with each variable filled in; one with no value is left as written. */
export const fill = (text: string, values: Record<string, string>): string =>
	text.replace(VARIABLE, (whole, name: string) => values[name] ?? whole);

export const PART_KINDS = {
	profile: { label: 'Profile', plural: 'Profiles' },
	skill_group: { label: 'Skill group', plural: 'Skill groups' },
	handler: { label: 'Event handler', plural: 'Event handlers' },
	event: { label: 'Event', plural: 'Events' },
	skill: { label: 'Skill', plural: 'Skills' },
	action: { label: 'Action', plural: 'Actions' },
	attachment: { label: 'Attached folder', plural: 'Attached folders' }
} as const;
export type PartKind = keyof typeof PART_KINDS;
/** The kinds the user creates, changes, and deletes; skills are read where they are, never edited here. */
export const EditableKind = z.enum(['profile', 'handler', 'action', 'attachment']);
export type EditableKind = z.infer<typeof EditableKind>;

const Description = z.string().max(300, 'Keep it to 300 characters.');

/** Each resource's fields as they are changed: no defaults, so a change of some never resets the rest. */
const GROUP_FIELDS = { description: Description, skills: z.array(z.string()) };
/** How many turns between a Reminder's givings: a turn_ended handler is given after every this many of the agent's turns. */
export const Every = z.number({ error: 'Say how many turns.' }).int('Say a whole number of turns.').min(1, 'At least every turn.').max(100, 'At most every 100 turns.');
export const EVERY_DEFAULT = 10;
/** A Reminder's cadence in words, or null for a handler of any other event. */
export const everyText = (event: string, every: number | undefined): string | null =>
	event !== 'turn_ended' ? null : (every ?? EVERY_DEFAULT) === 1 ? 'Every turn' : `Every ${every ?? EVERY_DEFAULT} turns`;
const HANDLER_FIELDS = { description: Description, event: Event, text: z.string().max(4000), every: Every };
/** What a profile takes from one skill group: all of it, read live, or the skills named. */
export const Selection = z.union([z.literal('*'), z.array(z.string()).min(1, 'Name at least one skill, or take all of it.')]);
export type Selection = z.infer<typeof Selection>;
const PROFILE_FIELDS = {
	description: Description,
	/** Per skill group, all of it or the skills named from it. */
	skills: z.record(PartName, Selection),
	/** Its event handlers, shared by name or written for it alone; those of one event are given in this order. */
	handlers: z.array(z.union([z.strictObject({ handler: PartName }), z.strictObject({ event: Event, text: z.string().max(4000), every: Every.optional() })]))
};

/** The views an action's button shows on, and the variables its task may use there. */
export const ACTION_VIEWS = {
	repo: { label: 'The repo view', variables: ['repo', 'user'] },
	slot: { label: 'The slot view', variables: ['repo', 'slot', 'track', 'user'] },
	issue: { label: 'The issue view', variables: ['repo', 'issue', 'user'] }
} as const;

export const SkillGroupSchema = z.object({ name: PartName, description: Description.default(''), skills: GROUP_FIELDS.skills.default([]) });
export type SkillGroup = z.infer<typeof SkillGroupSchema>;

export const HandlerSchema = z.object({ name: PartName, description: Description.default(''), event: Event.default('agent_started'), text: HANDLER_FIELDS.text.default(''), every: Every.optional() });
export type Handler = z.infer<typeof HandlerSchema>;

export const ProfileSchema = z.object({
	name: PartName,
	description: Description.default(''),
	skills: PROFILE_FIELDS.skills.default({}),
	handlers: PROFILE_FIELDS.handlers.default([])
});
export type Profile = z.infer<typeof ProfileSchema>;
export type ProfileHandler = Profile['handlers'][number];
/** The shared handler an entry names, or null for one written for the profile alone. */
export const sharedName = (h: ProfileHandler): string | null => ('handler' in h ? h.handler : null);

/** The core group as a bus stored it before every source of skills became a built-in group; only upgrades read it. */
export const CORE: SkillGroup = {
	name: 'core',
	description: 'The Default Skills: plan pages, git, GitHub, writing, and secrets.',
	skills: ['git-workflow', 'github', 'plan-page', 'secrets', 'writing-style']
};

/** The User Skills, by kind: Default Skills are shipped and configured for every agent at first, Extra Skills are shipped and
 * used only when chosen, Attached Skills are in folders the user attached, and Available Skills are the ones Claude has in
 * ~/.claude/skills; the last two are used only when chosen. When two share a name, the first in this order is used. */
export const UserSkillKind = z.enum(['default', 'extra', 'attached', 'available']);
export type UserSkillKind = z.infer<typeof UserSkillKind>;

/** The built-in groups, one per source of skills, each holding every skill that source has now and never edited: the Default
 * Skills (core, which the free Agent Type always loads), the Extra Skills, the Available Skills, and one per attached folder,
 * named for it. A profile names them like any group the user makes. */
export const SOURCE_GROUPS = {
	base: { kind: 'default', description: 'The Default Skills the coordinator ships: plan pages, git, GitHub, writing, and secrets. The base profile takes all of it.' },
	extra: { kind: 'extra', description: 'The Extra Skills the coordinator ships as a bonus.' },
	available: { kind: 'available', description: 'The skills Claude has in ~/.claude/skills, where npx skills installs them.' }
} as const satisfies Record<string, { kind: UserSkillKind; description: string }>;

/** A built-in handler: the coordinator's own words at an event, given to every agent before any profile's, never edited or removed. */
export interface BuiltIn {
	name: string;
	event: Event;
	description: string;
	/** Given only to an agent on a slot, not the console. */
	on_slot: boolean;
	/** Its words, written for sample facts in angle brackets. */
	text: string;
}

/** One User Skill, as profiles and the page see it. */
export interface UserSkill {
	name: string;
	kind: UserSkillKind;
	description: string;
	/** Its folder, as an Anchored Path where it lives under one. */
	folder: string;
	/** The built-in group of its source: core, extra, available, or its attached folder's name. */
	group: string;
	/** The attached folder it is in, for an Attached Skill. */
	attachment?: string;
	/** The kind of the skill of the same name that is used instead of this one. */
	shadowed_by?: UserSkillKind;
}

/** Everything stored on the bus, by name; a bus from before them gets the core group. */
export const SkillsStateSchema = z.object({
	profiles: z.record(z.string(), ProfileSchema).default({}),
	skill_groups: z.record(z.string(), SkillGroupSchema).default({}),
	handlers: z.record(z.string(), HandlerSchema).default({}),
	actions: z.record(z.string(), z.lazy(() => ActionSchema)).default({}),
	attachments: z.record(z.string(), z.lazy(() => AttachmentSchema)).default({})
});
export type SkillsState = z.infer<typeof SkillsStateSchema>;

/** An action: a button on a view of the repos it is turned on for; pressed, it starts an agent told its task, with its
 * profile on top of the repo's. */
const ACTION_FIELDS = {
	description: Description,
	label: z.string().trim().min(1, 'Name the button.').max(24, 'Keep it to 24 characters.'),
	view: z.enum(['repo', 'slot', 'issue']),
	task: z.string().trim().min(1, 'Say what the agent is to do.').max(2000),
	profile: PartName.nullable(),
	repos: z.array(z.string())
};
export const ActionSchema = z.object({
	name: PartName, description: Description.default(''), label: ACTION_FIELDS.label, view: ACTION_FIELDS.view, task: ACTION_FIELDS.task,
	profile: ACTION_FIELDS.profile.default(null), repos: ACTION_FIELDS.repos.default([])
});
export type Action = z.infer<typeof ActionSchema>;

/** An attached folder: one skill, or a folder of them, used In Place; its path is anchored when saved. */
const ATTACHMENT_FIELDS = { description: Description, path: z.string().trim().min(1, 'Name the folder.') };
export const AttachmentSchema = z.object({ name: PartName, description: Description.default(''), path: AnchoredPath });
export type Attachment = z.infer<typeof AttachmentSchema>;

/** A change to one resource, each field checked by its own schema; its name never changes. */
export const PART_CHANGES = {
	profile: z.strictObject(PROFILE_FIELDS).partial(),
	handler: z.strictObject(HANDLER_FIELDS).partial(),
	action: z.strictObject(ACTION_FIELDS).partial(),
	attachment: z.strictObject(ATTACHMENT_FIELDS).partial()
} as const;

/** What the page lists: every resource, who uses each, and the skills groups and profiles may include. */
export interface ProfilesView {
	/** The base profile first, which every agent on a slot gets and nothing edits, then each of the user's with the repos that
	 * list it, and the actions that add it. */
	profiles: (Profile & { used_by: string[]; actions: string[]; base?: true })[];
	/** One skill group per source of skills, each holding what its source has now: its kind, and an attached folder's path and
	 * whether it is gone; used_by names the profiles that take from it. */
	skill_groups: (SkillGroup & { used_by: string[]; source: UserSkillKind; folder?: string; missing?: boolean })[];
	handlers: (Handler & { used_by: string[] })[];
	actions: Action[];
	/** Every User Skill, each with its kind, description, and folder; one shadowed by another of its name is listed too. */
	skills: UserSkill[];
	/** The skill groups each Agent Type always loads, whatever the profile. */
	base: Record<string, string[]>;
	/** The coordinator's own handlers, given before any profile's at their event, shown with sample facts. */
	builtins: BuiltIn[];
	/** The Home's record files that could not be read, each skipped until fixed. */
	problems: RecordProblem[];
}

/** A record file in the Home that could not be read, by its path in the Home, and why. */
export interface RecordProblem {
	file: string;
	detail: string;
}

/** The profile everyone gets: first, for every agent on a slot, viewed and never edited. */
export const BASE_PROFILE = 'base';

/** Every skill the profiles give, each as group:skill, the name the agent sees it by: each skill group is its own plugin. */
export function loadedSkills(groups: Pick<SkillGroup, 'name' | 'skills'>[], profiles: Pick<Profile, 'skills'>[]): string[] {
	return [...new Set(profiles.flatMap((p) => Object.entries(p.skills).flatMap(([g, sel]) => {
		const has = groups.find((x) => x.name === g)?.skills ?? [];
		return (sel === '*' ? has : sel.filter((k) => has.includes(k))).map((k) => `${g}:${k}`);
	})))].sort();
}

/** The Skills view's tab a kind is listed on; handlers are listed under their events. */
export const tabOf = (kind: PartKind): PartKind => (kind === 'handler' ? 'event' : kind === 'attachment' ? 'skill_group' : kind);

/** A resource's address in the page's hash: kind and name. */
export const partHash = (kind: PartKind, name: string) => `#sk=${kind}:${encodeURIComponent(name)}`;
