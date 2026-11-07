/** The bus: the typed store of every Session, Message, and Issue, held in memory and saved atomically on every change.
 * Node runs it on one thread, so each method is one uninterrupted step. */

import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { parse as parseToml, stringify as toToml } from 'smol-toml';
import { z } from 'zod';
import { anchor, resolve as resolveAnchored, type Anchors } from './anchors';
import {
	addressOfIssue,
	IssueSchema,
	isLive,
	LandingSchema,
	WorkPrSchema,
	LoginSchema,
	type Login,
	type WorkPr,
	FollowerRequestSchema,
	GroupingSchema,
	type Grouping,
	type FollowerRequest,
	type Landing,
	issueOrder,
	IssueAddress,
	MessageSchema,
	Slot,
	now,
	RepoSchema,
	type Repo,
	session as makeSession,
	SessionSchema,
	slotOf,
	ThrottleStateSchema,
	type ThrottleState,
	type Issue,
	type Message,
	type Session,
	type SessionInput
} from './model';
import { StageSchema, type Stage } from './stages';
import { SkillsStateSchema, type SkillsState } from '../schemas/profiles';
import { RecordFiles, type Problem } from './records';
import { SETTINGS } from '../schemas/settings';
import { FORMAT, formatOf, Unconverted, upgrade, type Files } from './upgrades';

export { Unconverted } from './upgrades';

export const KEEP_MESSAGES = 5000;

export class Unknown extends Error {}

export function tokenHash(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

const StateSchema = z.object({
	/** Its files' format, as upgrades.ts numbers it. */
	format: z.number().int().default(FORMAT),
	sessions: z.record(z.string(), SessionSchema).default({}),
	messages: z.array(MessageSchema).default([]),
	seq: z.number().int().default(0),
	issues: z.record(z.string(), IssueSchema).default({}),
	catalog_fingerprint: z.string().default(''),
	settings: z.record(z.string(), z.any()).default({}),
	throttle: ThrottleStateSchema.default(() => ThrottleStateSchema.parse({})),
	/** Stages agents registered, beside the fixed ones, oldest first. */
	stages: z.array(StageSchema).default([]),
	/** The repos the bus keeps, by org/repo; null until the one-time import from the development folder has run. */
	repos: z.record(z.string(), RepoSchema).nullable().default(null),
	/** The GitHub logins the bus keeps, by login; null until the one-time import from the global setup has run. */
	logins: z.record(z.string(), LoginSchema).nullable().default(null),
	/** One-time notices the bus has sent, by name, so a restart never sends one again. */
	notices: z.array(z.string()).default([]),
	/** Each repo's issues as last grouped, by org/repo. */
	groupings: z.record(z.string(), GroupingSchema).default({}),
	/** Each slot's latest Landing, by slot. */
	landings: z.record(z.string(), LandingSchema).default({}),
	/** Every Work PR the bus opened, oldest first. */
	work_prs: z.array(WorkPrSchema).default([]),
	/** Lead agents' asks for follower repos, oldest first. */
	follower_requests: z.array(FollowerRequestSchema).default([]),
	/** Where it was last served from: its folder and the Mac, so a move is noticed. The one absolute path it keeps. */
	served: z.object({ root: z.string().nullable(), machine: z.string() }).nullable().default(null)
});
export type State = z.infer<typeof StateSchema>;

/** Every whole name of the repo, its slots, and its issues in value, values and keys alike, renamed to the new repo. */
function renamed<T>(value: T, from: string, to: string): T {
	const ours = (v: string) =>
		v === from || (v.startsWith(`${from}@`) && Slot.safeParse(v).success) || (v.startsWith(`${from}#`) && IssueAddress.safeParse(v).success);
	const name = (v: string) => (ours(v) ? to + v.slice(from.length) : v);
	const walk = (v: unknown): unknown =>
		typeof v === 'string' ? name(v)
		: Array.isArray(v) ? v.map(walk)
		: v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [name(k), walk(x)]))
		: v;
	return walk(value) as T;
}

/** Write a file whole or not at all, readable and writable by its owner alone. */
function writeAtomic(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const tmp = `${path}.tmp`;
	const fd = openSync(tmp, 'w', 0o600);
	try {
		writeSync(fd, text);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	renameSync(tmp, path);
}

/** Where the bus's settings live beside it unless told otherwise: config.toml in the same folder. */
function configBeside(path: string | null): string | null {
	return path ? join(dirname(path), 'config.toml') : null;
}

export interface BusOptions {
	/** The config file holding the settings; config.toml beside bus.json unless named, none for a bus with no file. */
	config?: string | null;
	/** The coordinator folder paths are anchored at, if there is one. */
	root?: string | null;
	/** The Home whose record files hold the actions, profiles, skill groups, and handlers; none keeps them in memory alone. */
	records?: string | null;
}

const copy = <T>(value: T): T => structuredClone(value);

export class Bus {
	readonly path: string | null;
	readonly configPath: string | null;
	readonly root: string | null;
	private state: State;
	/** Actions, profiles, skill groups, and shared event handlers, by name: the Home's record files as last read and saved. */
	private records: SkillsState;
	private recordFiles: RecordFiles | null;
	/** Record files that could not be read, skipped until they are fixed. */
	private problems: Problem[] = [];
	/** config.toml as read, so writing the settings keeps every other table in it. */
	private config: Record<string, unknown>;
	private listeners = new Set<() => void>();

	constructor(path: string | null, options: BusOptions = {}) {
		this.path = path;
		this.configPath = options.config !== undefined ? options.config : configBeside(path);
		this.root = options.root ?? null;
		const exists = !!path && existsSync(path);
		const files: Files = {
			bus: exists ? JSON.parse(readFileSync(path!, 'utf8')) : {},
			config: this.configPath && existsSync(this.configPath) ? (parseToml(readFileSync(this.configPath, 'utf8')) as Record<string, unknown>) : {}
		};
		const from = formatOf(files, exists);
		if (from > FORMAT) throw new Unconverted(newer(path!, from));
		let upgraded: Files;
		try {
			const result = upgrade(files, from, this.anchorsFor((files.config.settings as Record<string, unknown>) ?? {}));
			upgraded = result.files;
		} catch (e) {
			if (e instanceof Unconverted && path) throw new Unconverted(`${path}: ${e.message}`);
			throw e;
		}
		this.config = upgraded.config;
		const settings = (upgraded.config.settings as Record<string, unknown>) ?? {};
		this.state = StateSchema.parse({ ...upgraded.bus, settings });
		this.recordFiles = options.records ? new RecordFiles(options.records) : null;
		const carried = SkillsStateSchema.parse(upgraded.records ?? {});
		if (this.recordFiles && upgraded.records) this.recordFiles.write(SkillsStateSchema.parse({ skill_groups: {} }), carried);
		this.records = carried;
		if (this.recordFiles) ({ skills: this.records, problems: this.problems } = this.recordFiles.load());
		this.resolvePaths();
		if (exists && from < FORMAT) {
			backup(path!, from);
			if (this.configPath && existsSync(this.configPath)) backup(this.configPath, from);
			this.changed();
			this.writeConfig();
		}
	}

	/** Where stored paths are anchored: the coordinator folder, the development folder in these settings, and the home folder. */
	private anchorsFor(settings: Record<string, unknown>): Anchors {
		const home = homedir();
		const dev = typeof settings.development_root === 'string' ? settings.development_root : String(SETTINGS.development_root.default);
		return { root: this.root, development: dev === '~' || dev.startsWith('~/') ? join(home, dev.slice(1)) : dev, home };
	}

	private resolvePaths(): void {
		const a = this.anchorsFor(this.state.settings);
		for (const s of Object.values(this.state.sessions)) if (s.cwd) s.cwd = resolveAnchored(s.cwd, a);
		for (const r of Object.values(this.state.repos ?? {})) r.path = resolveAnchored(r.path, a);
		for (const l of Object.values(this.state.logins ?? {})) l.ssh_key = resolveAnchored(l.ssh_key, a);
	}

	/** The state as stored: paths anchored, and the settings left to config.toml. */
	private stored(): Record<string, unknown> {
		const a = this.anchorsFor(this.state.settings);
		const { settings: _settings, ...rest } = copy(this.state);
		for (const s of Object.values(rest.sessions)) if (s.cwd) s.cwd = anchor(s.cwd, a);
		for (const r of Object.values(rest.repos ?? {})) r.path = anchor(r.path, a);
		for (const l of Object.values(rest.logins ?? {})) l.ssh_key = anchor(l.ssh_key, a);
		return { ...rest, format: FORMAT };
	}

	private changed(): void {
		if (this.path) writeAtomic(this.path, JSON.stringify(this.stored(), null, 1));
		this.notify();
	}

	private notify(): void {
		for (const listener of this.listeners) listener();
	}

	private writeConfig(): void {
		this.config = { ...this.config, format: FORMAT, settings: { ...this.state.settings } };
		if (this.configPath) writeAtomic(this.configPath, toToml(this.config) + '\n');
	}

	/** Be told after every change. */
	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	snapshot(): State {
		return copy(this.state);
	}

	// Sessions

	session(id: string): Session {
		const s = this.state.sessions[id];
		if (!s) throw new Unknown(`no Session named '${id}'`);
		return copy(s);
	}

	sessions(): Session[] {
		return Object.values(this.state.sessions).map(copy);
	}

	addSession(session: SessionInput): Session {
		const s = makeSession(session);
		this.state.sessions[s.id] = s;
		this.changed();
		return copy(s);
	}

	/** Change fields of a Session; the result must still be a valid Session, so a bad value is refused. */
	updateSession(id: string, fields: Partial<Session>): void {
		const s = this.state.sessions[id];
		if (!s) throw new Unknown(`no Session named '${id}'`);
		if (!Object.entries(fields).some(([k, v]) => s[k as keyof Session] !== v)) return;
		this.state.sessions[id] = SessionSchema.parse({ ...s, ...fields });
		this.changed();
	}

	/** The first Session whose fields all equal the given ones. */
	find(match: Partial<Session>): Session | null {
		const found = Object.values(this.state.sessions).find((s) =>
			Object.entries(match).every(([k, v]) => s[k as keyof Session] === v)
		);
		return found ? copy(found) : null;
	}

	/** The live Session driving a slot, if any; at most one is, since a slot is a branch and its worktree. */
	liveAt(slot: string): Session | null {
		const found = Object.values(this.state.sessions).find((s) => isLive(s) && slotOf(s) === slot);
		return found ? copy(found) : null;
	}

	/** The latest Session that ever drove a slot: the bus's record of it, or null for a slot it never knew. */
	latestAt(slot: string): Session | null {
		const known = Object.values(this.state.sessions).filter((s) => slotOf(s) === slot);
		if (!known.length) return null;
		return copy(known.reduce((a, b) => (b.started > a.started ? b : a)));
	}

	byToken(token: string): Session | null {
		const found = this.find({ token: tokenHash(token) });
		return found && isLive(found) ? found : null;
	}

	// Messages

	record(from: string, to: string, type: string, body: Record<string, unknown>, extra: Partial<Message> = {}): Message {
		this.state.seq += 1;
		const msg = MessageSchema.parse({ id: this.state.seq, from, to, type, body, ...extra });
		this.state.messages.push(msg);
		if (this.state.messages.length > KEEP_MESSAGES) this.state.messages.splice(0, this.state.messages.length - KEEP_MESSAGES);
		this.changed();
		return copy(msg);
	}

	messages(): Message[] {
		return this.state.messages.map(copy);
	}

	/** Messages to a slot (or user) not yet read: they wait there, whichever Session drives the slot. */
	pending(to: string): Message[] {
		return this.state.messages.filter((m) => m.to === to && !m.delivered).map(copy);
	}

	deliver(to: string, ids: number[], at: string): void {
		const wanted = new Set(ids);
		for (const m of this.state.messages) if (wanted.has(m.id) && m.to === to && !m.delivered) m.delivered = at;
		this.changed();
	}

	/** Remove Sessions, and every Message to or from the slot, from the record. */
	forget(sessionIds: Set<string>, slot: string | null): void {
		for (const id of sessionIds) delete this.state.sessions[id];
		if (slot) {
			this.state.messages = this.state.messages.filter((m) => m.to !== slot && m.from !== slot);
			this.state.follower_requests = this.state.follower_requests.filter((r) => r.lead !== slot);
		}
		this.changed();
	}

	// Issues

	issue(address: string): Issue | null {
		const found = this.state.issues[address];
		return found ? copy(found) : null;
	}

	issues(): Issue[] {
		return Object.values(this.state.issues).map(copy);
	}

	/** Add an issue, last in its repo's order, unless its address is taken; false when it is. */
	addIssue(issue: Issue): boolean {
		const address = addressOfIssue(issue);
		if (address in this.state.issues) return false;
		this.state.issues[address] = IssueSchema.parse({ ...issue, state_at: now(), rank: this.lastRank(issue.repo) });
		this.changed();
		return true;
	}

	/** Give change the repo's open issues' addresses in order, and rank them as it returns them, first first. */
	reorderIssues(repo: string, change: (order: string[]) => string[]): void {
		const ordered = Object.values(this.state.issues)
			.filter((i) => i.repo === repo && i.state === 'open')
			.sort(issueOrder)
			.map(addressOfIssue);
		change(ordered).forEach((address, rank) => (this.state.issues[address].rank = rank));
		this.changed();
	}

	/** The rank after every open issue in the repo: where a new or freed issue joins its order. */
	private lastRank(repo: string): number {
		const ranks = Object.values(this.state.issues).filter((i) => i.repo === repo && i.state === 'open').map((i) => i.rank);
		return Math.max(-1, ...ranks) + 1;
	}

	/** Apply change to a copy of the issue and keep it only if change succeeds, so a check and its update are one step. */
	changeIssue(address: string, change: (issue: Issue) => void): Issue {
		const found = this.state.issues[address];
		if (!found) throw new Unknown(`no issue ${address}`);
		const working = copy(found);
		change(working);
		const changed = IssueSchema.parse(working);
		if (changed.state !== found.state) {
			changed.state_at = now();
			if (changed.state === 'open') changed.rank = this.lastRank(changed.repo);
		}
		this.state.issues[address] = changed;
		this.changed();
		return copy(this.state.issues[address]);
	}

	// Repos

	// Skills

	skills(): SkillsState {
		return copy(this.records);
	}

	/** Change the actions, profiles, skill groups, and handlers in one step, already checked, writing each changed file. */
	changeSkills(change: (s: SkillsState) => void): SkillsState {
		const next = copy(this.records);
		change(next);
		const parsed = SkillsStateSchema.parse(next);
		this.recordFiles?.write(this.records, parsed);
		this.records = parsed;
		this.notify();
		return copy(this.records);
	}

	/** The record files that could not be read, each skipped. */
	recordProblems(): Problem[] {
		return copy(this.problems);
	}

	/** Every repo kept, by name; null before the one-time import. */
	repos(): Repo[] | null {
		return this.state.repos ? Object.values(this.state.repos).map(copy) : null;
	}

	repo(name: string): Repo | null {
		const found = this.state.repos?.[name];
		return found ? copy(found) : null;
	}

	/** Record a repo, or replace its record; the first record also marks the import done. */
	putRepo(repo: z.input<typeof RepoSchema>): Repo {
		const parsed = RepoSchema.parse(repo);
		this.state.repos = { ...(this.state.repos ?? {}), [parsed.repo]: parsed };
		this.changed();
		return copy(parsed);
	}

	/** The one-time import: these repos become the record, which also marks it done even when there are none. */
	importRepos(repos: z.input<typeof RepoSchema>[]): void {
		if (this.state.repos) return;
		this.state.repos = Object.fromEntries(repos.map((r) => RepoSchema.parse(r)).map((r) => [r.repo, r]));
		this.changed();
	}

	// GitHub logins

	/** Every login the bus keeps, or null before the one-time import. */
	logins(): Login[] | null {
		return this.state.logins ? Object.values(this.state.logins).map(copy) : null;
	}

	/** Record a login, or replace its record, taking its orgs off any other login, since an org has one; the first record
	 * also marks the import done. */
	putLogin(login: z.input<typeof LoginSchema>): Login {
		const parsed = LoginSchema.parse(login);
		const mine = new Set(parsed.orgs.map((o) => o.toLowerCase()));
		const others = Object.values(this.state.logins ?? {})
			.filter((l) => l.login !== parsed.login)
			.map((l) => ({ ...l, orgs: l.orgs.filter((o) => !mine.has(o.toLowerCase())) }));
		this.state.logins = Object.fromEntries([...others, parsed].map((l) => [l.login, l]));
		this.changed();
		return copy(parsed);
	}

	/** The one-time import: these logins become the record, which also marks it done even when there are none. */
	importLogins(logins: z.input<typeof LoginSchema>[]): void {
		if (this.state.logins) return;
		this.state.logins = {};
		for (const l of logins) this.putLogin(l);
		this.changed();
	}

	forgetLogin(login: string): void {
		if (!this.state.logins?.[login]) throw new Unknown(`no login ${login}`);
		const { [login]: _, ...rest } = this.state.logins;
		this.state.logins = rest;
		this.changed();
	}

	forgetRepo(name: string): void {
		if (!this.state.repos?.[name]) throw new Unknown(`no repo ${name}`);
		delete this.state.repos[name];
		delete this.state.groupings[name];
		this.changed();
		if (Object.values(this.records.actions).some((a) => a.repos.includes(name)))
			this.changeSkills((s) => {
				for (const a of Object.values(s.actions)) a.repos = a.repos.filter((r) => r !== name);
			});
	}

	/** Rename a repo in every record that names it, as one change: the repo and its slots and issues wherever a field or a
	 * key holds one whole, and each moved worktree's agents' folder. Text that merely mentions one stays as written. */
	renameRepo(from: string, to: string, moved: Map<string, string>): Repo {
		if (!this.state.repos?.[from]) throw new Unknown(`no repo ${from}`);
		const { settings, logins, served, ...named } = this.state;
		this.state = { ...renamed(named, from, to), settings, logins, served };
		for (const s of Object.values(this.state.sessions)) if (s.cwd && moved.has(s.cwd)) s.cwd = moved.get(s.cwd)!;
		this.changed();
		if (Object.values(this.records.actions).some((a) => a.repos.includes(from)))
			this.changeSkills((s) => {
				for (const a of Object.values(s.actions)) a.repos = a.repos.map((r) => (r === from ? to : r));
			});
		return copy(this.state.repos![to]);
	}

	// Issue groupings

	grouping(repo: string): Grouping | null {
		const found = this.state.groupings[repo];
		return found ? copy(found) : null;
	}

	putGrouping(repo: string, grouping: Grouping): void {
		this.state.groupings[repo] = GroupingSchema.parse(grouping);
		this.changed();
	}

	// Landings

	landing(slot: string): Landing | null {
		const found = this.state.landings[slot];
		return found ? copy(found) : null;
	}

	landings(): Landing[] {
		return Object.values(this.state.landings).map(copy);
	}

	/** Record a slot's Landing, replacing its last. */
	putLanding(landing: z.input<typeof LandingSchema>): Landing {
		const parsed = LandingSchema.parse({ ...landing, updated_at: now() });
		this.state.landings[parsed.slot] = parsed;
		this.changed();
		return copy(parsed);
	}

	// Work PRs

	workPrs(): WorkPr[] {
		return this.state.work_prs.map(copy);
	}

	/** Record a Work PR, replacing the one with its repo and number, else adding it. */
	putWorkPr(pr: z.input<typeof WorkPrSchema>): WorkPr {
		const parsed = WorkPrSchema.parse({ ...pr, updated_at: now() });
		const at = parsed.number === null ? -1 : this.state.work_prs.findIndex((w) => w.repo === parsed.repo && w.number === parsed.number);
		if (at >= 0) this.state.work_prs[at] = parsed;
		else this.state.work_prs.push(parsed);
		this.changed();
		return copy(parsed);
	}

	followerRequests(): FollowerRequest[] {
		return copy(this.state.follower_requests);
	}

	/** Add a lead's ask for a follower repo, numbered after the last. */
	addFollowerRequest(request: Omit<z.input<typeof FollowerRequestSchema>, 'id'>): FollowerRequest {
		const id = Math.max(0, ...this.state.follower_requests.map((r) => r.id)) + 1;
		const parsed = FollowerRequestSchema.parse({ ...request, id });
		this.state.follower_requests.push(parsed);
		this.changed();
		return copy(parsed);
	}

	changeFollowerRequest(id: number, change: (r: FollowerRequest) => void): FollowerRequest {
		const at = this.state.follower_requests.findIndex((r) => r.id === id);
		if (at < 0) throw new Unknown(`no follower request ${id}`);
		const r = copy(this.state.follower_requests[at]);
		change(r);
		this.state.follower_requests[at] = FollowerRequestSchema.parse(r);
		this.changed();
		return copy(this.state.follower_requests[at]);
	}

	/** Mark a one-time notice sent; true only the first time. */
	noticeOnce(name: string): boolean {
		if (this.state.notices.includes(name)) return false;
		this.state.notices.push(name);
		this.changed();
		return true;
	}

	// The catalog's fingerprint and the settings

	/** Record what the catalog is now; true when it changed. */
	fingerprintCatalog(fingerprint: string): boolean {
		if (fingerprint === this.state.catalog_fingerprint) return false;
		this.state.catalog_fingerprint = fingerprint;
		this.changed();
		return true;
	}

	// Stages

	registeredStages(): Stage[] {
		return this.state.stages.map(copy);
	}

	addStage(stage: Stage): void {
		this.state.stages.push(StageSchema.parse(stage));
		this.changed();
	}

	// The throttle

	throttle(): ThrottleState {
		return copy(this.state.throttle);
	}

	/** Apply change to a copy of the throttle's state and keep it only if it is still valid. */
	changeThrottle(change: (t: ThrottleState) => void): ThrottleState {
		const working = copy(this.state.throttle);
		change(working);
		this.state.throttle = ThrottleStateSchema.parse(working);
		this.changed();
		return copy(this.state.throttle);
	}

	/** Record where it is served from now, returning where it was last served from. */
	servedFrom(root: string | null, machine: string): State['served'] {
		const last = this.state.served ? copy(this.state.served) : null;
		if (last?.root !== root || last?.machine !== machine) {
			this.state.served = { root, machine };
			this.changed();
		}
		return last;
	}

	storedSettings(): Record<string, unknown> {
		return { ...this.state.settings };
	}

	setSettings(changes: Record<string, unknown>): void {
		Object.assign(this.state.settings, changes);
		this.writeConfig();
		for (const listener of this.listeners) listener();
	}
}

/** Keep a copy of a file as it was before an upgrade from its format, named for that format. */
function backup(path: string, format: number): void {
	const name = `${path}.format-${format}.bak`;
	if (!existsSync(name)) copyFileSync(path, name);
}

/** Why a file from a newer coordinator is refused, and which backups an older one left beside it. */
function newer(path: string, format: number): string {
	const prefix = `${basename(path)}.format-`;
	const backups = existsSync(dirname(path)) ? readdirSync(dirname(path)).filter((f) => f.startsWith(prefix)) : [];
	const left = backups.length ? ` Backups beside it: ${backups.join(', ')}; copy the one for format ${FORMAT} or older back over it to use this version.` : '';
	return `${path} is format ${format}, written by a newer coordinator than this one (format ${FORMAT}); upgrade this coordinator to serve it.${left}`;
}
