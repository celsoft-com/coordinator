/** Profiles and the named resources they are made of, as Field Schemas shared by the bus, the Message Types that save them,
 * and the page that manages them. Each is a named record linking to others by name, never free text standing in for one:
 * a Skill Group contains Skills, an Event Handler tells the agent something when one Event happens, and a Profile includes
 * Skill Groups, Skills, and Event Handlers. A repo points at one Profile. */

import { z } from 'zod';

const NAME_RULE = 'Name it in lowercase words joined by hyphens.';
/** A profile's, skill group's, or event handler's name. */
export const PartName = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, NAME_RULE).max(40, 'Keep it to 40 characters.');
export const ProfileName = PartName;

/** The bus's events: the moments in a slot's work it sees, by name. One registry, used by the code that fires each one, the
 * Event Handlers that answer it, the record of each firing, and the page; a new event is one entry here and one firing. */
export const EVENTS = {
	agent_started: {
		label: 'Agent started', when: 'An agent starts or resumes in the repo.', how: "Its handlers are added to the agent's start prompt, after the brief.",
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
	landed: {
		label: 'Landed', when: "The agent's work reaches the default branch, before the agent ends.", how: 'Its handlers reach the agent in a bus Message, which wakes it.',
		source: 'The bus recording the landing, from land or landed.'
	}
} as const;
export type Event = keyof typeof EVENTS;
export const Event = z.enum(Object.keys(EVENTS) as [Event, ...Event[]]);

export const PART_KINDS = {
	profile: { label: 'Profile', plural: 'Profiles' },
	skill_group: { label: 'Skill group', plural: 'Skill groups' },
	handler: { label: 'Event handler', plural: 'Event handlers' },
	event: { label: 'Event', plural: 'Events' },
	skill: { label: 'Skill', plural: 'Skills' }
} as const;
export type PartKind = keyof typeof PART_KINDS;
/** The kinds the user creates, changes, and deletes; skills are the User Skills the coordinator ships, read from its skills/. */
export const EditableKind = z.enum(['profile', 'skill_group', 'handler']);
export type EditableKind = z.infer<typeof EditableKind>;

const Description = z.string().max(300, 'Keep it to 300 characters.');

/** Each resource's fields as they are changed: no defaults, so a change of some never resets the rest. */
const GROUP_FIELDS = { description: Description, skills: z.array(z.string()) };
const HANDLER_FIELDS = { description: Description, event: Event, text: z.string().max(4000) };
const PROFILE_FIELDS = {
	description: Description,
	skill_groups: z.array(PartName),
	skills: z.array(z.string()),
	/** Its event handlers, shared by name or written for it alone; those of one event are given in this order. */
	handlers: z.array(z.union([z.strictObject({ handler: PartName }), z.strictObject({ event: Event, text: z.string().max(4000) })]))
};

export const SkillGroupSchema = z.object({ name: PartName, description: Description.default(''), skills: GROUP_FIELDS.skills.default([]) });
export type SkillGroup = z.infer<typeof SkillGroupSchema>;

export const HandlerSchema = z.object({ name: PartName, description: Description.default(''), event: Event.default('agent_started'), text: HANDLER_FIELDS.text.default('') });
export type Handler = z.infer<typeof HandlerSchema>;

export const ProfileSchema = z.object({
	name: PartName,
	description: Description.default(''),
	skill_groups: PROFILE_FIELDS.skill_groups.default([]),
	skills: PROFILE_FIELDS.skills.default([]),
	handlers: PROFILE_FIELDS.handlers.default([])
});
export type Profile = z.infer<typeof ProfileSchema>;
export type ProfileHandler = Profile['handlers'][number];
/** The shared handler an entry names, or null for one written for the profile alone. */
export const sharedName = (h: ProfileHandler): string | null => ('handler' in h ? h.handler : null);

/** The core group a fresh bus starts with: the Default Skills, configured for every agent at first. */
export const CORE: SkillGroup = {
	name: 'core',
	description: 'The Default Skills: plan pages, git, GitHub, writing, and secrets.',
	skills: ['git-workflow', 'github', 'plan-page', 'secrets', 'writing-style']
};

/** The User Skills the coordinator ships, by kind: Default Skills are configured for every agent at first, Extra Skills only when chosen. */
export const UserSkillKind = z.enum(['default', 'extra']);
export type UserSkillKind = z.infer<typeof UserSkillKind>;

/** One shipped User Skill, as profiles and the page see it. */
export interface UserSkill {
	name: string;
	kind: UserSkillKind;
	description: string;
}

/** Everything stored on the bus, by name; a bus from before them gets the core group. */
export const SkillsStateSchema = z.object({
	profiles: z.record(z.string(), ProfileSchema).default({}),
	skill_groups: z.record(z.string(), SkillGroupSchema).default(() => ({ core: CORE })),
	handlers: z.record(z.string(), HandlerSchema).default({})
});
export type SkillsState = z.infer<typeof SkillsStateSchema>;

/** A change to one resource, each field checked by its own schema; its name never changes. */
export const PART_CHANGES = {
	profile: z.strictObject(PROFILE_FIELDS).partial(),
	skill_group: z.strictObject(GROUP_FIELDS).partial(),
	handler: z.strictObject(HANDLER_FIELDS).partial()
} as const;

/** What the page lists: every resource, who uses each, and the skills groups and profiles may include. */
export interface ProfilesView {
	profiles: (Profile & { used_by: string[] })[];
	skill_groups: (SkillGroup & { used_by: string[] })[];
	handlers: (Handler & { used_by: string[] })[];
	/** The User Skills the coordinator ships, by name, each with its kind and description. */
	skills: UserSkill[];
	/** The skill groups each Agent Type always loads, whatever the profile. */
	base: Record<string, string[]>;
}

/** Every skill an agent of the Agent Type loads under the profile: its type's groups, then the profile's groups and skills. */
export function loadedSkills(groups: Pick<SkillGroup, 'name' | 'skills'>[], base: string[], p: Pick<Profile, 'skill_groups' | 'skills'>): string[] {
	const fromGroups = [...base, ...p.skill_groups].flatMap((g) => groups.find((x) => x.name === g)?.skills ?? []);
	return [...new Set([...fromGroups, ...p.skills])].sort();
}

/** The Skills view's tab a kind is listed on; handlers are listed under their events. */
export const tabOf = (kind: PartKind): PartKind => (kind === 'handler' ? 'event' : kind);

/** A resource's address in the page's hash: kind and name. */
export const partHash = (kind: PartKind, name: string) => `#sk=${kind}:${encodeURIComponent(name)}`;
