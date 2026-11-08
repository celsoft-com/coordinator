/** The skills agents get: the skill groups, read live from every source, and the Profiles that choose from them. Every agent
 * gets base first (the Built-in Handlers), then defaults (the Default Skills) unless its Repo turns it off, then each Profile on
 * for its Repo, in the order the Repo keeps. A Profile is a folder in a kept Repo's .coord_repo/profiles/, read from its main
 * checkout at start and after each fast-forward, and saved from the page at once or by a landing in that Repo. */

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, sep } from 'node:path';
import type { AgentType } from '../agentTypes';
import { anchor, resolve as resolveAnchored } from '../anchors';
import { builtInSamples } from '../brief';
import type { Bus } from '../bus';
import { invalid, Refused, USER } from '../model';
import { changes, PROFILES_DIR, readRepo, toFiles } from '../profileFiles';
import { attachedSkills, installedGroups, userSkills, type InstalledGroup, type SkillFolder } from '../userSkills';
import { isSelected } from '../../service-dark/lib/checklist.js';
import {
	actionVariablesError, AttachmentSchema, BASE_PROFILE, BUILT_IN_PROFILES, DEFAULTS_PROFILE, EVERY_DEFAULT, onFor, PART_CHANGES, profilesFor, ProfileSchema, SOURCE_GROUPS, type Event, type KeptProfile,
	type Profile, type ProfilesView, type RecordProblem, type SkillGroup, type UserSkill, variablesError
} from '../../schemas/profiles';
import type { RepoWrites, Written } from './repoWrites';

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

/** A change to a Profile from the page: its fields, the Repo a new one is kept in, and the version of it the page read. */
export interface ProfileChange {
	change: unknown;
	repo?: string;
	seen?: string;
}

/** One kept Repo's Profiles as last read from its checkout, whether a change there is saved at once, and what was skipped. */
interface RepoRead {
	profiles: Profile[];
	problems: RecordProblem[];
	atOnce: boolean;
}

export class Skills {
	/** Each kept Repo's Profiles, by org/repo, as last read. */
	private read = new Map<string, RepoRead>();
	/** Saves Profiles into their Repos, wired by System; none on a bus that keeps no repos. */
	writes: RepoWrites | null = null;
	/** Told when the Profiles change, so the page shows them. */
	notify: () => void = () => {};

	constructor(
		readonly bus: Bus,
		readonly types: Record<string, AgentType>,
		/** The User Skills the coordinator ships; a test names its own. */
		readonly shipped: () => SkillFolder[] = userSkills,
		/** The skill groups installed for Claude, by npx skills and as marketplace plugins; a test names its own. */
		readonly installed: () => InstalledGroup[] = installedGroups
	) {}

	// Skill groups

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

	// Reading

	/** Read one kept Repo's Profiles from its checkout again; a Repo no longer kept is forgotten. */
	async reread(repo: string): Promise<void> {
		const r = this.bus.repo(repo);
		if (!r || !existsSync(r.path)) this.read.delete(repo);
		else {
			const { profiles, problems } = readRepo(r.path);
			const atOnce = (await this.writes?.atOnce(repo, `${PROFILES_DIR}/x/profile.toml`)) ?? false;
			this.read.set(repo, { profiles, problems, atOnce });
		}
		this.notify();
	}

	/** Read every kept Repo's Profiles. */
	async rereadAll(): Promise<void> {
		for (const name of [...this.read.keys()]) if (!this.bus.repo(name)) this.read.delete(name);
		for (const r of this.bus.repos() ?? []) await this.reread(r.repo);
	}

	/** The built-in Profiles: base, the Built-in Handlers, and defaults, the Default Skills. */
	private builtIns(): KeptProfile[] {
		const repos = (this.bus.repos() ?? []).map((r) => r.repo).sort();
		const off = repos.filter((r) => this.bus.repo(r)?.settings.defaults === 'off');
		const built = { folder: 'Built in', save: 'never' as const };
		return [
			{ name: BASE_PROFILE, base: true, description: 'What every Agent needs to work with the coordinator: the Built-in Handlers. Built in, on for every Repo first, never turned off.',
				skills: {}, on_for: ['*'], handlers: [], actions: [], kept: built, used_by: repos },
			{ name: DEFAULTS_PROFILE, defaults: true, description: 'Sane defaults most Repos keep: the Default Skills. Built in; turn it off for any Repo.',
				skills: { base: 'all' }, on_for: ['*'], off_for: off, handlers: [], actions: [], kept: built, used_by: repos.filter((r) => !off.includes(r)) }
		];
	}

	/** Every Profile: base, defaults, then each kept in a Repo and each waiting to move, by name. A name taken already is skipped,
	 * and named in problems. */
	private all(): { profiles: KeptProfile[]; problems: RecordProblem[] } {
		const repos = (this.bus.repos() ?? []).map((r) => r.repo);
		const profiles = this.builtIns();
		const problems: RecordProblem[] = [];
		const taken = new Map<string, string>(profiles.map((p) => [p.name, 'the coordinator']));
		const add = (p: Profile, kept: KeptProfile['kept'], where: string, more: Partial<KeptProfile> = {}) => {
			if (taken.has(p.name)) return problems.push({ file: where, detail: `skipped: ${taken.get(p.name)} has a Profile named ${p.name} already` });
			taken.set(p.name, kept.repo ?? 'a Profile from before');
			const landing = this.writes?.pendingFor(`profile:${p.name}`);
			profiles.push({ ...p, ...more, kept, used_by: repos.filter((r) => onFor(p.on_for, r)).sort(), hash: hashOf(p), ...(landing ? { landing: { text: 'Your change is in a PR, landing once it merges.', link: landing.link } } : {}) });
		};
		for (const [repo, r] of [...this.read.entries()].sort(([a], [b]) => a.localeCompare(b))) {
			const r0 = this.bus.repo(repo)!;
			problems.push(...r.problems.map((x) => ({ ...x, file: `${repo}: ${x.file}` })));
			for (const p of r.profiles) add(p, { repo, folder: anchor(join(r0.path, PROFILES_DIR, p.name), this.bus.anchors()) + '/', save: r.atOnce ? 'at_once' : 'lands' }, `${repo}: ${PROFILES_DIR}/${p.name}`);
		}
		for (const p of this.bus.movingProfiles()) add(p, { folder: 'From before', save: 'never' }, `the Profile ${p.name} from before`, { moving: true });
		profiles.splice(2, profiles.length - 2, ...profiles.slice(2).sort(byName));
		return { profiles, problems };
	}

	/** The Profiles an agent in the repo gets, in order; with no repo, base and defaults. */
	private layers(repo: string | null): KeptProfile[] {
		const { profiles } = this.all();
		const r = repo ? this.bus.repo(repo) : null;
		return profilesFor(profiles, repo ?? '', r ? r.settings : { order: [], defaults: 'on' }).filter((p) => repo || p.base || p.defaults);
	}

	/** Every Profile with where it is kept, the skill groups, and what could not be read. */
	view(): ProfilesView {
		const a = this.bus.anchors();
		const known = this.known();
		const { profiles, problems } = this.all();
		const uses = (g: string) => profiles.filter((p) => g in p.skills).map((p) => p.name);
		return {
			profiles,
			skill_groups: this.groups(known).map((g) => ({ ...g, used_by: uses(g.name) })),
			skills: known.map(({ path, ...k }) => ({ ...k, folder: anchor(path, a) })),
			builtins: builtInSamples(),
			problems: [...this.bus.recordProblems().map((x) => ({ ...x, file: `.coord/${x.file}` })), ...problems]
		};
	}

	/** What an agent in the repo gets: its Profiles in order, then the one an action or start adds; skills are the union, each from
	 * its own group, a skill gone from its group skipped; handlers are told in the Profiles' order. */
	resolve(repo: string | null, _type: AgentType, extra: string | null = null): Resolved {
		const layers = this.layers(repo);
		const top = extra ? this.all().profiles.find((p) => p.name === extra) : undefined;
		if (top && !layers.some((p) => p.name === top.name)) layers.push(top);
		const known = this.known();
		const skills = [...new Set(layers.flatMap((p) => Object.entries(p.skills).flatMap(([g, sel]) => known.filter((k) => k.group === g && isSelected(sel, { id: k.name })))))];
		const handlers: Partial<Record<Event, string[]>> = {};
		const reminders: Reminder[] = [];
		for (const h of layers.flatMap((p) => p.handlers)) {
			const text = h.text.trim();
			if (!text) continue;
			if (h.event === 'turn_ended') reminders.push({ text, every: h.every ?? EVERY_DEFAULT });
			else (handlers[h.event] ??= []).push(text);
		}
		return { profile: layers.find((p) => !p.base && !p.defaults)?.name ?? null, skills, handlers, reminders };
	}

	// Saving

	/** Create a Profile in the Repo named, or change some of its fields, each checked by its schema, then every skill group it
	 * names; saved into its Repo at once, or landed there. A change over a version newer than the page read is refused. */
	async saveProfile(sender: string, name: string, body: ProfileChange): Promise<Record<string, unknown>> {
		if (sender !== USER) throw new Refused('only user changes Profiles');
		if (BUILT_IN_PROFILES.includes(name)) throw new Refused(`${name} is built in; it is never edited`);
		const parsed = PART_CHANGES.profile.safeParse(body.change ?? {});
		if (!parsed.success) throw invalid('Profile: ', parsed.error);
		const found = this.all().profiles.find((p) => p.name === name);
		if (found?.moving) throw new Refused(`${name} is from before; move it into a Repo first`);
		if (found && body.seen && found.hash !== body.seen) throw new Refused(`${name} changed since you read it; here it is as it is now, so make your change again`);
		const repo = found?.kept.repo ?? body.repo;
		if (!repo) throw new Refused('say the Repo to keep the new Profile in');
		if (!this.bus.repo(repo)) throw new Refused(`no kept repo ${repo}`);
		const before = found ? strip(found) : null;
		const next = ProfileSchema.parse({ ...(before ?? {}), ...parsed.data, name });
		this.linksExist(next);
		const written = await this.write(repo, changes(before, next, name), `${found ? 'chore(profiles): change' : 'chore(profiles): add'} the ${name} Profile`, name);
		return { profile: name, repo, ...written };
	}

	/** Delete a Profile from its Repo. */
	async removeProfile(sender: string, name: string): Promise<Record<string, unknown>> {
		if (sender !== USER) throw new Refused('only user deletes Profiles');
		if (BUILT_IN_PROFILES.includes(name)) throw new Refused(`${name} is built in; it is never deleted`);
		const found = this.all().profiles.find((p) => p.name === name);
		if (!found) throw new Refused(`no Profile ${name}`);
		if (found.moving) {
			this.bus.setMovingProfiles(this.bus.movingProfiles().filter((p) => p.name !== name));
			this.notify();
			return { deleted: name };
		}
		const written = await this.write(found.kept.repo!, changes(strip(found), null, name), `chore(profiles): remove the ${name} Profile`, name);
		return { deleted: name, ...written };
	}

	/** Move every Profile from before into the Repo named, as one change; one whose name the Repo has already is left waiting. */
	async moveProfiles(sender: string, repo: string): Promise<Record<string, unknown>> {
		if (sender !== USER) throw new Refused('only user moves Profiles');
		if (!this.bus.repo(repo)) throw new Refused(`no kept repo ${repo}`);
		const taken = new Set(this.all().profiles.filter((p) => !p.moving).map((p) => p.name));
		const moving = this.bus.movingProfiles();
		const go = moving.filter((p) => !taken.has(p.name));
		if (!go.length) throw new Refused('no Profile from before is left to move, or each has a name taken already');
		const files = Object.assign({}, ...go.map((p) => changes(null, p, p.name)));
		const written = await this.write(repo, files, `chore(profiles): move ${go.map((p) => p.name).join(', ')} from the coordinator's Home`, go[0].name);
		this.bus.setMovingProfiles(moving.filter((p) => taken.has(p.name)));
		this.notify();
		return { moved: go.map((p) => p.name), left: moving.filter((p) => taken.has(p.name)).map((p) => p.name), repo, ...written };
	}

	private async write(repo: string, files: Record<string, string | null>, title: string, name: string): Promise<Written> {
		if (!this.writes) throw new Refused('this bus saves no Profiles');
		const written = await this.writes.save(repo, files, title, `profile:${name}`);
		await this.reread(repo);
		return written;
	}

	// Attached folders

	/** Attach a folder of skills, or change one, under ~. */
	saveAttachment(sender: string, name: string, change: unknown): Record<string, unknown> {
		if (sender !== USER) throw new Refused('only user attaches folders');
		const parsed = PART_CHANGES.attachment.safeParse(change);
		if (!parsed.success) throw invalid('Attached folder: ', parsed.error);
		const next = { ...(this.bus.skills().attachments[name] ?? {}), ...parsed.data, name } as Record<string, unknown>;
		this.attachable(next);
		if (name in SOURCE_GROUPS || this.installed().some((g) => g.name === name)) throw new Refused(`a skill group named ${name} exists; choose another name`);
		const saved = this.bus.changeSkills((x) => void (x.attachments[name] = AttachmentSchema.parse(next)));
		return { kind: 'attachment', ...saved.attachments[name] };
	}

	/** Detach a folder no Profile takes from. */
	removeAttachment(sender: string, name: string): Record<string, unknown> {
		if (sender !== USER) throw new Refused('only user detaches folders');
		if (!this.bus.skills().attachments[name]) throw new Refused(`no attached folder ${name}`);
		const users = this.all().profiles.filter((p) => name in p.skills).map((p) => p.name);
		if (users.length) throw new Refused(`${name} is used by ${users.join(', ')}; take it out of those first`);
		this.bus.changeSkills((x) => void delete x.attachments[name]);
		return { deleted: name, kind: 'attachment' };
	}

	/** The Profiles a repo may order: ones that exist and are not built in, each once. */
	checkOrder(names: string[] | undefined): void {
		const known = new Set(this.all().profiles.filter((p) => !p.base && !p.defaults).map((p) => p.name));
		for (const name of names ?? []) {
			if (BUILT_IN_PROFILES.includes(name)) throw new Refused(`${name} is built in; order only the others`);
			if (!known.has(name)) throw new Refused(`no Profile ${name}; known: ${[...known].sort().join(', ') || 'none yet'}`);
		}
		const twice = (names ?? []).filter((n, i, all) => all.indexOf(n) !== i);
		if (twice.length) throw new Refused(`${twice[0]} is listed twice`);
	}

	/** A Profile a start adds on top of the repo's: one that exists. */
	checkStartProfile(name: string | undefined): void {
		if (name && !this.all().profiles.some((p) => p.name === name)) throw new Refused(`no Profile ${name}`);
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

	/** Every skill group a Profile names exists, every Repo it is on for is a kept one or a pattern, and names are each used once. */
	private linksExist(p: Profile): void {
		const groups = this.groups();
		for (const [g, sel] of Object.entries(p.skills)) {
			if (!groups.some((x) => x.name === g)) throw new Refused(`no skill group ${g}`);
			if (Array.isArray(sel)) dupes(sel, 'skill');
		}
		for (const r of p.on_for) if (!r.endsWith('*') && !this.bus.repo(r)) throw new Refused(`no kept repo ${r}`);
		dupes(p.on_for, 'Repo');
		dupes(p.handlers.map((h) => h.name), 'Event Handler');
		dupes(p.actions.map((x) => x.name), 'Action');
		const bad = p.handlers.map((h) => variablesError(h.event, h.text)).find(Boolean) || p.actions.map((a) => actionVariablesError(a.view, a.task)).find(Boolean);
		if (bad) throw new Refused(bad);
	}
}

/** A Profile's own fields, without what the bus adds to show it. */
function strip(p: KeptProfile): Profile {
	return ProfileSchema.parse({ name: p.name, description: p.description, skills: p.skills, on_for: p.on_for, handlers: p.handlers, actions: p.actions });
}

/** A short hash of a Profile's files, so a save over a newer version is told apart. */
function hashOf(p: Profile): string {
	return createHash('sha256').update(JSON.stringify(toFiles(p))).digest('hex').slice(0, 12);
}

function dupes(names: string[], what: string): void {
	const seen = names.filter((n, i) => names.indexOf(n) !== i);
	if (seen.length) throw new Refused(`${what} ${[...new Set(seen)].join(', ')} named twice`);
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
