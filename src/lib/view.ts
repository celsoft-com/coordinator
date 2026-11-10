/** What the page polls from state.json, and the small helpers its views share. */

import type { IssueType } from './schemas/issue';
import type { ProfilesView } from './schemas/profiles';
import type { RepoSettings } from './schemas/repoSettings';
import type { SecretsView } from './schemas/secrets';

/** An issue type as its badge reads, with its tone: bugs warn, features stand out, the rest stay neutral. */
export const TYPE_BADGE: Record<IssueType, { label: string; tone: 'warning' | 'info' | 'neutral' }> = {
	bug: { label: 'Bug', tone: 'warning' },
	feature: { label: 'Feature', tone: 'info' },
	task: { label: 'Task', tone: 'neutral' },
	chore: { label: 'Chore', tone: 'neutral' }
};

export type IssueState = 'open' | 'held' | 'closed';

/** An issue state as its badge reads: open work stands out as free, held work as taken, closed fades. */
export const STATE_BADGE: Record<IssueState, { label: string; tone: 'success' | 'accent' | 'neutral' }> = {
	open: { label: 'Open', tone: 'success' },
	held: { label: 'Held', tone: 'accent' },
	closed: { label: 'Closed', tone: 'neutral' }
};

export interface SessionView {
	id: string;
	track: string;
	type: string | null;
	/** The profile it was started with on top of its repo's, by a profile's button or a start naming one. */
	profile?: string | null;
	parent: string | null;
	task: string | null;
	repo: string | null;
	pane: string | null;
	state: string;
	/** Which part of its work the slot is in, from the Stage registry; Herdr's state says whether it is busy now. */
	stage: string;
	/** The stage's description, in the agent's words. */
	status: string | null;
	status_at: string | null;
	started: string;
	ended: string | null;
	slot: string | null;
	started_ids: string[];
	leash: 'gated' | 'free';
	keep_open: boolean;
	properties: { name: string; value: string; link: string | null; by: string; at: string }[];
	badges: { name: string; label: string; tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; by: string; at: string }[];
	/** The slot the user gave control of this one, and the slots this one leads. */
	lead: string | null;
	followers: string[];
	/** What it waits on the user for, while it does. */
	ask: { id: number; at: string; kind: 'plan' | 'done' | 'pr' | 'question'; text: string; about: string | null } | null;
	idle_since: string | null;
	/** At rest past the Idle warning, with nothing asked and nothing unread. */
	quiet: boolean;
	/** Its latest Landing through the bus, or null when it has none. */
	landing: LandingView | null;
	/** The Work PRs it opened with pr, newest first. */
	work_prs: WorkPrView[];
	/** Its asks for follower repos of its own slot, waiting on the user. */
	follower_requests: { id: number; repo: string; type: string; task: string; existing: boolean; at: string }[];
	/** Its landing waits on these followers before its issue closes. */
	waits_on: string[];
}

export type WorkPrState = 'open' | 'closed' | 'dry_run';

export interface WorkPrView {
	repo: string;
	head: string;
	base: string;
	title: string;
	about: string | null;
	number: number | null;
	link: string | null;
	state: WorkPrState;
	reason: string | null;
	at: string;
}

/** A Work PR's state as its badge reads; the bus never follows it after it opens, so open means opened. */
export const WORK_PR_BADGE: Record<WorkPrState, { label: string; tone: 'info' | 'neutral' }> = {
	open: { label: 'Opened', tone: 'info' },
	closed: { label: 'Closed', tone: 'neutral' },
	dry_run: { label: 'Dry run', tone: 'neutral' }
};

export type LandingState = 'landing' | 'pr_open' | 'landed' | 'refused' | 'failed' | 'closed' | 'dry_run';

export interface LandingView {
	state: LandingState;
	method: 'push' | 'pr' | null;
	title: string;
	reason: string | null;
	link: string | null;
	pr: number | null;
	commits: string[];
	/** The one-line summary its latest land gave, and once landed its Change Summary's id in the repo's history. */
	summary: string;
	revised: boolean;
	change: number | null;
	repo: string;
	during: { at: string; ok: boolean; note: string } | null;
	updated_at: string;
}

/** A Landing's state as its badge reads: under way and waiting inform, landed succeeds, refusals and failures warn. */
export const LANDING_BADGE: Record<LandingState, { label: string; tone: 'info' | 'success' | 'warning' | 'neutral' }> = {
	landing: { label: 'Landing', tone: 'info' },
	pr_open: { label: 'PR open', tone: 'info' },
	landed: { label: 'Landed', tone: 'success' },
	refused: { label: 'Refused', tone: 'warning' },
	failed: { label: 'Failed', tone: 'warning' },
	closed: { label: 'PR closed', tone: 'neutral' },
	dry_run: { label: 'Dry run', tone: 'neutral' }
};

/** A repo's Landing Method as the user picks it. */
/** An ask's kind as the user reads it. */
export const ASK_LABEL: Record<'plan' | 'done' | 'pr' | 'question', string> = { plan: 'Plan to approve', done: 'Ready to land', pr: 'PR to open', question: 'Question' };

/** The plan an agent's plan ask is about: its issue's latest plan not yet approved, else its latest. */
export function askedPlan(issues: IssueView[], ask: SessionView['ask']): { issue: IssueView; plan: IssueView['plans'][number] } | null {
	if (ask?.kind !== 'plan' || !ask.about) return null;
	const issue = issues.find((i) => i.address === ask.about);
	const plan = issue && (issue.plans.findLast((p) => !p.approved_at) ?? issue.plans.at(-1));
	return issue && plan ? { issue, plan } : null;
}

export interface TrackNode {
	name: string;
	path: string;
	sessions: string[];
	children: TrackNode[];
}

export interface MessageView {
	id: number;
	at: string;
	from: string;
	to: string;
	type: string;
	text: string;
	about: string | null;
	delivered: string | null;
}

export interface IssueView {
	repo: string;
	slug: string;
	title: string;
	type: IssueType;
	description: string;
	state: IssueState;
	state_at: string;
	opened_by: string;
	opened_at: string;
	holder: string | null;
	request: { by: string; reason: string } | null;
	comments: { by: string; at: string; text: string }[];
	plans: { name: string; link: string; by: string; at: string; approved_at: string | null; approved_version: number | null }[];
	/** The documents it holds, newest first. */
	docs: DocView[];
	closed_by: string | null;
	closing_note: string | null;
	/** Closed through a landing, so its dependents may go ahead. */
	landed: boolean;
	/** The issues it depends on, in any repo. */
	blocked_by: string[];
	/** Some issue it depends on has not landed. */
	blocked: boolean;
	/** Repos whose slots on its holder's track follow the holder. */
	followers: string[];
	/** Links to its work outside the bus, such as its ticket. */
	links: { label: string; url: string; by: string; at: string }[];
	address: string;
}

/** How an issue stands as a blocker: landed frees its dependents, anything else holds them. */
export function blockerBadge(i: IssueView | undefined): { label: string; tone: 'success' | 'accent' | 'warning' | 'danger' } {
	if (!i) return { label: 'Unknown', tone: 'danger' };
	if (i.landed) return { label: 'Landed', tone: 'success' };
	if (i.state === 'closed') return { label: 'Closed, not landed', tone: 'danger' };
	return { label: STATE_BADGE[i.state].label, tone: i.state === 'held' ? 'accent' : 'warning' };
}

/** The lead of each slot the page shows, null for none, undefined for a slot it does not show. */
export const leadOfIn = (st: PageState) => (slot: string): string | null | undefined => {
	const id = st.slots[slot];
	return id === undefined ? undefined : (st.sessions[id]?.lead ?? null);
};

/** The issues that name this one in their blocked_by. */
export const waitersOf = (issues: IssueView[], address: string) => issues.filter((i) => i.blocked_by.includes(address));

/** The issues this one still waits on: every blocker that has not landed. */
export const waitingOn = (issues: IssueView[], i: IssueView) =>
	i.blocked_by.filter((b) => !issues.find((x) => x.address === b)?.landed);

/** A repo the bus keeps, with what it knows of it. */
export interface RepoSummary {
	repo: string;
	path: string;
	default_branch: string;
	added: string;
	added_by: string;
	imported: boolean;
	/** Its settings by name, each as its Field Schema in repoSettings.ts stores it (landing: null until the user picks it). */
	settings: RepoSettings;
	/** Its secrets' names and states, read from its checkout by the server; never a value. */
	secrets: SecretsView;
	live: number;
	slots: number;
	open_issues: number;
	/** Its checkout's default branch when it is behind origin's and could not be fast-forwarded; null when it is current. */
	checkout: StaleCheckout | null;
}

/** A checkout left behind origin's default branch, read from git, so it shows until it is fixed: why, and how to clear it. */
export interface StaleCheckout {
	/** The folder that has the default branch checked out. */
	at: string;
	behind: number;
	/** What stops the fast-forward, naming the files or branch. */
	why: string;
	/** How to clear it, as commands to run in that folder. */
	fix: string;
}

/** The banner's line for each repo whose checkout is behind origin and could not be fast-forwarded. */
export function checkoutNotices(repos: RepoSummary[]): Notice[] {
	return repos.filter((r) => r.checkout).map((r) => ({
		kind: 'checkout', key: `checkout:${r.repo}`, tone: 'warning', href: repoHash(r.repo),
		title: `${r.repo} checkout behind`,
		text: `Its ${r.default_branch} at ${r.checkout!.at} is ${r.checkout!.behind} behind origin and was not fast-forwarded: ${r.checkout!.why}. ${r.checkout!.fix} The bus retries every minute.`
	}));
}

export interface BranchView {
	name: string;
	sha: string;
	subject: string;
	date: string;
	upstream: string | null;
	ahead: number;
	behind: number;
	unpushed: number;
	default: boolean;
	worktree: string | null;
	slot: { slot: string; session: string; live: boolean; state: string; stage: string; holds: string[] } | null;
}

/** A repo's page, as the repos Message Type answers for one repo: its branches and worktrees read from git. */
export interface RepoDetail extends RepoSummary {
	remote: string | null;
	branches: BranchView[];
	unknown_worktrees: { path: string; head: string; branch: string | null; date: string | null }[];
	issues: { issue: string; title: string; state: IssueState; holder: string | null; blocked: boolean }[];
}

/** A page of a repo's Change Summaries, newest first, as the changes Message Type answers; more when older ones remain. */
export interface ChangesPage {
	changes: ChangeView[];
	more: boolean;
}

/** One landing's Change Summary, as the agent wrote it with land: what was built and what was hard, linked to its PR or commit. */
export interface ChangeView {
	id: number;
	title: string;
	summary: string;
	built: string;
	challenges: string;
	slot: string;
	about: string | null;
	method: 'push' | 'pr';
	link: string;
	pr: number | null;
	commit: string | null;
	commits: number;
	revised: boolean;
	at: string;
}

export interface SettingView {
	name: string;
	label: string;
	description: string;
	type: 'string' | 'boolean' | 'integer';
	value: string | boolean | number;
}

/** The machine's resources, in GB except load. */
export interface Resources {
	memory: { available: number; total: number };
	swap: number;
	disk: { free: number; total: number };
	load: { now: number; cores: number };
}

/** The banner's line for each record file in the Home that could not be read. */
export function recordNotices(problems: { file: string; detail: string }[]): Notice[] {
	return problems.map((p) => ({
		kind: 'record', key: `record:${p.file}`, tone: 'warning', href: '#skills',
		title: `${p.file} skipped`,
		text: p.file.startsWith('.coord/')
			? `It could not be read: ${p.detail}. Fix the file, then restart the server to read it.`
			: `${p.detail}. Fix it in the Repo: its Profiles are read again each time its checkout moves.`
	}));
}

/** One line of the banner: a condition in force, what it means, and what the throttle is doing about it. */
export interface Notice {
	kind: 'soft' | 'hard' | 'recovering' | 'disk' | 'load' | 'stuck' | 'off' | 'checkout' | 'record';
	/** Unique among the banner's lines when a kind shows more than once; the kind otherwise. */
	key?: string;
	tone: 'info' | 'warning' | 'danger';
	title: string;
	text: string;
	/** Where its title links, when it is about one thing. */
	href?: string;
}

export interface HeldView {
	id: number;
	kind: 'start' | 'bring_up';
	sender: string;
	what: string;
	at: string;
}

export interface ThrottleView {
	level: 'ok' | 'soft' | 'hard';
	on: boolean;
	notices: Notice[];
	held: HeldView[];
	/** Where each bar's limits fall, as a percent of the bar: memory and swap soft then hard, disk low. */
	marks: { memory: [number, number]; swap: [number, number]; disk: [number] };
}

/** A GitHub login the bus keeps: its SSH key, the commit name and email it signs with, the orgs that use it, and what the
 * server found when it last checked it. */
export interface LoginView {
	login: string;
	ssh_key: string;
	name: string;
	email: string;
	orgs: string[];
	added: string;
	imported: boolean;
	/** ok, or what is wrong, or null before its first check: the key file missing, no gh token for the login, or GitHub signing the key in as another. */
	check: { ok: boolean; text: string; at: string } | null;
}

/** A repo's issues as last grouped: when, every issue weighed, and the groups one agent should do together, by address. */
export interface GroupingView {
	at: string;
	weighed: string[];
	groups: { issues: string[]; why: string }[];
}

/** The group the issue was put in, with the others in it and why; null when it stands alone or was never weighed. */
export function groupOf(groupings: Record<string, GroupingView>, i: IssueView): { with: string[]; why: string } | null {
	const g = groupings[i.repo]?.groups.find((x) => x.issues.includes(i.address));
	return g ? { with: g.issues.filter((a) => a !== i.address), why: g.why } : null;
}

export interface PageState {
	tree: TrackNode[];
	sessions: Record<string, SessionView>;
	slots: Record<string, string>;
	messages: MessageView[];
	inbox: MessageView[];
	bus: string;
	issues: IssueView[];
	/** Each repo's issues as last grouped on the user's ask, by repo. */
	groupings: Record<string, GroupingView>;
	types: { name: string; description: string }[];
	repos: RepoSummary[];
	logins: LoginView[];
	/** The private keys in ~/.ssh that have a .pub beside them, to pick a login's key from. */
	ssh_keys: string[];
	/** The GitHub logins gh is signed in as, to add one from. */
	gh_accounts: string[];
	/** gh's web sign-in while the page runs one: its one-time code while it waits, the login it got once done. */
	sign_in: { state: 'waiting' | 'done' | 'failed'; code: string | null; url: string | null; login: string | null; text: string | null } | null;
	/** The profiles, skill groups, and instructions on the bus, and the skills they may name. */
	profiles: ProfilesView;
	settings: SettingView[];
	resources: Resources | null;
	throttle: ThrottleView;
	/** The user's console, while the setting keeps it running. */
	console: SessionView | null;
}

/** A document the bus keeps and serves for its scope, an issue: its name, unique in the issue, and its newest version. */
export interface DocView {
	/** Its identity, scope and name: org/repo#slug/name. */
	address: string;
	name: string;
	title: string;
	/** The slot that published it, or user. */
	by: string;
	/** Its newest version. */
	version: number;
	/** Every version it has, oldest first. */
	versions: number[];
	created_at: string;
	updated_at: string;
	/** Its own page's path, which a plan linking to it keeps as its link. */
	path: string;
	/** Its own page, the link agents hand out: the same header and frame without the sidebar. */
	link: string;
	/** Where the frame loads its files from, behind the document's own file key. */
	frame: string;
}

export const docHash = (id: string) => `#d=${encodeURIComponent(id)}`;

export const stateOf = (s: SessionView) => s.state || 'unknown';
export const when = (t: string | null) => (t ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
export const repoOf = (s: SessionView) => s.repo || 'no repo';
export const issueHash = (i: string) => '#i=' + encodeURIComponent(i);
export const repoHash = (r: string) => '#r=' + encodeURIComponent(r);
/** A repo's page with one of its Change Summaries opened; a repo's name never holds a tilde. */
export const changeHash = (r: string, id: number) => repoHash(r) + '~' + id;
/** A kept repo's page on GitHub: every repo is named by its GitHub org/repo. */
export const repoGithubUrl = (r: string) => `https://github.com/${r}`;
export const repoSettingsHash = (r: string) => '#rs=' + encodeURIComponent(r);
/** A slot's Secrets view: its worktree's .env.secrets. */
/** A repo's Secrets view: its main checkout's .env.secrets. */
export const repoSecretsHash = (r: string) => '#rk=' + encodeURIComponent(r);
export const slotSecretsHash = (slot: string) => '#ss=' + encodeURIComponent(slot);
export const sessionHash = (id: string) => '#s=' + encodeURIComponent(id);

/** An agent still starting after 20 seconds is likely waiting on Claude's folder trust screen. */
export const waiting = (s: SessionView) => !s.ended && s.state === 'starting' && Date.now() - new Date(s.started).getTime() > 20000;

/** How long ago, in the largest whole unit: 14 minutes ago, 3 weeks ago. */
export function ago(t: string | null, at = Date.now()): string {
	if (!t) return '';
	const seconds = Math.max(0, (at - new Date(t).getTime()) / 1000);
	const units: [string, number][] = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
	for (const [unit, size] of units) {
		const n = Math.floor(seconds / size);
		if (n >= 1) return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
	}
	return 'just now';
}

export function hashOf(hash: string, kind: string): string {
	const match = hash.match(new RegExp('^#' + kind + '=(.+)$'));
	return match ? decodeURIComponent(match[1]) : '';
}
