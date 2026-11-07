/** The skills agents get: profiles, skill groups, and shared event handlers stored on the bus, managed by the user, and read
 * at each launch and event to give a repo's agents their skills and handlers. */

import type { AgentType } from '../agentTypes';
import type { Bus } from '../bus';
import { invalid, Refused, USER } from '../model';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import { anchor, resolve as resolveAnchored } from '../anchors';
import { attachedSkills, installedGroups, userSkills, type InstalledGroup, type SkillFolder } from '../userSkills';
import { builtInSamples } from '../brief';
import { isSelected } from '../../service-dark/lib/checklist.js';
import {
	actionVariablesError, AttachmentSchema, BASE_PROFILE, SOURCE_GROUPS, type SkillGroup, PART_CHANGES, PART_KINDS, sharedName, type Action, type EditableKind, type Event, type Profile, type ProfilesView, type SkillsState, type UserSkill, variablesError, EVERY_DEFAULT
} from '../../schemas/profiles';

const FIELD = { profile: 'profiles', handler: 'handlers', action: 'actions', attachment: 'attachments' } as const;

export type { SkillFolder };

/** A User Skill with the skill group of its source. */
export type GroupedSkill = SkillFolder & { group: string };

/** What one repo's agents get from their profiles: the User Skills to load, each event's handler texts, and its Reminders. */
export interface Resolved {
	profile: string | null;
	skills: GroupedSkill[];
	/** Every event's but turn_ended's, whose handlers are the Reminders. */
	handlers: Partial<Record<Event, string[]>>;
	reminders: Reminder[];
}

/** A turn_ended handler: its text, given after every this many of the agent's turns. */
export interface Reminder {
	text: string;
	every: number;
}


export class Skills {
	constructor(
		readonly bus: Bus,
		readonly types: Record<string, AgentType>,
		/** The User Skills the coordinator ships; a test names its own. */
		readonly shipped: () => SkillFolder[] = userSkills,
		/** The skill groups installed for Claude, by npx skills and as marketplace plugins; a test names its own. */
		readonly installed: () => InstalledGroup[] = installedGroups
	) {}

	/** Every User Skill, each in the skill group of its source: base and extra (shipped), each attached folder's, and each
	 * installed group's. A name may repeat across groups: each group reaches an agent as its own plugin. */
	known(): GroupedSkill[] {
		const a = this.bus.anchors();
		const attached = Object.values(this.bus.skills().attachments).sort(byName)
			.flatMap((at) => attachedSkills(resolveAnchored(at.path, a)).map((k) => ({ ...k, group: at.name })));
		const shipped = this.shipped().map((k) => ({ ...k, group: k.kind === 'default' ? 'base' : 'extra' }));
		const installed = this.installed().flatMap((g) => g.skills.map((k) => ({ ...k, group: g.name })));
		return [...shipped, ...attached, ...installed];
	}

	/** One skill group per source, each holding the skills that source has now. */
	groups(known = this.known()): (SkillGroup & { source: UserSkill['kind']; folder?: string; origin?: string; missing?: boolean })[] {
		const a = this.bus.anchors();
		const s = this.bus.skills();
		const members = (group: string) => known.filter((k) => k.group === group).map((k) => k.name).sort();
		const fixed = (name: keyof typeof SOURCE_GROUPS) => ({ name, description: SOURCE_GROUPS[name].description, skills: members(name), source: SOURCE_GROUPS[name].kind });
		const attached = Object.values(s.attachments).sort(byName).map((at) => ({
			name: at.name, description: at.description, skills: members(at.name), source: 'attached' as const, folder: at.path, missing: !existsSync(resolveAnchored(at.path, a))
		}));
		const installed = this.installed().map((g) => ({
			name: g.name, description: g.kind === 'npx' ? `Installed with npx skills from ${g.origin}.` : `The ${g.origin} marketplace plugin.`,
			skills: g.skills.map((k) => k.name).sort(), source: g.kind, origin: g.origin
		}));
		return [fixed('base'), fixed('extra'), ...attached, ...installed];
	}

	/** The base profile: all of the base skill group; its handlers are the built-in ones, given before any profile's. */
	baseProfile(): Profile {
		return { name: BASE_PROFILE, description: 'What every agent on a slot gets first: the Default Skills, and the coordinator\'s own handlers. Viewed here, never edited.', skills: { base: 'all' }, handlers: [] };
	}

	/** The profiles a repo's agents get after the base one, in order, those gone left out. */
	private repoProfiles(repo: string | null): string[] {
		return repo ? (this.bus.repo(repo)?.settings.profiles ?? []).filter((n) => this.bus.skills().profiles[n]) : [];
	}

	/** The skill groups each Agent Type always loads, by type. */
	base(): Record<string, string[]> {
		return Object.fromEntries(Object.values(this.types).filter((t) => t.skill_groups.length).map((t) => [t.name, t.skill_groups]));
	}

	/** Every resource with what uses it, and the skills they may include. */
	view(): ProfilesView {
		const s = this.bus.skills();
		const repos = this.bus.repos() ?? [];
		const profiles = Object.values(s.profiles).sort(byName);
		const a = this.bus.anchors();
		const known = this.known();
		const all = [this.baseProfile(), ...profiles];
		const uses = (g: string) => all.filter((p) => g in p.skills).map((p) => p.name);
		return {
			profiles: [
				{ ...this.baseProfile(), used_by: repos.map((r) => r.repo).sort(), actions: [], base: true as const },
				...profiles.map((p) => ({
					...p, used_by: repos.filter((r) => r.settings.profiles.includes(p.name)).map((r) => r.repo).sort(),
					actions: Object.values(s.actions).filter((a) => a.profile === p.name).map((a) => a.name).sort()
				}))
			],
			skill_groups: this.groups(known).map((g) => ({ ...g, used_by: uses(g.name) })),
			handlers: Object.values(s.handlers).sort(byName).map((h) => ({ ...h, used_by: profiles.filter((p) => p.handlers.some((x) => sharedName(x) === h.name)).map((p) => p.name) })),
			actions: Object.values(s.actions).sort(byName),
			skills: known.map(({ path, ...k }) => ({ ...k, folder: anchor(path, a) })),
			base: this.base(),
			builtins: builtInSamples(),
			problems: this.bus.recordProblems()
		};
	}

	/** Create a resource or change some of its fields, each checked by its schema, then every name it links to. */
	save(sender: string, kind: EditableKind, name: string, change: unknown): Record<string, unknown> {
		if (sender !== USER) throw new Refused('only user changes profiles, event handlers, actions, and attached folders');
		if (kind === 'profile' && name === BASE_PROFILE) throw new Refused('the base profile is the coordinator\'s own; it is never edited');
		const parsed = PART_CHANGES[kind].safeParse(change);
		if (!parsed.success) throw invalid(`${PART_KINDS[kind].label}: `, parsed.error);
		const s = this.bus.skills();
		const table = s[FIELD[kind]] as Record<string, Record<string, unknown>>;
		const next = { ...(table[name] ?? {}), ...parsed.data, name };
		if (kind === 'attachment') this.attachable(next);
		this.linksExist(kind, next, s);
		this.variablesKnown(kind, next);
		const saved = this.bus.changeSkills((x) => void ((x[FIELD[kind]] as Record<string, unknown>)[name] = next));
		return { kind, ...(saved[FIELD[kind]] as Record<string, Record<string, unknown>>)[name] };
	}

	/** Delete a resource nothing uses. */
	remove(sender: string, kind: EditableKind, name: string): Record<string, unknown> {
		if (sender !== USER) throw new Refused('only user deletes profiles, event handlers, and actions, or detaches a folder');
		if (kind === 'profile' && name === BASE_PROFILE) throw new Refused('the base profile is the coordinator\'s own; it is never deleted');
		const v = this.view();
		const found = ({ profile: v.profiles, handler: v.handlers, action: v.actions, attachment: v.skill_groups.filter((g) => g.source === 'attached') } as Record<EditableKind, { name: string }[]>)[kind].find((x) => x.name === name);
		if (!found) throw new Refused(`no ${PART_KINDS[kind].label.toLowerCase()} ${name}`);
		const actions = kind === 'profile' ? Object.values(this.bus.skills().actions).filter((a) => a.profile === name).map((a) => `the ${a.name} action`) : [];
		const users = [...actions, ...('used_by' in found ? (found.used_by as string[]) : [])];
		if (users.length) throw new Refused(`${name} is used by ${users.join(', ')}; take it out of those first`);
		this.bus.changeSkills((x) => void delete (x[FIELD[kind]] as Record<string, unknown>)[name]);
		return { deleted: name, kind };
	}

	/** The profiles a repo may list: ones that exist, each once; base is every repo's already. */
	checkProfiles(names: string[] | undefined): void {
		for (const name of names ?? []) {
			if (name === BASE_PROFILE) throw new Refused('every repo gets the base profile first; list only your own');
			if (!this.bus.skills().profiles[name])
				throw new Refused(`no profile ${name}; known: ${Object.keys(this.bus.skills().profiles).sort().join(', ') || 'none yet'}`);
		}
		const twice = (names ?? []).filter((n, i, all) => all.indexOf(n) !== i);
		if (twice.length) throw new Refused(`${twice[0]} is listed twice`);
	}

	/** What an agent in the repo gets: the base profile, then the repo's profiles in order, then the one an action or start adds;
	 * skills are the union, each from its own group, and a skill gone from its group is skipped. */
	resolve(repo: string | null, _type: AgentType, extra: string | null = null): Resolved {
		const s = this.bus.skills();
		const names = [...this.repoProfiles(repo), ...(extra && s.profiles[extra] ? [extra] : [])];
		const layers = [this.baseProfile(), ...names.map((n) => s.profiles[n])];
		const known = this.known();
		const picked = new Set(layers.flatMap((p) => Object.entries(p.skills).flatMap(([g, sel]) =>
			known.filter((k) => k.group === g && isSelected(sel, { id: k.name })))));
		const skills = [...picked];
		const handlers: Partial<Record<Event, string[]>> = {};
		const reminders: Reminder[] = [];
		const given = new Set<string>();
		for (const h of layers.flatMap((p) => p.handlers)) {
			const shared = sharedName(h);
			if (shared && given.has(shared)) continue;
			if (shared) given.add(shared);
			const found = shared ? s.handlers[shared] : (h as { event: Event; text: string; every?: number });
			const text = found?.text.trim();
			if (!text) continue;
			if (found.event === 'turn_ended') reminders.push({ text, every: found.every ?? EVERY_DEFAULT });
			else (handlers[found.event] ??= []).push(text);
		}
		return { profile: names[0] ?? null, skills, handlers, reminders };
	}

	/** The folders inside a folder under ~, each written from ~, for choosing one to attach; dot folders are left out. */
	folders(sender: string, given: string): { path: string; entries: { name: string; path: string; type: 'folder' }[] } {
		if (sender !== USER) throw new Refused('only user browses folders');
		const a = this.bus.anchors();
		const path = resolveAnchored(given, a);
		const home = resolveAnchored('~', a);
		if (path !== home && !path.startsWith(home + sep)) throw new Refused(`${given} is outside your home folder`);
		if (!existsSync(path)) throw new Refused(`no folder ${given}`);
		const from = (p: string) => '~' + p.slice(home.length);
		const entries = readdirSync(path, { withFileTypes: true })
			.filter((d) => !d.name.startsWith('.') && (d.isDirectory() || (d.isSymbolicLink() && isDir(join(path, d.name)))))
			.map((d) => ({ name: d.name, path: from(join(path, d.name)), type: 'folder' as const }));
		return { path: from(path), entries };
	}

	/** An attached folder's path, anchored, naming a folder that holds at least one skill. */
	private attachable(next: Record<string, unknown>): void {
		const a = this.bus.anchors();
		const given = String(next.path ?? '');
		if (!given) throw new Refused('an attached folder needs its path');
		const path = resolveAnchored(given, a);
		if (!isAbsolute(path)) throw new Refused(`${given} is not a full path; start it with / or ~`);
		if (!existsSync(path)) throw new Refused(`no folder ${given}`);
		const anchored = anchor(path, a);
		if (!AttachmentSchema.shape.path.safeParse(anchored).success) throw new Refused(`${given} is outside your home folder; attach a folder under ~`);
		if (!attachedSkills(path).length) throw new Refused(`no skill in ${given}: none of it, its folders, or its skills/ folder has a SKILL.md`);
		next.path = anchored;
	}

	/** Every variable a handler's text uses is one its event has, for a shared handler and each ad hoc one of a profile. */
	private variablesKnown(kind: EditableKind, next: Record<string, unknown>): void {
		const texts = kind === 'handler' ? [next as { event: Event; text: string }]
			: kind === 'profile' ? ((next as Profile).handlers ?? []).filter((h) => !sharedName(h)) as { event: Event; text: string }[] : [];
		const bad = texts.map((h) => variablesError(h.event ?? 'agent_started', h.text ?? '')).find(Boolean);
		if (bad) throw new Refused(bad);
	}

	/** Every group, skill, and shared handler the resource names exists; a handler of a profile is one of its event's. */
	private linksExist(kind: EditableKind, next: Record<string, unknown>, s: SkillsState): void {
		const missing = (names: string[], known: (n: string) => boolean, what: string) => {
			const bad = names.filter((n) => !known(n));
			if (bad.length) throw new Refused(`no ${what} ${bad.join(', ')}`);
		};
		const dupes = (names: string[], what: string) => {
			const seen = names.filter((n, i) => names.indexOf(n) !== i);
			if (seen.length) throw new Refused(`${what} ${[...new Set(seen)].join(', ')} named twice`);
		};
		if (kind === 'action') {
			const a = next as Partial<Action>;
			for (const field of ['label', 'view', 'task'] as const) if (!a[field]) throw new Refused(`an action needs its ${field}`);
			if (a.profile) missing([a.profile], (n) => !!s.profiles[n], 'profile');
			missing(a.repos ?? [], (r) => !!this.bus.repo(r), 'kept repo');
			dupes(a.repos ?? [], 'repo');
			const bad = actionVariablesError(a.view!, a.task!);
			if (bad) throw new Refused(bad);
		}
		if (kind === 'attachment' && (next.name as string in SOURCE_GROUPS || this.installed().some((g) => g.name === next.name)))
			throw new Refused(`a skill group named ${next.name} exists; choose another name`);
		if (kind === 'profile') {
			const p = next as Profile;
			const groups = this.groups();
			for (const [g, sel] of Object.entries(p.skills ?? {})) {
				const group = groups.find((x) => x.name === g);
				if (!group) throw new Refused(`no skill group ${g}`);
				if (Array.isArray(sel)) dupes(sel, 'skill');
			}
			const shared = (p.handlers ?? []).map(sharedName).filter((n): n is string => !!n);
			missing(shared, (n) => !!s.handlers[n], 'event handler');
			dupes(shared, 'event handler');
		}
	}
}

function byName(a: { name: string }, b: { name: string }): number {
	return a.name.localeCompare(b.name);
}

function isDir(p: string): boolean {
	try {
		return statSync(p).isDirectory();
	} catch {
		return false;
	}
}
