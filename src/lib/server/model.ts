/** The system's records: Sessions, Messages, Issues, and Repos, typed, as the bus keeps them. */

import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import { ISSUE_TYPES, IssueAddress, IssueTitle, Slug } from '../schemas/issue';
import { Repo, splitAt } from '../schemas/repo';
import { LandingMethod, RepoSettingsSchema } from '../schemas/repoSettings';

export { LandingMethod };
import { Branch, Slot, Track, TRACK_RULE } from '../schemas/track';
import { now } from './paths';

/** The user's address on the bus. */
export const USER = 'user';
/** Its address before it was user, still taken from agents started then, and rewritten in stored files. */
export const FORMER_USER = 'sean';
export const BUS = 'bus';
/** the user's console: the one Agent Type the server runs itself, always, outside any slot. Its Port speaks as user. */
export const CONSOLE = 'console';

const branchNames = new Map<string, boolean>();

/** git's own rule for a branch name, asked of git itself. */
export function isBranchName(value: string): boolean {
	let ok = branchNames.get(value);
	if (ok === undefined) {
		try {
			execFileSync('git', ['check-ref-format', '--branch', value], { stdio: 'ignore' });
			ok = true;
		} catch {
			ok = false;
		}
		branchNames.set(value, ok);
	}
	return ok;
}

/** A track as the server takes it: the shared Track schema, then git's own check. */
export function trackOk(value: string): string {
	if (!Track.safeParse(value).success || !isBranchName(value)) throw new Error(TRACK_RULE);
	return value;
}

export { Branch, IssueAddress, IssueTitle, Repo, Slot, Slug, Track };

/** A slot: one repo's place on a track, org/repo@track, where one agent at a time drives that repo's part of the work. */
export function slotName(repo: string, track: string): string {
	return `${repo}@${track}`;
}

/** The repo and track of a slot such as celsoft-com/coordinator@web/login. */
export function parseSlot(value: string): [string, string] {
	if (!Slot.safeParse(value).success) throw new Error(`'${value}' is not a slot, org/repo@track`);
	return splitAt(value, '@');
}

// paused: ended by the throttle when resources ran out, and brought back by it once they recover.
export const SessionState = z.enum(['starting', 'idle', 'working', 'blocked', 'done', 'unknown', 'gone', 'stopped', 'failed', 'paused']);
export type SessionState = z.infer<typeof SessionState>;

/** How much a slot's agent may do without asking the user: gated asks before building and before landing; free asks neither. */
export const Leash = z.enum(['gated', 'free']);
export type Leash = z.infer<typeof Leash>;

/** What an agent asks the user for: its plan approved, its finished work approved to land, or a decision. */
export const AskKind = z.enum(['plan', 'done', 'pr', 'question']);
export type AskKind = z.infer<typeof AskKind>;

/** An agent: a Claude Session the server started in a slot, on its track. Only Sessions the server started are ever recorded. */
export const SessionSchema = z.object({
	id: z.string(),
	track: Track.default('session'),
	type: z.string().nullable().default(null),
	/** A profile it was started with on top of its repo's, by an action or a start naming one; kept when it is brought back up. */
	profile: z.string().nullable().default(null),
	parent: z.string().nullable().default(null),
	task: z.string().nullable().default(null),
	repo: z.string().nullable().default(null),
	cwd: z.string().nullable().default(null),
	pane: z.string().nullable().default(null),
	workspace: z.string().nullable().default(null),
	token: z.string().nullable().default(null),
	state: SessionState.default('starting'),
	/** Which part of its work the slot is in, from the Stage registry (stages.ts); carried to the slot's next agent. */
	stage: z.string().default('planning'),
	/** The stage's description: the agent's own words on what it is doing. */
	status: z.string().nullable().default(null),
	status_at: z.string().nullable().default(null),
	/** When Herdr last saw it come to rest (idle or done), or null while it works. */
	idle_since: z.string().nullable().default(null),
	/** How many turns Herdr has seen it finish since it started, for Reminders. */
	turns: z.number().int().default(0),
	started: z.string().default(() => now()),
	ended: z.string().nullable().default(null),
	adopted: z.boolean().default(false),
	/** The page has offered to clean it up once it ended, so it never offers again. */
	cleanup_offered: z.boolean().default(false),
	leash: Leash.default('gated'),
	/** The slot's own Properties, set by anyone with slot_property, shown under its fixed ones. */
	properties: z.array(z.object({ name: z.string(), value: z.string(), link: z.string().nullable().default(null), by: z.string(), at: z.string() })).default([]),
	/** The slot's Badges, set by anyone with slot_badge, shown beside its state and stage. */
	badges: z.array(z.object({ name: z.string(), label: z.string(), tone: z.enum(['neutral', 'info', 'success', 'warning', 'danger']).catch('neutral'), by: z.string(), at: z.string() })).default([]),
	/** After its work lands the agent stays up, instead of the bus ending it. */
	keep_open: z.boolean().default(false),
	/** When it last reported its work landed; the bus ends it once it comes to rest, unless keep_open. */
	landed_at: z.string().nullable().default(null),
	/** The slot the user gave control of this one: its bus messages count as theirs. */
	lead: z.string().nullable().default(null),
	/** Its last landing, held back while its followers work: the issue closes and the agent ends once they are all done. */
	finishing: z.object({ link: z.string().nullable(), note: z.string().nullable(), about: z.string().nullable(), commit: z.string().nullable(), also: z.array(z.string()).default([]) })
		.nullable().default(null)
});
export type Session = z.infer<typeof SessionSchema>;
export type SessionInput = z.input<typeof SessionSchema>;

export function session(fields: SessionInput): Session {
	return SessionSchema.parse(fields);
}

/** Its slot, org/repo@track, which Messages and issues use; none for a Session outside a repo. */
export function slotOf(s: Session): string | null {
	return s.repo ? slotName(s.repo, s.track) : null;
}

/** Whose Messages a Session reads: its slot's, or the user's for the console. */
/** A Message that never wakes an agent: a catalog change, or a Reminder (a turn_ended event), which its hook tells it of on its
 * next turn and which never keeps a landed agent up. */
export function isQuiet(m: Message): boolean {
	return m.type === 'catalog' || isReminder(m);
}

/** A Reminder: the event Message carrying turn_ended's handlers. */
export function isReminder(m: Message): boolean {
	return m.type === 'event' && (m.body as { name?: string }).name === 'turn_ended';
}

export function inboxOf(s: Session): string | null {
	return s.type === CONSOLE && !s.repo ? USER : slotOf(s);
}

/** Every slot the bus still knows until it is forgotten, each once: its live agent, else its latest. */
export function latestPerSlot(sessions: Session[]): Session[] {
	const slots = new Map<string, Session>();
	for (const s of sessions) {
		const slot = slotOf(s);
		if (!slot) continue;
		const other = slots.get(slot);
		const later = (a: Session, b: Session) => Number(isLive(a)) - Number(isLive(b)) || cmp(a.started, b.started);
		if (!other || later(s, other) > 0) slots.set(slot, s);
	}
	return [...slots.values()];
}

/** The slots a slot leads, each once, in order. */
export function followersOf(sessions: Session[], lead: string): string[] {
	return latestPerSlot(sessions)
		.filter((s) => s.lead === lead)
		.map((s) => slotOf(s)!)
		.sort();
}

/** The followers of a lead that are not done yet: done is landed, as the last thing they did. */
export function unfinishedFollowers(sessions: Session[], lead: string): string[] {
	const latest = new Map(latestPerSlot(sessions).map((s) => [slotOf(s)!, s]));
	return followersOf(sessions, lead).filter((f) => latest.get(f)?.stage !== 'landed');
}

/** Whether follower already leads lead, at any depth, so making it lead's follower would close a loop. */
export function leadsAtAnyDepth(sessions: Session[], follower: string, lead: string): boolean {
	const leadOf = new Map(latestPerSlot(sessions).map((s) => [slotOf(s)!, s.lead]));
	const seen = new Set<string>();
	for (let at: string | null | undefined = lead; at && !seen.has(at); at = leadOf.get(at)) {
		if (at === follower) return true;
		seen.add(at);
	}
	return false;
}

export function isLive(s: Session): boolean {
	return s.ended === null;
}

export function ageSeconds(s: Session): number {
	return (Date.now() - Date.parse(s.started)) / 1000;
}

/** The slot's open ask: its latest Message sent, when that is an ask, since anything it sends after asking shows it was
 * answered and carried on. */
export function openAsk(messages: Message[], slot: string): Message | null {
	for (let i = messages.length - 1; i >= 0; i--) if (messages[i].from === slot) return messages[i].type === 'ask' ? messages[i] : null;
	return null;
}

export const MessageSchema = z.object({
	id: z.number().int(),
	at: z.string().default(() => now()),
	from: z.string(),
	to: z.string(),
	type: z.string(),
	body: z.record(z.string(), z.any()),
	delivered: z.string().nullable().default(null),
	started: z.string().nullable().default(null),
	/** For a Message from the user: the door it came through, the page, the CLI, or a Landing Script run. */
	via: z.string().nullable().default(null)
});
export type Message = z.infer<typeof MessageSchema>;

export function issueAddress(repo: string, slug: string): string {
	return `${repo}#${slug}`;
}

/** The repo and slug of an issue address such as celsoft-com/coordinator#fix-login. */
export function parseIssue(value: string): [string, string] {
	if (!IssueAddress.safeParse(value).success) throw new Error(`'${value}' is not an issue, org/repo#slug`);
	return splitAt(value, '#');
}

/** Open: free, no slot holds it. Held: a slot holds it. Closed: ended. The bus derives it from the holder (see IssueSchema). */
export const IssueState = z.enum(['open', 'held', 'closed']);
export type IssueState = z.infer<typeof IssueState>;

/** What kind of work an issue is: something broken, something new, work to do, or upkeep. */
export const IssueType = z.enum(ISSUE_TYPES);
export type IssueType = z.infer<typeof IssueType>;

/** Where an issue moves in its repo's order of open issues. */
export const IssueMove = z.enum(['top', 'up', 'down']);
export type IssueMove = z.infer<typeof IssueMove>;

export const NoteSchema = z.object({ by: z.string(), at: z.string().default(() => now()), text: z.string() });
export type Note = z.infer<typeof NoteSchema>;

/** A slot asking the issue's live holder to hand it over. */
/** How short memory is: ok, soft (short: new work held, idle agents closed), or hard (nearly out: working agents paused). */
export const ThrottleLevel = z.enum(['ok', 'soft', 'hard']);
export type ThrottleLevel = z.infer<typeof ThrottleLevel>;

/** New work the throttle held while resources were short: an agent's start, or bringing a stopped slot back up. */
export const HeldSchema = z.object({
	id: z.number().int(),
	kind: z.enum(['start', 'bring_up']),
	sender: z.string(),
	body: z.record(z.string(), z.any()),
	at: z.string().default(() => now())
});
export type Held = z.infer<typeof HeldSchema>;

/** The throttle's state, kept on the bus so a restart carries on: its level, the work it holds, the agent it has asked to
 * pause, its last action in words, and the conditions the user has been told of. */
export const ThrottleStateSchema = z.object({
	level: ThrottleLevel.default('ok'),
	held: z.array(HeldSchema).default([]),
	next_held: z.number().int().default(1),
	pausing: z.object({ slot: z.string(), session: z.string(), asked: z.string() }).nullable().default(null),
	last: z.string().nullable().default(null),
	told: z.array(z.string()).default([])
});
export type ThrottleState = z.infer<typeof ThrottleStateSchema>;

/** One of an issue's plans: its name, the link to its plan page, who recorded it and when, and when the user approved it, null
 * until they do. An issue has as many as its work needs, such as one per phase; the link tells them apart. */
export const PlanSchema = z.object({
	name: z.string().default('Plan'),
	link: z.string(),
	by: z.string(),
	at: z.string().default(() => now()),
	approved_at: z.string().nullable().default(null),
	/** The version of the document it links to that the user approved, when it links to one. */
	approved_version: z.number().int().nullable().default(null)
});
export type Plan = z.infer<typeof PlanSchema>;

export const RequestSchema = z.object({ by: z.string(), reason: z.string(), at: z.string().default(() => now()) });

/** A piece of work in one repo, named by a slug unique in that repo, held by at most one slot of that repo. Its state is
 * enforced on every parse: closed stays closed and holds nothing, otherwise held exactly when a slot holds it. */
export const IssueSchema = z
	.object({
		repo: Repo,
		slug: Slug,
		title: z.string(),
		type: IssueType.default('task'),
		description: z.string().default(''),
		state: IssueState.default('open'),
		/** When it last entered its state; held and closed issues list by it, newest first. */
		state_at: z.string().nullable().default(null),
		opened_by: z.string(),
		opened_at: z.string().default(() => now()),
		rank: z.number().int().default(0),
		holder: Slot.nullable().default(null),
		request: RequestSchema.nullable().default(null),
		comments: z.array(NoteSchema).default([]),
		/** Its plans, oldest first. */
		plans: z.array(PlanSchema).default([]),
		/** The single plan an issue kept before it had many, carried into plans on load. */
		plan: PlanSchema.nullable().optional(),
		closed_by: z.string().nullable().default(null),
		closed_at: z.string().nullable().default(null),
		closing_note: z.string().nullable().default(null),
		/** Closed through a landing (land with end, or landed), the only close that frees the issues waiting on it. */
		landed: z.boolean().default(false),
		/** The issues it depends on, in any repo: it is blocked while any of them has not landed. */
		blocked_by: z.array(IssueAddress).default([]),
		/** Repos whose slots on its holder's track follow the holder, brought up when it is started or passed; the user's word alone. */
		followers: z.array(Repo).default([]),
		/** Links to the issue's work outside the bus, oldest first, such as its ticket. */
		links: z.array(z.object({ label: z.string(), url: z.string(), by: z.string(), at: z.string() })).default([])
	})
	.transform(({ plan, ...i }) => {
		const state: IssueState = i.state === 'closed' ? 'closed' : i.holder ? 'held' : 'open';
		return {
			...i, plans: i.plans.length || !plan ? i.plans : [plan], state, holder: state === 'closed' ? null : i.holder, landed: state === 'closed' && i.landed,
			state_at: i.state_at ?? i.closed_at ?? i.opened_at
		};
	});
export type Issue = z.infer<typeof IssueSchema>;

/** A few of a repo's free issues one agent should do together, and why, as the model read them. */
export const IssueGroupSchema = z.object({ issues: z.array(Slug).min(2), why: z.string() });
export type IssueGroup = z.infer<typeof IssueGroupSchema>;

/** A repo's issues as last grouped on the user's ask: when, every issue weighed, and the groups found among them. */
export const GroupingSchema = z.object({ at: z.string(), weighed: z.array(Slug), groups: z.array(IssueGroupSchema) });
export type Grouping = z.infer<typeof GroupingSchema>;

/** A repo the bus keeps: where its main checkout is and its default branch. Its branches and worktrees are git's, read
 * when asked, never stored. */
export const RepoSchema = z.object({
	repo: Repo,
	path: z.string(),
	default_branch: Branch,
	added: z.string().default(() => now()),
	added_by: z.string(),
	/** Found by the one-time import of the clones under the development folder, rather than added. */
	imported: z.boolean().default(false),
	/** Its settings, each a Field Schema in repoSettings.ts, set by the user with repo_settings. */
	settings: RepoSettingsSchema.default(() => RepoSettingsSchema.parse({}))
});
export type Repo = z.infer<typeof RepoSchema>;


/** A GitHub login the bus keeps: the SSH key it pushes with, the identity it commits as, and the orgs whose repos use it.
 * An org has at most one login; the token stays in gh's keyring. */
export const LoginSchema = z.object({
	login: z.string(),
	/** The private key's path, anchored when stored. */
	ssh_key: z.string(),
	name: z.string(),
	email: z.string(),
	orgs: z.array(z.string()).default([]),
	added: z.string().default(() => now()),
	/** Found by the one-time import from the github skill's global gh-org keys, rather than added. */
	imported: z.boolean().default(false)
});
export type Login = z.infer<typeof LoginSchema>;

/** Where a Landing is: landing (checking and pushing), pr_open (waiting for its merge), landed, refused (a check failed,
 * nothing pushed), failed (a push or GitHub refused it), closed (its PR closed unmerged), dry_run (a Sandbox's, nothing pushed). */
export const LandingState = z.enum(['landing', 'pr_open', 'landed', 'refused', 'failed', 'closed', 'dry_run']);
export type LandingState = z.infer<typeof LandingState>;

/** A slot's latest attempt to land its work through the bus; one per slot, replaced by its next. */
export const LandingSchema = z.object({
	slot: z.string(),
	repo: z.string(),
	branch: z.string(),
	/** The slot's last landing: it closes the issue and ends the agent once it rests. */
	end: z.boolean().default(false),
	method: LandingMethod.nullable().default(null),
	/** The commit checked, and the default branch's commit it sat on. */
	commit: z.string().nullable().default(null),
	base: z.string().nullable().default(null),
	commits: z.array(z.string()).default([]),
	title: z.string().default(''),
	body: z.string().default(''),
	/** Its Change Summary as the agent's latest land wrote it: one line, what was built, and what was hard. */
	summary: z.string().default(''),
	built: z.string().default(''),
	challenges: z.string().default(''),
	/** The bus asked the slot to rebase (behind, moved, or conflicting), and whether a land since changed the summary. */
	rebase: z.boolean().default(false),
	revised: z.boolean().default(false),
	/** Once landed, the id of its Change Summary in the repo's history. */
	change: z.number().int().nullable().default(null),
	about: z.string().nullable().default(null),
	/** Other issues the slot holds that this landing finishes, closed with about. */
	also: z.array(z.string()).default([]),
	state: LandingState.default('landing'),
	reason: z.string().nullable().default(null),
	link: z.string().nullable().default(null),
	pr: z.number().int().nullable().default(null),
	account: z.string().nullable().default(null),
	/** What the PR watcher has already told the slot: review and comment ids, the checks' last state, and mergeability. */
	seen: z.array(z.string()).default([]),
	checks: z.string().nullable().default(null),
	mergeable: z.string().nullable().default(null),
	/** When the PR last changed on GitHub, and when the watcher last asked. */
	touched_at: z.string().nullable().default(null),
	polled_at: z.string().nullable().default(null),
	/** During landing's last run: when, how it ended, and its output's last line. */
	during: z.object({ at: z.string(), ok: z.boolean(), note: z.string() }).nullable().default(null),
	at: z.string().default(() => now()),
	updated_at: z.string().default(() => now())
});
export type Landing = z.infer<typeof LandingSchema>;

/** One landing that reached a repo's default branch, kept forever in the repo's history: what its agent said was built and
 * what was hard, linked to its PR (1:1 with a merged PR) or its commit. Numbered from 1 in each repo, oldest first. */
export const ChangeSchema = z.object({
	id: z.number().int(),
	repo: z.string(),
	slot: z.string(),
	title: z.string(),
	summary: z.string(),
	built: z.string(),
	challenges: z.string(),
	about: z.string().nullable(),
	method: LandingMethod,
	link: z.string(),
	pr: z.number().int().nullable(),
	commit: z.string().nullable(),
	commits: z.number().int(),
	revised: z.boolean(),
	at: z.string()
});
export type Change = z.infer<typeof ChangeSchema>;

/** Where a Work PR is: open (the bus opened it), closed (the bus closed it with pr_close), dry_run (a Sandbox's, nothing sent).
 * The bus never asks GitHub about it after, so a merge or a close on GitHub is not seen here. */
export const WorkPrState = z.enum(['open', 'closed', 'dry_run']);
export type WorkPrState = z.infer<typeof WorkPrState>;

/** A lead agent's ask for a follower repo of its own slot, held until the user approves or declines it. */
export const FollowerRequestState = z.enum(['pending', 'approved', 'declined']);
export const FollowerRequestSchema = z.object({
	id: z.number().int(),
	lead: Slot,
	repo: Repo,
	type: z.string(),
	task: z.string(),
	existing: z.boolean().default(false),
	state: FollowerRequestState.default('pending'),
	note: z.string().nullable().default(null),
	at: z.string().default(() => now()),
	answered_at: z.string().nullable().default(null)
});
export type FollowerRequest = z.infer<typeof FollowerRequestSchema>;

/** A PR an agent opened with pr as a step of its work, never a landing: the record that tells it from a landing PR. */
export const WorkPrSchema = z.object({
	slot: z.string(),
	repo: z.string(),
	head: z.string(),
	base: z.string(),
	title: z.string(),
	about: z.string().nullable().default(null),
	number: z.number().int().nullable().default(null),
	link: z.string().nullable().default(null),
	account: z.string().nullable().default(null),
	state: WorkPrState.default('open'),
	reason: z.string().nullable().default(null),
	at: z.string().default(() => now()),
	updated_at: z.string().default(() => now())
});
export type WorkPr = z.infer<typeof WorkPrSchema>;

export function issue(fields: z.input<typeof IssueSchema>): Issue {
	return IssueSchema.parse(fields);
}

export function addressOfIssue(i: Issue): string {
	return issueAddress(i.repo, i.slug);
}

const STATE_ORDER: Record<IssueState, number> = { open: 0, held: 1, closed: 2 };

/** Its place among its repo's issues: by repo, then open before held before closed; open issues by rank, then when opened;
 * held and closed by when they entered their state, newest first. */
export function issueOrder(a: Issue, b: Issue): number {
	return (
		cmp(a.repo.toLowerCase(), b.repo.toLowerCase()) ||
		STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
		(a.state === 'open' ? a.rank - b.rank || cmp(a.opened_at, b.opened_at) : cmp(b.state_at, a.state_at))
	);
}

/** Not yet closed: open or held. */
export const unclosed = (i: Issue): boolean => i.state !== 'closed';

/** The issues it still waits on: each one it depends on that has not landed (an issue the bus no longer has counts as unlanded). */
export const waitingOn = (i: Issue, find: (address: string) => Issue | null | undefined): string[] => i.blocked_by.filter((b) => !find(b)?.landed);

/** Plain code-point order, as Python sorts strings, never the locale's. */
export function cmp(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/** The system will not do what was asked; the text says why. Every refusal the bus answers with is one of these. */
export class Refused extends Error {
	readonly refusal = true;
}

export function isRefusal(e: unknown): e is Error {
	return e instanceof Error && (e as { refusal?: boolean }).refusal === true;
}

/** A body that does not match its schema, as a refusal naming each field and what is wrong with it. */
export function invalid(prefix: string, error: z.ZodError): Refused {
	return new Refused(
		prefix + error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')
	);
}
export { now } from './paths';
