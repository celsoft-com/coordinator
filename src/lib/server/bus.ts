/** The bus: the typed store of every Session, Message, and Issue, held in memory and saved atomically on every change.
 * Node runs it on one thread, so each method is one uninterrupted step. */

import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
	addressOfIssue,
	IssueSchema,
	isLive,
	LandingSchema,
	WorkPrSchema,
	type WorkPr,
	FollowerRequestSchema,
	type FollowerRequest,
	type Landing,
	issueOrder,
	MessageSchema,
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

export const KEEP_MESSAGES = 5000;

export class Unknown extends Error {}

export function tokenHash(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

const StateSchema = z.object({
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
	/** One-time notices the bus has sent, by name, so a restart never sends one again. */
	notices: z.array(z.string()).default([]),
	/** Each slot's latest Landing, by slot. */
	landings: z.record(z.string(), LandingSchema).default({}),
	/** Every Work PR the bus opened, oldest first. */
	work_prs: z.array(WorkPrSchema).default([]),
	/** Lead agents' asks for follower repos, oldest first. */
	follower_requests: z.array(FollowerRequestSchema).default([]),
	/** Profiles, skill groups, and shared event handlers, by name. */
	skills: SkillsStateSchema.default(() => SkillsStateSchema.parse({}))
});
export type State = z.infer<typeof StateSchema>;

/** A bus saved before every Session was an agent may hold Sessions Sean started himself (kind user); they are dropped. */
function withoutUserSessions(data: Record<string, unknown>): Record<string, unknown> {
	const sessions = data.sessions;
	if (!sessions || typeof sessions !== 'object') return data;
	const kept = Object.fromEntries(
		Object.entries(sessions as Record<string, { kind?: string }>).filter(([, s]) => !(s && s.kind === 'user'))
	);
	return { ...data, sessions: kept };
}

export class Unconverted extends Error {}

/** A bus saved before tracks and slots names each Session's track `key`; loading it would drop every track, so it is
 * refused until converted. */
function refuseUnconverted(path: string, data: Record<string, unknown>): void {
	const sessions = Object.values((data.sessions as Record<string, Record<string, unknown>>) ?? {});
	if (sessions.some((s) => s && 'key' in s && !('track' in s)))
		throw new Unconverted(`${path} names Sessions' tracks "key", from before tracks and slots; convert it before serving it`);
}

const copy = <T>(value: T): T => structuredClone(value);

export class Bus {
	readonly path: string | null;
	private state: State;
	private listeners = new Set<() => void>();

	constructor(path: string | null) {
		this.path = path;
		const raw = path && existsSync(path) ? withoutUserSessions(JSON.parse(readFileSync(path, 'utf8'))) : {};
		if (path) refuseUnconverted(path, raw);
		this.state = StateSchema.parse(raw);
	}

	private changed(): void {
		if (this.path) {
			mkdirSync(dirname(this.path), { recursive: true });
			const tmp = this.path.replace(/\.json$/, '') + '.tmp';
			const fd = openSync(tmp, 'w');
			try {
				writeSync(fd, JSON.stringify(this.state, null, 1));
				fsyncSync(fd);
			} finally {
				closeSync(fd);
			}
			renameSync(tmp, this.path);
		}
		for (const listener of this.listeners) listener();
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

	/** Messages to a slot (or sean) not yet read: they wait there, whichever Session drives the slot. */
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
		return copy(this.state.skills);
	}

	/** Change the profiles, skill groups, and handlers in one step, already checked. */
	changeSkills(change: (s: SkillsState) => void): SkillsState {
		const next = copy(this.state.skills);
		change(next);
		this.state.skills = SkillsStateSchema.parse(next);
		this.changed();
		return copy(this.state.skills);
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

	forgetRepo(name: string): void {
		if (!this.state.repos?.[name]) throw new Unknown(`no repo ${name}`);
		delete this.state.repos[name];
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

	storedSettings(): Record<string, unknown> {
		return { ...this.state.settings };
	}

	setSettings(changes: Record<string, unknown>): void {
		Object.assign(this.state.settings, changes);
		this.changed();
	}
}
