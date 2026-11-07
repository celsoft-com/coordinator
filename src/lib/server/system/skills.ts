/** The skills agents get: profiles, skill groups, and shared event handlers stored on the bus, managed by the user, and read
 * at each launch and event to give a repo's agents their skills and handlers. */

import type { AgentType } from '../agentTypes';
import type { Bus } from '../bus';
import { invalid, Refused, USER } from '../model';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { anchor, resolve as resolveAnchored } from '../anchors';
import { attachedSkills, availableSkills, userSkills, type SkillFolder } from '../userSkills';
import { builtInSamples } from '../brief';
import {
	actionVariablesError, AttachmentSchema, loadedSkills, SOURCE_GROUPS, type SkillGroup, PART_CHANGES, PART_KINDS, sharedName, type Action, type EditableKind, type Event, type Profile, type ProfilesView, type SkillsState, type UserSkill, variablesError, EVERY_DEFAULT
} from '../../schemas/profiles';

const FIELD = { profile: 'profiles', skill_group: 'skill_groups', handler: 'handlers', action: 'actions', attachment: 'attachments' } as const;

export type { SkillFolder };

/** What one repo's agents get from its profile: the User Skills to load, each event's handler texts, and its Reminders. */
export interface Resolved {
	profile: string | null;
	skills: SkillFolder[];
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
		/** The skills Claude has in ~/.claude/skills; a test names its own. */
		readonly available: () => SkillFolder[] = availableSkills
	) {}

	/** Every User Skill, in the order a name is claimed: shipped, then each attached folder's, then Available; one whose
	 * folder is already listed is left out, and one whose name is taken is listed shadowed, never used. */
	known(): (SkillFolder & { shadowed_by?: UserSkill['kind'] })[] {
		const a = this.bus.anchors();
		const attached = Object.values(this.bus.skills().attachments).sort(byName)
			.flatMap((at) => attachedSkills(resolveAnchored(at.path, a)).map((k) => ({ ...k, attachment: at.name })));
		const seen = new Set<string>();
		const named = new Map<string, UserSkill['kind']>();
		const out: (SkillFolder & { shadowed_by?: UserSkill['kind'] })[] = [];
		for (const k of [...this.shipped(), ...attached, ...this.available()]) {
			const real = existsSync(k.path) ? realpathSync(k.path) : k.path;
			if (seen.has(real)) continue;
			seen.add(real);
			const taken = named.get(k.name);
			if (taken) out.push({ ...k, shadowed_by: taken });
			else (named.set(k.name, k.kind), out.push(k));
		}
		return out;
	}

	/** The User Skills an agent may be given: every known one not shadowed. */
	usable(): SkillFolder[] {
		return this.known().filter((k) => !k.shadowed_by);
	}

	/** The built-in group a skill's source makes: core, extra, available, or its attached folder's name. */
	private static groupOf(k: { kind: UserSkill['kind']; attachment?: string }): string {
		return k.kind === 'default' ? 'core' : k.kind === 'attached' ? k.attachment! : k.kind;
	}

	/** One built-in group per source, each holding the skills of that source an agent may be given, then the user's own. */
	groups(known = this.known()): (SkillGroup & { source?: UserSkill['kind']; folder?: string; missing?: boolean })[] {
		const a = this.bus.anchors();
		const s = this.bus.skills();
		const members = (group: string) => known.filter((k) => !k.shadowed_by && Skills.groupOf(k) === group).map((k) => k.name).sort();
		const fixed = (name: keyof typeof SOURCE_GROUPS) => ({ name, description: SOURCE_GROUPS[name].description, skills: members(name), source: SOURCE_GROUPS[name].kind });
		const attached = Object.values(s.attachments).sort(byName).map((at) => ({
			name: at.name, description: at.description, skills: members(at.name), source: 'attached' as const, folder: at.path, missing: !existsSync(resolveAnchored(at.path, a))
		}));
		return [fixed('core'), fixed('extra'), ...attached, fixed('available'), ...Object.values(s.skill_groups).sort(byName)];
	}

	/** Whether a group name is a built-in one: a source's, or an attached folder's. */
	private builtIn(name: string): boolean {
		return name in SOURCE_GROUPS || name in this.bus.skills().attachments;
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
		const uses = (g: string) => [...profiles.filter((p) => p.skill_groups.includes(g)).map((p) => p.name)];
		return {
			profiles: profiles.map((p) => ({
				...p, used_by: repos.filter((r) => r.settings.profile === p.name).map((r) => r.repo).sort(),
				actions: Object.values(s.actions).filter((a) => a.profile === p.name).map((a) => a.name).sort()
			})),
			skill_groups: this.groups(known).map((g) => ({ ...g, used_by: uses(g.name) })),
			handlers: Object.values(s.handlers).sort(byName).map((h) => ({ ...h, used_by: profiles.filter((p) => p.handlers.some((x) => sharedName(x) === h.name)).map((p) => p.name) })),
			actions: Object.values(s.actions).sort(byName),
			skills: known.map(({ path, ...k }) => ({ ...k, folder: anchor(path, a), group: Skills.groupOf(k) })),
			base: this.base(),
			builtins: builtInSamples(),
			problems: this.bus.recordProblems()
		};
	}

	/** Create a resource or change some of its fields, each checked by its schema, then every name it links to. */
	save(sender: string, kind: EditableKind, name: string, change: unknown): Record<string, unknown> {
		if (sender !== USER) throw new Refused('only user changes profiles, skill groups, event handlers, and actions');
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
		if (sender !== USER) throw new Refused('only user deletes profiles, skill groups, event handlers, and actions');
		const v = this.view();
		const own = v.skill_groups.filter((g) => !g.source);
		const found = ({ profile: v.profiles, skill_group: own, handler: v.handlers, action: v.actions, attachment: v.skill_groups.filter((g) => g.source === 'attached') } as Record<EditableKind, { name: string }[]>)[kind].find((x) => x.name === name);
		if (!found) throw new Refused(kind === 'skill_group' && this.builtIn(name) ? `${name} is a built-in group, made from its source; it is never deleted` : `no ${PART_KINDS[kind].label.toLowerCase()} ${name}`);
		const actions = kind === 'profile' ? Object.values(this.bus.skills().actions).filter((a) => a.profile === name).map((a) => `the ${a.name} action`) : [];
		const attached = kind === 'attachment' ? (found as unknown as { skills: string[] }).skills : [];
		const naming = attached.length ? own.filter((g) => g.skills.some((k) => attached.includes(k))).map((g) => `the ${g.name} skill group`) : [];
		const types = kind === 'skill_group' || kind === 'attachment' ? Object.entries(v.base).filter(([, gs]) => gs.includes(name)).map(([t]) => `the ${t} Agent Type`) : [];
		const users = [...naming, ...types, ...actions, ...('used_by' in found ? (found.used_by as string[]) : [])];
		if (users.length) throw new Refused(`${name} is used by ${users.join(', ')}; take it out of those first`);
		this.bus.changeSkills((x) => void delete (x[FIELD[kind]] as Record<string, unknown>)[name]);
		return { deleted: name, kind };
	}

	/** A profile name a repo may point at: one that exists, or none. */
	checkProfile(name: string | null | undefined): void {
		if (name && !this.bus.skills().profiles[name])
			throw new Refused(`no profile ${name}; known: ${Object.keys(this.bus.skills().profiles).sort().join(', ') || 'none yet'}`);
	}

	/** What an agent of the type in the repo gets: with no profile (or one gone), the Default Skills and no handlers; skills no
	 * longer shipped are skipped. */
	resolve(repo: string | null, type: AgentType, extra: string | null = null): Resolved {
		const name = repo ? (this.bus.repo(repo)?.settings.profile ?? null) : null;
		const s = this.bus.skills();
		const layers = [name, extra].map((n) => (n ? s.profiles[n] : undefined)).filter((p): p is Profile => !!p);
		if (!layers.length) return { profile: null, skills: this.usable().filter((k) => k.kind === 'default'), handlers: {}, reminders: [] };
		const named = new Set(layers.flatMap((p) => loadedSkills(this.groups(), type.skill_groups, p)));
		const skills = this.usable().filter((k) => named.has(k.name));
		const handlers: Partial<Record<Event, string[]>> = {};
		const reminders: Reminder[] = [];
		for (const h of layers.flatMap((p) => p.handlers)) {
			const shared = sharedName(h);
			const found = shared ? s.handlers[shared] : (h as { event: Event; text: string; every?: number });
			const text = found?.text.trim();
			if (!text) continue;
			if (found.event === 'turn_ended') reminders.push({ text, every: found.every ?? EVERY_DEFAULT });
			else (handlers[found.event] ??= []).push(text);
		}
		return { profile: name && s.profiles[name] ? name : null, skills, handlers, reminders };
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
		const skills = new Set(this.usable().map((k) => k.name));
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
		if ((kind === 'skill_group' || kind === 'attachment') && this.builtIn(next.name as string) && !(kind === 'attachment' && next.name as string in s.attachments))
			throw new Refused(`${next.name} is a built-in group's name; choose another`);
		if (kind === 'attachment' && s.skill_groups[next.name as string]) throw new Refused(`a skill group named ${next.name} exists; choose another name`);
		if (kind === 'skill_group') {
			const g = next as { skills: string[] };
			missing(g.skills ?? [], (n) => skills.has(n), 'skill');
			dupes(g.skills ?? [], 'skill');
		}
		if (kind === 'profile') {
			const p = next as Profile;
			const groups = new Set(this.groups().map((g) => g.name));
			missing(p.skill_groups ?? [], (n) => groups.has(n), 'skill group');
			const shared = (p.handlers ?? []).map(sharedName).filter((n): n is string => !!n);
			missing(shared, (n) => !!s.handlers[n], 'event handler');
			dupes(p.skill_groups ?? [], 'skill group');
			dupes(shared, 'event handler');
		}
	}
}

function byName(a: { name: string }, b: { name: string }): number {
	return a.name.localeCompare(b.name);
}
