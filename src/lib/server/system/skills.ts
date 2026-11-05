/** The skills agents get: profiles, skill groups, and shared event handlers stored on the bus, managed by the user, and read
 * at each launch and event to give a repo's agents their skills and handlers. */

import type { AgentType } from '../agentTypes';
import type { Bus } from '../bus';
import { invalid, Refused, USER } from '../model';
import { userSkills } from '../userSkills';
import {
	loadedSkills, PART_CHANGES, PART_KINDS, sharedName, type EditableKind, type Event, type Profile, type ProfilesView, type SkillsState, type UserSkill
} from '../../schemas/profiles';

const FIELD = { profile: 'profiles', skill_group: 'skill_groups', handler: 'handlers' } as const;

/** A shipped User Skill and the folder it is read from. */
export type SkillFolder = UserSkill & { path: string };

/** What one repo's agents get from its profile: the User Skills to load and each event's handler texts. */
export interface Resolved {
	profile: string | null;
	skills: SkillFolder[];
	handlers: Partial<Record<Event, string[]>>;
}

export class Skills {
	constructor(
		readonly bus: Bus,
		readonly types: Record<string, AgentType>,
		/** The User Skills the coordinator ships; a test names its own. */
		readonly shipped: () => SkillFolder[] = userSkills
	) {}

	/** The skill groups each Agent Type always loads, by type. */
	base(): Record<string, string[]> {
		return Object.fromEntries(Object.values(this.types).filter((t) => t.skill_groups.length).map((t) => [t.name, t.skill_groups]));
	}

	/** Every resource with what uses it, and the skills they may include. */
	view(): ProfilesView {
		const s = this.bus.skills();
		const repos = this.bus.repos() ?? [];
		const profiles = Object.values(s.profiles).sort(byName);
		return {
			profiles: profiles.map((p) => ({ ...p, used_by: repos.filter((r) => r.settings.profile === p.name).map((r) => r.repo).sort() })),
			skill_groups: Object.values(s.skill_groups).sort(byName).map((g) => ({ ...g, used_by: profiles.filter((p) => p.skill_groups.includes(g.name)).map((p) => p.name) })),
			handlers: Object.values(s.handlers).sort(byName).map((h) => ({ ...h, used_by: profiles.filter((p) => p.handlers.some((x) => sharedName(x) === h.name)).map((p) => p.name) })),
			skills: this.shipped().map(({ name, kind, description }) => ({ name, kind, description })),
			base: this.base()
		};
	}

	/** Create a resource or change some of its fields, each checked by its schema, then every name it links to. */
	save(sender: string, kind: EditableKind, name: string, change: unknown): Record<string, unknown> {
		if (sender !== USER) throw new Refused('only user changes profiles, skill groups, and event handlers');
		const parsed = PART_CHANGES[kind].safeParse(change);
		if (!parsed.success) throw invalid(`${PART_KINDS[kind].label}: `, parsed.error);
		const s = this.bus.skills();
		const table = s[FIELD[kind]] as Record<string, Record<string, unknown>>;
		const next = { ...(table[name] ?? {}), ...parsed.data, name };
		this.linksExist(kind, next, s);
		const saved = this.bus.changeSkills((x) => void ((x[FIELD[kind]] as Record<string, unknown>)[name] = next));
		return { kind, ...(saved[FIELD[kind]] as Record<string, Record<string, unknown>>)[name] };
	}

	/** Delete a resource nothing uses. */
	remove(sender: string, kind: EditableKind, name: string): Record<string, unknown> {
		if (sender !== USER) throw new Refused('only user deletes profiles, skill groups, and event handlers');
		const v = this.view();
		const found = { profile: v.profiles, skill_group: v.skill_groups, handler: v.handlers }[kind].find((x) => x.name === name);
		if (!found) throw new Refused(`no ${PART_KINDS[kind].label.toLowerCase()} ${name}`);
		const types = kind === 'skill_group' ? Object.entries(v.base).filter(([, gs]) => gs.includes(name)).map(([t]) => `the ${t} Agent Type`) : [];
		const users = [...types, ...found.used_by];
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
	resolve(repo: string | null, type: AgentType): Resolved {
		const name = repo ? (this.bus.repo(repo)?.settings.profile ?? null) : null;
		const s = this.bus.skills();
		const p = name ? s.profiles[name] : undefined;
		const shipped = this.shipped();
		if (!p) return { profile: null, skills: shipped.filter((k) => k.kind === 'default'), handlers: {} };
		const named = new Set(loadedSkills(Object.values(s.skill_groups), type.skill_groups, p));
		const skills = shipped.filter((k) => named.has(k.name));
		const handlers: Partial<Record<Event, string[]>> = {};
		for (const h of p.handlers) {
			const shared = sharedName(h);
			const found = shared ? s.handlers[shared] : { event: (h as { event: Event }).event, text: (h as { text: string }).text };
			if (found?.text.trim()) (handlers[found.event] ??= []).push(found.text.trim());
		}
		return { profile: p.name, skills, handlers };
	}

	/** Every group, skill, and shared handler the resource names exists; a handler of a profile is one of its event's. */
	private linksExist(kind: EditableKind, next: Record<string, unknown>, s: SkillsState): void {
		const skills = new Set(this.shipped().map((k) => k.name));
		const missing = (names: string[], known: (n: string) => boolean, what: string) => {
			const bad = names.filter((n) => !known(n));
			if (bad.length) throw new Refused(`no ${what} ${bad.join(', ')}`);
		};
		const dupes = (names: string[], what: string) => {
			const seen = names.filter((n, i) => names.indexOf(n) !== i);
			if (seen.length) throw new Refused(`${what} ${[...new Set(seen)].join(', ')} named twice`);
		};
		if (kind === 'skill_group') {
			const g = next as { skills: string[] };
			missing(g.skills ?? [], (n) => skills.has(n), 'skill');
			dupes(g.skills ?? [], 'skill');
		}
		if (kind === 'profile') {
			const p = next as Profile;
			missing(p.skill_groups ?? [], (n) => !!s.skill_groups[n], 'skill group');
			missing(p.skills ?? [], (n) => skills.has(n), 'skill');
			const shared = (p.handlers ?? []).map(sharedName).filter((n): n is string => !!n);
			missing(shared, (n) => !!s.handlers[n], 'event handler');
			dupes(p.skill_groups ?? [], 'skill group');
			dupes(p.skills ?? [], 'skill');
			dupes(shared, 'event handler');
		}
	}
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
