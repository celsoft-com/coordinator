/** Profiles and what they are made of, as Field Schemas shared by the bus, the Message Types that save them, and the page that
 * manages them: a Profile chooses from Skill Groups, holds its own Event Handlers and Actions, and says the Repos it is on for. */

import { z } from 'zod';
import { AnchoredPath } from './anchored';
import { ChecklistSelection, selectedIds } from '../service-dark/lib/checklist.js';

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
/** How the page tells the user to use them, wherever it lists them. */
export const VARIABLES_HINT = "Write any of these as {{name}} in a handler's text; each is filled in for the agent it is given to.";
const VARIABLE = /\{\{\s*([a-z_]+)\s*\}\}/g;
/** Why an action's task cannot be saved for its view: a variable the view does not have; empty when every one is known. */
export function actionVariablesError(view: keyof typeof ACTION_VIEWS, text: string): string {
	const known = Object.keys(actionVariablesOf(view));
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
	skill_group: { label: 'Skills', plural: 'Skills' },
	handler: { label: 'Event handler', plural: 'Event handlers' },
	event: { label: 'Event', plural: 'Events' },
	skill: { label: 'Skill', plural: 'Skills' },
	action: { label: 'Action', plural: 'Actions' },
	attachment: { label: 'Attached folder', plural: 'Attached folders' }
} as const;
export type PartKind = keyof typeof PART_KINDS;
/** The kinds the user creates, changes, and deletes; skills are read where they are, never edited here. */
export const EditableKind = z.enum(['profile', 'attachment']);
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
/** What a profile takes from one skill group, as the kit's Checklist gives it: all of it or none, holding as the group
 * changes, or the skills named. */
export const Selection = ChecklistSelection as z.ZodType<'all' | 'none' | string[]>;
export type Selection = 'all' | 'none' | string[];
/** Where a Profile is on: a Repo as org/repo, every Repo of an org as org/*, or every Repo as *. */
export const OnFor = z.string().regex(/^(\*|[A-Za-z0-9_.-]+\/(\*|[A-Za-z0-9_.-]+))$/, 'Name a Repo as org/repo, an org as org/*, or every Repo as *.');
/** Whether a Profile's on_for names the repo. */
export const onFor = (on: string[], repo: string) => on.some((r) => r === '*' || r === repo || r === repo.split('/')[0] + '/*');
/** What each variable an action's task may use holds, filled in from the view its button was pressed on. */
const ACTION_VARIABLES = {
	repo: "The view's repo, as org/repo.",
	slot: "The view's slot, as org/repo@track.",
	track: "The view's track.",
	issue: "The view's issue.",
	user: 'Your name.'
};
/** Every variable an action's task may use on the view, by name, with what it holds. */
export const actionVariablesOf = (view: keyof typeof ACTION_VIEWS): Record<string, string> =>
	Object.fromEntries(ACTION_VIEWS[view].variables.map((n) => [n, ACTION_VARIABLES[n]]));
/** How the page tells the user to use them. */
export const ACTION_VARIABLES_HINT = "Write any of these as {{name}} in an action's task; each is filled in from the view its button was pressed on.";
/** The views an action's button shows on, and the variables its task may use there. */
export const ACTION_VIEWS = {
	repo: { label: 'The repo view', variables: ['repo', 'user'] },
	slot: { label: 'The slot view', variables: ['repo', 'slot', 'track', 'user'] },
	issue: { label: 'The issue view', variables: ['repo', 'issue', 'user'] }
} as const;

export const SkillGroupSchema = z.object({ name: PartName, description: Description.default(''), skills: GROUP_FIELDS.skills.default([]) });
export type SkillGroup = z.infer<typeof SkillGroupSchema>;

/** The core group as a bus stored it before every source of skills became a built-in group; only upgrades read it. */
export const CORE: SkillGroup = {
	name: 'core',
	description: 'The Default Skills: plan pages, git, GitHub, writing, and secrets.',
	skills: ['git-workflow', 'github', 'plan-page', 'secrets', 'writing-style']
};

/** The User Skills, by where they come from: Default Skills and Extra Skills are shipped, Attached Skills are in folders the
 * user attached, and the rest are installed for Claude, by npx skills or as marketplace plugins. Each source is a skill group. */
export const UserSkillKind = z.enum(['default', 'extra', 'attached', 'npx', 'plugin']);
export type UserSkillKind = z.infer<typeof UserSkillKind>;

/** The built-in groups, one per source of skills, each holding every skill that source has now and never edited: the Default
 * Skills (core, which the free Agent Type always loads), the Extra Skills, the Available Skills, and one per attached folder,
 * named for it. A profile names them like any group the user makes. */
export const SOURCE_GROUPS = {
	base: { kind: 'default', description: 'The Default Skills the coordinator ships: plan pages, git, GitHub, writing, and secrets. The base profile takes all of it.' },
	extra: { kind: 'extra', description: 'The Extra Skills the coordinator ships as a bonus.' }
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
	/** The skill group of its source: base, extra, an attached folder's name, or an installed group's. */
	group: string;
}

/** The record files the Home keeps, by name: the attached folders. */
export const SkillsStateSchema = z.object({
	attachments: z.record(z.string(), z.lazy(() => AttachmentSchema)).default({})
});
export type SkillsState = z.infer<typeof SkillsStateSchema>;

/** How to write what an agent is told, an Action's task or an Event Handler's text: no length is enforced, so this is the rule. */
export const WRITING_RULE =
	"A task is the agent's first prompt, read beside its brief: the goal, numbered steps with the commands that matter, then what done looks like; " +
	'a page at most, with know-how used again in a skill the profile chooses. A handler is said at every firing of its event, and a reminder every few ' +
	'turns, so keep each to a few lines. No length is enforced; long text dilutes what matters.';

/** An Event Handler of a Profile: what its agents are told at one Event, a file of its own in the Profile's handlers/. */
export const ProfileHandlerSchema = z.object({ name: PartName, event: Event, text: z.string(), every: Every.optional() });
export type ProfileHandler = z.infer<typeof ProfileHandlerSchema>;

/** An Action of a Profile: a button on a view of the Repos its Profile is on for; pressed, it starts an agent told its task,
 * with its Profile on top. A file of its own in the Profile's actions/. */
export const ProfileActionSchema = z.object({
	name: PartName,
	description: Description.default(''),
	label: z.string().trim().min(1, 'Name the button.').max(24, 'Keep it to 24 characters.'),
	view: z.enum(['repo', 'slot', 'issue']),
	task: z.string().trim().min(1, 'Say what the agent is to do.')
});
export type ProfileAction = z.infer<typeof ProfileActionSchema>;

/** A Profile: from each skill group all of it or some skills, the Repos it is on for, and its own Event Handlers and Actions.
 * Kept as a folder in a Repo's .coord_repo/profiles/, or built in. */
export const ProfileSchema = z.object({
	name: PartName,
	description: Description.default(''),
	skills: z.record(PartName, Selection).default({}),
	on_for: z.array(OnFor).default([]),
	handlers: z.array(ProfileHandlerSchema).default([]),
	actions: z.array(ProfileActionSchema).default([])
});
export type Profile = z.infer<typeof ProfileSchema>;

/** An attached folder: one skill, or a folder of them, used In Place; its path is anchored when saved. */
const ATTACHMENT_FIELDS = { description: Description, path: z.string().trim().min(1, 'Name the folder.') };
export const AttachmentSchema = z.object({ name: PartName, description: Description.default(''), path: AnchoredPath });
export type Attachment = z.infer<typeof AttachmentSchema>;

/** A change to one resource, each field checked by its own schema; its name never changes. */
export const PART_CHANGES = {
	profile: z.strictObject({ description: Description, skills: z.record(PartName, Selection), on_for: z.array(OnFor), handlers: z.array(ProfileHandlerSchema), actions: z.array(ProfileActionSchema) }).partial(),
	attachment: z.strictObject(ATTACHMENT_FIELDS).partial()
} as const;

/** How a change to a Profile is saved: never (built in), at once (its Repo's git ignores .coord_repo/), or by a landing in its Repo. */
export type ProfileSave = 'never' | 'at_once' | 'lands';

/** A Profile as the page and the bus see it: where it is kept, how a change to it is saved, and the Repos it is on for. */
export interface KeptProfile extends Profile {
	/** The Repo it is kept in and its folder there; none for a built-in or one waiting to be moved into a Repo. */
	kept: { repo?: string; folder: string; save: ProfileSave };
	/** base: what every agent needs to work with the coordinator, on for every Repo first, never turned off. */
	base?: true;
	/** defaults: built in and read-only like base, on for every Repo but those in off_for. */
	defaults?: true;
	off_for?: string[];
	/** From before Profiles were kept in Repos: in effect until moved into a Repo the user picks. */
	moving?: true;
	/** A saved change on its way to its Repo's default branch. */
	landing?: { text: string; link?: string };
	/** The kept Repos it is on for. */
	used_by: string[];
	/** A hash of its files as read, sent back with a change so a save over a newer version is refused. */
	hash?: string;
}

/** What the page lists: every Profile, the skill groups they choose from, and what could not be read. */
export interface ProfilesView {
	/** base, then defaults, then every other Profile by name. */
	profiles: KeptProfile[];
	/** One skill group per source of skills, each holding what its source has now: its kind, and an attached folder's path and
	 * whether it is gone; used_by names the profiles that take from it. */
	skill_groups: (SkillGroup & { used_by: string[]; source: UserSkillKind; folder?: string; origin?: string; missing?: boolean })[];
	/** Every User Skill, each with its kind, group, description, and folder; names repeat across groups. */
	skills: UserSkill[];
	/** The coordinator's own handlers, given before any profile's at their event, shown with sample facts. */
	builtins: BuiltIn[];
	/** Files that could not be read, and Profiles skipped, each until fixed. */
	problems: RecordProblem[];
}

/** The Actions a Repo's views show, from every Profile on for it, each with the Profile that holds it; optionally of one view. */
export function actionsFor(profiles: KeptProfile[], repo: string, view?: ProfileAction['view']): (ProfileAction & { profile: string })[] {
	return profiles.filter((p) => !p.base && (p.defaults ? !p.off_for?.includes(repo) : onFor(p.on_for, repo)))
		.flatMap((p) => p.actions.filter((a) => !view || a.view === view).map((a) => ({ ...a, profile: p.name })));
}

/** The Profiles an agent in the Repo gets, in order: base, defaults unless the Repo turns it off, then each on for it, those the
 * Repo orders first in its order, the rest by name. */
export function profilesFor<P extends KeptProfile>(profiles: P[], repo: string, settings: { order: string[]; defaults: 'on' | 'off' }): P[] {
	const rank = (p: P) => (settings.order.includes(p.name) ? settings.order.indexOf(p.name) : settings.order.length);
	const on = profiles.filter((p) => !p.base && !p.defaults && onFor(p.on_for, repo)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
	return [...profiles.filter((p) => p.base), ...(settings.defaults === 'off' ? [] : profiles.filter((p) => p.defaults)), ...on];
}

/** A Profile's address in the page's hash. */
export const profileHash = (name: string) => '#pf=' + encodeURIComponent(name);

/** A file that could not be read, or a Profile skipped, by its path, and why. */
export interface RecordProblem {
	file: string;
	detail: string;
}

/** The Profile every agent gets first, never turned off, and the one of the Default Skills, on unless a Repo turns it off;
 * both built in, never edited. */
export const BASE_PROFILE = 'base';
export const DEFAULTS_PROFILE = 'defaults';
export const BUILT_IN_PROFILES: readonly string[] = [BASE_PROFILE, DEFAULTS_PROFILE];

/** Every skill the profiles give, each as group:skill, the name the agent sees it by: each skill group is its own plugin. */
export function loadedSkills(groups: Pick<SkillGroup, 'name' | 'skills'>[], profiles: Pick<Profile, 'skills'>[]): string[] {
	return [...new Set(profiles.flatMap((p) => Object.entries(p.skills).flatMap(([g, sel]) => {
		const has = groups.find((x) => x.name === g)?.skills ?? [];
		return selectedIds(sel, has.map((id) => ({ id }))).map((k) => `${g}:${k}`);
	})))].sort();
}

/** The Skills view's tab a kind is listed on; handlers are listed under their events. */
export const tabOf = (kind: PartKind): PartKind => (kind === 'handler' ? 'event' : kind === 'attachment' ? 'skill_group' : kind);

/** A resource's address in the page's hash: kind and name. */
export const partHash = (kind: PartKind, name: string) => `#sk=${kind}:${encodeURIComponent(name)}`;
