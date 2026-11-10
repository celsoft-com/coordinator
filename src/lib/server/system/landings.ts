/** Landings: the one way agents' work reaches GitHub. The server checks a slot's branch and lands the commit it checked as
 * the repo's Landing Method says, pushes a slot's own branch on request, watches each open landing PR until it merges or
 * closes, opens and closes Work PRs (PRs that are part of an agent's work, never a landing, and never watched), and passes
 * agents the GitHub reads it allows. Nothing pushes unless the server was told it may (the live bus). */

import { dirname, join } from 'node:path';
import type { Bus } from '../bus';
import { Changes } from '../changes';
import { COMMAND_TIMEOUT_MS, failure, runScript, type CommandRun } from '../commands';
import { RunTokens } from '../runTokens';
import { GitHub, GitHubError, RateLimited, type GitHubApi, type PrState } from '../github';
import { get } from '../log';
import { now, Refused, USER, type Landing, type Repo, type Session, type WorkPr } from '../model';
import { Repos } from '../repos';
import { BUILDING, LANDING, PR_OPEN } from '../stages';
import { Checkouts } from './checkouts';
import type { Config } from './config';

const LOG = get('landings');
/** How long land waits to answer with the outcome before saying it is told by message instead. */
const ANSWER_WITHIN_MS = 60_000;
const EVERY_MS = 30_000;
/** How often an open PR is asked about, and how often once it has gone a day untouched. */
export const POLL_MS = 2 * 60_000;
export const SLOW_POLL_MS = 15 * 60_000;
const QUIET_MS = 24 * 3600_000;
/** Below this share of an account's hourly budget, the watcher waits for it to reset. */
const BUDGET_FLOOR = 0.2;
/** A read answered from the watcher's last fetch when that is this fresh; and each slot's reads per minute. */
const CACHE_MS = 60_000;
export const READS_PER_MINUTE = 5;
import type { Event } from '../../schemas/profiles';

const NOTE_LIMIT = 600;

/** What finishing a Landing does on the bus: messaging owns closing the issue and telling the user. */
export interface LandingHooks {
	landed(slot: string, link: string, note: string, about: string | null, end: boolean, commit: string | null, also: string[]): void;
	tell(slot: string, text: string, about: string | null): Promise<void>;
	/** One of the bus's events happened in the slot. */
	fired(slot: string, event: Event, about: string | null): void;
}

export interface LandBody {
	title: string;
	summary: string;
	built: string;
	challenges?: string;
	body?: string;
	about?: string;
	end?: boolean;
	also?: string[];
}

export interface PrBody {
	repo?: string;
	head: string;
	base: string;
	title: string;
	body?: string;
	about?: string;
}

export interface PrCloseBody {
	repo?: string;
	number: number;
}

type Answer = Record<string, unknown>;

/** What every ask to rebase adds, so the summary kept says what really landed. */
const REVISE = 'If the rebase changed how something works, say so in challenges (and built) when you send land again.';

/** A PR's description when land gave no body: what was built and what was hard. */
const describe = (l: Landing) => `${l.summary}\n\n## What was built\n\n${l.built}` + (l.challenges ? `\n\n## Challenges\n\n${l.challenges}` : '');

const tail = (text: string) => text.trim().split('\n').slice(-12).join('\n');

export class Landings {
	hooks: LandingHooks = { landed: () => {}, tell: async () => {}, fired: () => {} };
	private queues = new Map<string, Promise<unknown>>();
	private reads = new Map<string, number[]>();
	private cache = new Map<string, { at: number; pr: PrState }>();
	private waitUntil = new Map<string, number>();
	/** Each repo's latest landing whose After landing script waits on its stuck checkout, run once it is current. */
	private waiting = new Map<string, Landing>();
	readonly checkouts: Checkouts;
	/** Each repo's history of Change Summaries, beside bus.json. */
	readonly changes: Changes;
	/** The account the bus acts as on GitHub for an org: its login on the bus, wired by System. */
	accountFor: (org: string) => string = (org) => {
		throw new GitHubError(`${org} has no GitHub login`);
	};
	/** Where a Landing Script reaches the bus, set by the server once it listens. */
	busUrl = '';
	/** The tokens of the Landing Scripts running now, each acting as the user while it runs. */
	readonly runTokens = new RunTokens();
	/** Slots whose During landing script is running now, so a run never starts over another. */
	private during = new Set<string>();

	constructor(
		readonly bus: Bus,
		readonly config: Config,
		/** Whether this server may push and open PRs; a Sandbox or test server only says what it would have sent. */
		readonly pushes: boolean,
		readonly git = new Repos(),
		readonly github: GitHubApi = new GitHub(),
		/** How long a repo's Landing Script may run. */
		readonly commandTimeoutMs = COMMAND_TIMEOUT_MS
	) {
		this.checkouts = new Checkouts(bus, git);
		this.changes = new Changes(bus.path ? join(dirname(bus.path), 'changes') : null);
		this.checkouts.hooks = {
			tell: (text) => this.hooks.tell(USER, text, null),
			current: (repo, commit) => this.caughtUp(repo, commit)
		};
	}

	// land

	/** Land the slot's branch now, the repo's way; answers with the outcome, or says it is told by message once it takes longer. */
	async land(slot: string, body: LandBody): Promise<Answer> {
		const { me, repo } = this.slotOf(slot);
		const last = this.bus.landing(slot);
		if (!repo.settings.landing)
			throw new Refused(`The user has not chosen how ${repo.repo} lands (push to its default branch, or a PR): ask them to set its Landing Method in the repo's settings, then send land again`);
		if (last?.state === 'landing') throw new Refused('your last land is still landing; you are told by message when it is done');
		this.loginOf(repo.repo);
		const work = this.openWorkPr(slot, repo.repo, me.track, repo.default_branch);
		if (work)
			throw new Refused(`your Work PR ${work.link} is open from ${me.track} into ${repo.default_branch}: close it with pr_close (repo ${work.repo}, number ${work.number}), then send land, which opens its own landing`);
		const challenges = body.challenges?.trim() ?? '';
		const again = last && last.state !== 'landed' ? last : null;
		const rewrote = !!again && (again.built !== body.built.trim() || again.challenges !== challenges);
		const landing = this.bus.putLanding({
			...(last?.state === 'pr_open' ? last : {}),
			slot, repo: repo.repo, branch: me.track, method: repo.settings.landing, title: body.title, body: body.body ?? '',
			summary: body.summary, built: body.built.trim(), challenges,
			rebase: !!again?.rebase, revised: !!again && (again.revised || (again.rebase && rewrote)), change: null,
			about: body.about ?? null, also: body.also ?? [], end: !!body.end, state: 'landing', reason: null, at: now()
		} as Landing);
		this.bus.updateSession(me.id, { stage: LANDING });
		let answered = false;
		const done = this.inTurn(repo.repo, () => this.attempt(landing, repo)).then((out) => {
			if (answered) void this.hooks.tell(slot, this.said(out), out.about);
			return out;
		});
		const timer = new Promise<null>((ok) => setTimeout(() => ok(null), ANSWER_WITHIN_MS).unref());
		const out = await Promise.race([done, timer]);
		answered = true;
		if (!out) return { landing: slot, state: 'landing', next: 'still landing; you are told by message how it went' };
		return this.answer(out);
	}

	/** One repo's Landings run one after another. */
	private inTurn<T>(repo: string, work: () => Promise<T>): Promise<T> {
		const next = (this.queues.get(repo) ?? Promise.resolve()).then(work, work);
		this.queues.set(repo, next.catch(() => {}));
		return next;
	}

	private async attempt(landing: Landing, repo: Repo): Promise<Landing> {
		try {
			return await this.check(landing, repo);
		} catch (e) {
			LOG.exception(e, `landing ${landing.slot} failed`);
			return this.end(landing, 'failed', (e as Error).message);
		}
	}

	private async check(landing: Landing, repo: Repo): Promise<Landing> {
		const wt = this.worktree(landing);
		const base = repo.default_branch;
		const fetched = await this.git.fetch(wt);
		if (fetched.code) return this.end(landing, 'failed', `could not fetch origin: ${tail(fetched.stderr)}`);
		const changes = await Repos.changes(wt);
		if (changes.length) return this.end(landing, 'refused', `uncommitted changes in your worktree; commit or remove them first:\n${changes.slice(0, 10).join('\n')}`);
		if ((await Repos.branchAt(wt)) !== landing.branch) return this.end(landing, 'refused', `your worktree is not on its branch ${landing.branch}`);
		const commit = await this.git.rev(wt, 'HEAD');
		const onto = await this.git.rev(wt, `refs/remotes/origin/${base}`);
		if (!commit || !onto) return this.end(landing, 'refused', `origin has no ${base} to land on`);
		if (!(await this.git.isAncestor(wt, onto, commit)))
			return this.end(landing, 'refused', `${landing.branch} is not on the latest origin/${base}: rebase onto it, ${this.retest(repo)}`, { rebase: true });
		const commits = await this.git.commitsBetween(wt, onto, commit);
		if (!commits.length) return this.end(landing, 'refused', `nothing to land: ${landing.branch} has no commits that origin/${base} lacks; if your work needs no push, send landed`);
		landing = this.bus.putLanding({ ...landing, commit, base: onto, commits });
		const pre = repo.settings.pre_land;
		if (pre) {
			const ran = await this.script('Before landing', pre, landing, repo.path, wt);
			if (!ran.ok) return this.end(landing, 'refused', `${failure("the repo's Before landing script", pre, ran, this.commandTimeoutMs)}\nFix the cause, commit, and send land again.`);
		}
		if (!this.pushes) {
			const would = landing.method === 'push' ? `push ${commit.slice(0, 7)} to origin/${base}` : `push ${landing.branch} and open or update its PR to ${base}`;
			const post = repo.settings.post_land ? `, then run its After landing script \`${repo.settings.post_land}\`` : '';
			return this.end(landing, 'dry_run', `this server lands nothing (a Sandbox or test); it would have checked out fine and would ${would}${post}`);
		}
		return landing.method === 'push' ? this.pushToDefault(landing, repo, wt, commit) : this.openPr(landing, repo, wt, commit);
	}

	private async pushToDefault(landing: Landing, repo: Repo, wt: string, commit: string): Promise<Landing> {
		const base = repo.default_branch;
		const pushed = await this.git.push(wt, commit, base);
		if (pushed.code) {
			const moved = /non-fast-forward|fetch first|rejected/.test(pushed.stdout + pushed.stderr);
			return this.end(landing, 'failed', moved
				? `origin/${base} moved while landing: rebase onto it and send land again. ${REVISE}`
				: `the push was refused:\n${tail(pushed.stderr || pushed.stdout)}`, moved ? { rebase: true } : {});
		}
		const stuck = await this.checkouts.sync(repo.repo, commit);
		const remote = await this.git.remoteBranch(wt, landing.branch);
		if (remote && (await this.git.isAncestor(wt, remote, commit))) await this.git.deleteRemote(wt, landing.branch, remote);
		const link = `https://github.com/${repo.repo}/commit/${commit}`;
		const done = this.end(landing, 'landed', stuck && `your ${base} checkout at ${stuck.at} was not fast-forwarded: ${stuck.why}. ${stuck.fix} The bus retries every minute, and the user is told`, { link, change: this.keep(landing, link, commit) });
		this.hooks.landed(landing.slot, link, landing.title, landing.about, landing.end, commit, landing.also);
		this.afterLanding(done, commit);
		return done;
	}

	private async openPr(landing: Landing, repo: Repo, wt: string, commit: string): Promise<Landing> {
		const account = this.accountFor(repo.repo.split('/')[0]);
		const remote = await this.git.remoteBranch(wt, landing.branch);
		const pushed = await this.git.push(wt, commit, landing.branch, remote ?? '');
		if (pushed.code) return this.end(landing, 'failed', `the push of ${landing.branch} was refused:\n${tail(pushed.stderr || pushed.stdout)}`);
		const pr = await this.github.openPr(account, repo.repo, landing.branch, repo.default_branch, landing.title, landing.body || describe(landing));
		const open = this.end(landing, 'pr_open', null, {
			link: pr.url, pr: pr.number, account, polled_at: null,
			...(pr.created ? { seen: [], checks: null, mergeable: null } : {})
		});
		const s = this.bus.liveAt(landing.slot);
		if (s) this.bus.updateSession(s.id, { stage: PR_OPEN });
		return open;
	}

	/** Record where a Landing ended up; a refusal or failure sends the slot back to building. */
	private end(landing: Landing, state: Landing['state'], reason: string | null, more: Partial<Landing> = {}): Landing {
		const out = this.bus.putLanding({ ...landing, ...more, state, reason });
		const s = this.bus.liveAt(landing.slot);
		if (s && ['refused', 'failed', 'dry_run', 'closed'].includes(state)) this.bus.updateSession(s.id, { stage: BUILDING });
		if (state === 'refused' || state === 'failed') this.hooks.fired(landing.slot, 'land_refused', landing.about);
		return out;
	}

	/** Keep a landed Landing's summary in its repo's history, returning its id. */
	private keep(l: Landing, link: string, commit: string | null): number {
		return this.changes.add({
			repo: l.repo, slot: l.slot, title: l.title, summary: l.summary, built: l.built, challenges: l.challenges, about: l.about,
			method: l.method ?? 'push', link, pr: l.pr, commit, commits: l.commits.length, revised: l.revised, at: now()
		}).id;
	}

	private answer(l: Landing): Answer {
		const out: Answer = { landing: l.slot, state: l.state, link: l.link, reason: l.reason, commits: l.commits };
		if (l.state === 'pr_open') out.next = 'its PR is open; you can come to rest, and you are told by message of reviews, failed checks, conflicts, or its merge';
		if (l.state === 'landed') out.next = l.end ? 'landed, and its issue closed' : 'landed; carry on, and send land with end: true on your last piece';
		if (l.state === 'landed' && this.bus.repo(l.repo)?.settings.post_land) out.next += "; the repo's After landing script runs now, and you are told only if it fails";
		return out;
	}

	private said(l: Landing): string {
		return `Your land ended ${l.state}` + (l.link ? `: ${l.link}` : '') + (l.reason ? `. ${l.reason}` : '.');
	}

	// push

	/** Push the slot's own branch to origin, under its own name, landing nothing. */
	async push(slot: string): Promise<Answer> {
		const { me, repo } = this.slotOf(slot);
		if (me.track === repo.default_branch) throw new Refused(`your branch ${me.track} is ${repo.repo}'s default branch; send land instead`);
		const wt = Repos.worktree(this.config.developmentPath(), me.track, repo.repo);
		if ((await Repos.branchAt(wt)) !== me.track) throw new Refused(`your worktree is not on its branch ${me.track}`);
		const commit = await this.git.rev(wt, 'HEAD');
		if (!commit) throw new Refused('your branch has no commits to push');
		if (!this.pushes) return { pushed: null, reason: `this server pushes nothing (a Sandbox or test); it would push ${me.track} at ${commit.slice(0, 7)}` };
		this.loginOf(repo.repo);
		const remote = await this.git.remoteBranch(wt, me.track);
		const pushed = await this.inTurn(repo.repo, () => this.git.push(wt, commit, me.track, remote ?? ''));
		if (pushed.code) throw new Refused(`the push of ${me.track} was refused:\n${tail(pushed.stderr || pushed.stdout)}`);
		return { pushed: me.track, commit, link: `https://github.com/${repo.repo}/tree/${me.track}` };
	}

	/** The org's login on a server that pushes, or a refusal saying where to set one: a push with no login would go out
	 * with whatever key ssh picks. */
	private loginOf(repo: string): string | null {
		if (!this.pushes) return null;
		try {
			return this.accountFor(repo.split('/')[0]);
		} catch (e) {
			if (e instanceof GitHubError) throw new Refused(`${e.message}; ask the user to set it, then send again`);
			throw e;
		}
	}

	// Work PRs

	/** Open a PR that is part of the slot's work from a branch of a kept repo's clone, never a landing: push the head, open
	 * it as the org's account, and record it, so land and pr_close tell it from a landing PR. */
	async pr(slot: string, body: PrBody): Promise<Answer> {
		const { me } = this.slotOf(slot);
		const repo = this.bus.repo(body.repo ?? me.repo!);
		if (!repo) throw new Refused(`${body.repo} is not a repo the bus keeps; the bus pushes only from a clone it knows`);
		if (body.head === repo.default_branch) throw new Refused(`${body.head} is ${repo.repo}'s default branch; a Work PR's head is a branch of your work`);
		const owner = `${repo.repo}@${body.head}`;
		if (owner !== slot && this.bus.latestAt(owner)) throw new Refused(`${body.head} is the branch of the slot ${owner}; push only your own work`);
		if (owner === slot && this.bus.landing(slot)?.state === 'pr_open')
			throw new Refused(`${body.head} has your open landing PR ${this.bus.landing(slot)!.link}; a Work PR from it would be taken for your landing`);
		const record = { slot, repo: repo.repo, head: body.head, base: body.base, title: body.title, about: body.about ?? null };
		return this.inTurn(repo.repo, async () => {
			const cwd = repo.path;
			const fetched = await this.git.fetch(cwd);
			if (fetched.code) throw new Refused(`could not fetch origin: ${tail(fetched.stderr)}`);
			const commit = await this.git.rev(cwd, `refs/heads/${body.head}`);
			if (!commit) throw new Refused(`${repo.repo} has no local branch ${body.head}; commit it in a worktree of ${repo.repo} first`);
			if (!(await this.git.rev(cwd, `refs/remotes/origin/${body.base}`))) throw new Refused(`origin has no ${body.base} for a PR to go into`);
			if (await this.git.isAncestor(cwd, commit, `refs/remotes/origin/${body.base}`))
				throw new Refused(`${body.head} has no commits beyond ${body.base}, so GitHub would open no PR; commit your work on ${body.head} first`);
			if (!this.pushes) {
				const w = this.bus.putWorkPr({ ...record, state: 'dry_run', reason: `this server opens nothing (a Sandbox or test); it would push ${body.head} at ${commit.slice(0, 7)} and open its PR into ${body.base}` });
				return this.workAnswer(w);
			}
			const refused = `GitHub refused the PR from ${body.head} into ${body.base}`;
			const account = await this.fromGitHub(refused, async () => this.accountFor(repo.repo.split('/')[0]));
			const remote = await this.git.remoteBranch(cwd, body.head);
			const pushed = await this.git.push(cwd, commit, body.head, remote ?? '');
			if (pushed.code) throw new Refused(`the push of ${body.head} was refused:\n${tail(pushed.stderr || pushed.stdout)}`);
			const opened = await this.fromGitHub(refused, () => this.github.openPr(account, repo.repo, body.head, body.base, body.title, body.body ?? ''));
			const kept = this.bus.workPrs().find((w) => w.repo === repo.repo && w.number === opened.number);
			const w = this.bus.putWorkPr({ ...record, ...(kept ? { title: kept.title, about: kept.about, at: kept.at } : {}), number: opened.number, link: opened.url, account, state: 'open', reason: null });
			return { ...this.workAnswer(w), created: opened.created };
		});
	}

	/** Close a Work PR this slot opened; any other PR is refused. */
	async prClose(slot: string, body: PrCloseBody): Promise<Answer> {
		const { me } = this.slotOf(slot);
		const repo = body.repo ?? me.repo!;
		const w = this.bus.workPrs().find((x) => x.slot === slot && x.repo === repo && x.number === body.number);
		if (!w) throw new Refused(`${repo}#${body.number} is not a Work PR you opened with pr; pr_close closes only those`);
		if (w.state === 'closed') return this.workAnswer(w);
		if (!this.pushes) return { ...this.workAnswer(w), reason: `this server closes nothing (a Sandbox or test); it would close ${w.link}` };
		const was = await this.inTurn(repo, () => this.fromGitHub(`GitHub refused to close ${w.link}`, () => this.github.closePr(w.account!, repo, body.number)));
		const reason = was === 'OPEN' ? null : `it was already ${was.toLowerCase()} on GitHub`;
		return this.workAnswer(this.bus.putWorkPr({ ...w, state: 'closed', reason }));
	}

	/** GitHub's answer to call, or its error as a refusal that says what was refused and GitHub's reason. */
	private async fromGitHub<T>(what: string, call: () => Promise<T>): Promise<T> {
		try {
			return await call();
		} catch (e) {
			if (e instanceof GitHubError) throw new Refused(`${what}: ${e.message}`);
			throw e;
		}
	}

	/** The slot's open Work PR from head into base in repo, if it has one. */
	private openWorkPr(slot: string, repo: string, head: string, base: string): WorkPr | null {
		return this.bus.workPrs().find((w) => w.slot === slot && w.state === 'open' && w.repo === repo && w.head === head && w.base === base) ?? null;
	}

	private workAnswer(w: WorkPr): Answer {
		const out: Answer = { work_pr: w.number, repo: w.repo, head: w.head, base: w.base, state: w.state, link: w.link, reason: w.reason };
		if (w.state === 'open') out.next = 'it is not a landing: follow it with gh pr view and gh pr checks, and close it with pr_close when done, before you land work it was opened from';
		return out;
	}

	// github reads

	/** The reads agents may make of GitHub: what, from the allowlist, for their own repo. */
	async read(slot: string, what: string, number?: number): Promise<Answer> {
		const { repo } = this.slotOf(slot);
		const pr = number ?? this.bus.landing(slot)?.pr;
		if (what !== 'pr') throw new Refused(`'${what}' is not a read the bus allows; it allows: pr`);
		if (!pr) throw new Refused('you have no open PR; name its number');
		const recent = (this.reads.get(slot) ?? []).filter((t) => Date.now() - t < 60_000);
		if (recent.length >= READS_PER_MINUTE) throw new Refused(`at most ${READS_PER_MINUTE} GitHub reads a minute; try again shortly`);
		this.reads.set(slot, [...recent, Date.now()]);
		const key = `${repo.repo}#${pr}`;
		const kept = this.cache.get(key);
		if (kept && Date.now() - kept.at < CACHE_MS) return { pr: kept.pr };
		const account = this.accountFor(repo.repo.split('/')[0]);
		if ((this.waitUntil.get(account) ?? 0) > Date.now()) throw new Refused('GitHub asked this account to slow down; try again later');
		const { prs } = await this.github.prs(account, [{ repo: repo.repo, number: pr }]);
		if (!prs[0]) throw new Refused(`${key} is not a PR`);
		this.cache.set(key, { at: Date.now(), pr: prs[0] });
		return { pr: prs[0] };
	}

	// watching open PRs

	/** Ask GitHub about every open PR that is due, one query per account, within that account's budget. */
	async watch(at = Date.now()): Promise<void> {
		const open = this.bus.landings().filter((l) => l.state === 'pr_open' && l.pr && l.account);
		const due = open.filter((l) => !l.polled_at || at - Date.parse(l.polled_at) >= this.interval(l, at));
		const byAccount = new Map<string, Landing[]>();
		for (const l of due) byAccount.set(l.account!, [...(byAccount.get(l.account!) ?? []), l]);
		for (const [account, landings] of byAccount) {
			if ((this.waitUntil.get(account) ?? 0) > at) continue;
			try {
				const { prs, budget } = await this.github.prs(account, landings.map((l) => ({ repo: l.repo, number: l.pr! })));
				if (budget.remaining < budget.limit * BUDGET_FLOOR) this.waitUntil.set(account, Date.parse(budget.reset_at));
				for (const l of landings) {
					const pr = prs.find((p) => p.repo === l.repo && p.number === l.pr);
					if (pr) await this.seen(l, pr);
					else this.bus.putLanding({ ...l, polled_at: now() });
				}
			} catch (e) {
				if (e instanceof RateLimited) this.waitUntil.set(account, e.until);
				else if (!(e instanceof GitHubError)) throw e;
				LOG.warning(`watching ${account}'s PRs: ${(e as Error).message}`);
			}
		}
	}

	private interval(l: Landing, at: number): number {
		return l.touched_at && at - Date.parse(l.touched_at) > QUIET_MS ? SLOW_POLL_MS : POLL_MS;
	}

	/** What the watcher found on one PR, passed to its slot, or the Landing finished on its merge. */
	private async seen(l: Landing, pr: PrState): Promise<void> {
		this.cache.set(`${l.repo}#${pr.number}`, { at: Date.now(), pr });
		const fresh = pr.notes.filter((n) => !l.seen.includes(n.id));
		const next: Landing = { ...l, seen: [...l.seen, ...fresh.map((n) => n.id)], checks: pr.checks, mergeable: pr.mergeable, touched_at: pr.updated_at, polled_at: now() };
		if (pr.state === 'MERGED') {
			this.end(next, 'landed', null, { change: this.keep(next, pr.url, pr.merge_commit ?? null) });
			this.hooks.landed(l.slot, pr.url, l.title, l.about, l.end, null, l.also);
			this.afterLanding(next, null);
			if (!l.end) await this.hooks.tell(l.slot, `Your PR ${pr.url} merged. Put your branch on the latest origin default branch (rebase onto it) before your next land.`, l.about);
			return;
		}
		if (pr.state === 'CLOSED') {
			this.end(next, 'closed', 'its PR was closed without merging');
			await this.hooks.tell(l.slot, `Your PR ${pr.url} was closed without merging. Decide what comes next; your issue is still yours.`, l.about);
			return;
		}
		this.bus.putLanding(next);
		const said: string[] = [];
		if (fresh.length)
			said.push(`New on your PR ${pr.url}:\n` + fresh.map((n) => `- ${n.author} (${n.kind}${n.state ? ' ' + n.state.toLowerCase() : ''}): ${n.body.slice(0, NOTE_LIMIT) || '(no text)'} ${n.url}`).join('\n'));
		if (pr.checks !== l.checks && (pr.checks === 'FAILURE' || pr.checks === 'ERROR')) {
			const failing = pr.check_runs.filter((c) => /FAIL|ERROR|TIMED_OUT|CANCELLED/.test(c.state)).map((c) => `${c.name}${c.url ? ' ' + c.url : ''}`);
			said.push(`Checks failed on your PR ${pr.url}: ${failing.join(', ') || pr.checks}. Fix them and send land again.`);
		}
		if (pr.mergeable !== l.mergeable && pr.mergeable === 'CONFLICTING') {
			this.bus.putLanding({ ...next, rebase: true });
			said.push(`Your PR ${pr.url} conflicts with its base: rebase onto the latest origin default branch, ${this.retest(this.bus.repo(l.repo))}`);
		}
		if (said.length) {
			await this.hooks.tell(l.slot, said.join('\n\n'), l.about);
			this.hooks.fired(l.slot, 'pr_feedback', l.about);
		}
	}

	/** A Landing a restart caught mid-push is settled by asking the remote whether its commit arrived. */
	async settle(): Promise<void> {
		for (const l of this.bus.landings().filter((x) => x.state === 'landing')) {
			const repo = this.bus.repo(l.repo);
			const wt = this.worktree(l);
			let arrived = false;
			if (repo && l.commit && l.method === 'push' && !(await this.git.fetch(wt)).code) {
				const onto = await this.git.rev(wt, `refs/remotes/origin/${repo.default_branch}`);
				arrived = !!onto && (await this.git.isAncestor(wt, l.commit, onto));
			}
			if (arrived) {
				const link = `https://github.com/${l.repo}/commit/${l.commit}`;
				this.end(l, 'landed', 'settled after a restart', { link, change: this.keep(l, link, l.commit) });
				this.hooks.landed(l.slot, link, l.title, l.about, l.end, l.commit, l.also);
				this.afterLanding(l, l.commit);
			} else {
				this.end(l, 'failed', 'a restart interrupted it before it landed; send land again');
				await this.hooks.tell(l.slot, 'A server restart interrupted your land before it finished; nothing landed. Send land again.', l.about);
			}
		}
	}

	async run(stop: () => boolean): Promise<void> {
		await this.settle().catch((e) => LOG.exception(e, 'settling Landings failed'));
		while (!stop()) {
			try {
				await this.watch();
				this.duringPass();
			} catch (e) {
				LOG.exception(e, 'a PR watch pass failed');
			}
			await new Promise((r) => setTimeout(r, EVERY_MS));
		}
	}

	/** Commits on the slot's branch that origin's default branch lacks: work an agent must land, not report landed. */
	async unlanded(slot: string): Promise<number> {
		const s = this.bus.liveAt(slot);
		const repo = s?.repo ? this.bus.repo(s.repo) : null;
		if (!s || !repo) return 0;
		const wt = Repos.worktree(this.config.developmentPath(), s.track, repo.repo);
		const onto = (await this.git.rev(wt, `refs/remotes/origin/${repo.default_branch}`)) ?? (await this.git.rev(wt, `refs/heads/${repo.default_branch}`));
		return onto ? (await this.git.commitsBetween(wt, onto, 'HEAD')).length : 0;
	}

	/** What an agent does after rebasing: test and land, or only land where the repo's Before landing script tests. */
	private retest(repo: Repo | null): string {
		const pre = repo?.settings.pre_land;
		return (pre ? `resolve any conflicts, and send land again; land runs \`${pre}\` before it pushes` : 'resolve any conflicts, test, and send land again') + `. ${REVISE}`;
	}

	/** Run one of the repo's Landing Scripts as the checkout has it, in cwd, told only its slot and how to reach the bus, with a
	 * Run Token that acts as the user until it exits. */
	private async script(which: string, script: string, l: Landing, checkout: string, cwd: string): Promise<CommandRun> {
		const token = this.runTokens.issue(`${l.repo} ${which} for ${l.slot}`);
		try {
			return await runScript(script, checkout, cwd, { COORDINATOR_SLOT: l.slot, COORDINATOR_BUS: this.busUrl, COORDINATOR_TOKEN: token }, this.commandTimeoutMs);
		} finally {
			this.runTokens.end(token);
		}
	}

	/** Start each open PR's During landing script that is due: never on a server that lands nothing, never over a run still
	 * going. The bus waits on none of them and reads nothing back but how the run ended, kept on the Landing. */
	duringPass(at = Date.now()): void {
		if (!this.pushes) return;
		for (const l of this.bus.landings()) {
			const repo = l.state === 'pr_open' ? this.bus.repo(l.repo) : null;
			const script = repo?.settings.during_land;
			if (!repo || !script || this.during.has(l.slot)) continue;
			if (l.during && at - Date.parse(l.during.at) < Number(repo.settings.during_every) * 60_000) continue;
			this.during.add(l.slot);
			void this.script('During landing', script, l, repo.path, repo.path)
				.then((ran) => {
					const now_ = this.bus.landing(l.slot);
					if (now_?.state === 'pr_open') this.bus.putLanding({ ...now_, during: { at: now(), ok: ran.ok, note: ran.output.split('\n').at(-1)?.slice(0, 200) ?? '' } });
					if (!ran.ok) LOG.warning(failure(`${l.repo}'s During landing script for ${l.slot}`, script, ran, this.commandTimeoutMs));
				})
				.catch((e) => LOG.exception(e, `the During landing script for ${l.slot} failed to run`))
				.finally(() => this.during.delete(l.slot));
		}
	}

	/** Run the repo's After landing script, in the repo's turn, in the folder that has its default branch checked out, once
	 * that folder has the landed work; a merged PR's commit is read from origin. The user and the slot are told only when it
	 * fails or cannot run; the work stays landed either way. */
	private afterLanding(landing: Landing, landed: string | null): void {
		const repo = this.bus.repo(landing.repo);
		const post = repo?.settings.post_land;
		if (!repo || !post) return;
		const base = repo.default_branch;
		const tell = async (text: string) => {
			await this.hooks.tell(USER, `${landing.repo} (${landing.slot}): ${text}`, landing.about);
			await this.hooks.tell(landing.slot, text, landing.about);
		};
		void this.inTurn(repo.repo, async () => {
			let commit = landed;
			if (!commit) {
				const fetched = await this.git.fetch(repo.path);
				commit = fetched.code ? null : await this.git.rev(repo.path, `refs/remotes/origin/${base}`);
				if (commit) await this.checkouts.sync(repo.repo, commit);
			}
			const at = await this.git.checkedOut(repo.path, base);
			const head = at ? await this.git.rev(at, 'HEAD') : null;
			if (commit && this.checkouts.get(repo.repo)) {
				this.waiting.set(repo.repo, landing);
				return tell(`The After landing script \`${post}\` waits: the ${base} checkout is stuck behind origin (${this.checkouts.get(repo.repo)!.why}). It runs once the checkout is current. The work is landed.`);
			}
			if (!commit || !at || !head || !(await this.git.isAncestor(at, commit, head)))
				return tell(`The After landing script \`${post}\` did not run: ${at ? `the ${base} checkout at ${at} does not have the landed work (it has changes, or is elsewhere)` : `no folder has ${base} checked out`}. The work is landed.`);
			const ran = await this.script('After landing', post, landing, at, at);
			if (!ran.ok) return tell(`${failure('The After landing script', post, ran, this.commandTimeoutMs)}\nThe work is landed.`);
		}).catch((e) => LOG.exception(e, `the After landing script for ${landing.slot} failed to run`));
	}

	/** A stuck checkout is current again: run the After landing script that waited on it, on the commit it is at now. */
	private caughtUp(repo: string, commit: string): void {
		const landing = this.waiting.get(repo);
		if (!landing) return;
		this.waiting.delete(repo);
		this.afterLanding(landing, commit);
	}

	private worktree(l: Landing): string {
		return Repos.worktree(this.config.developmentPath(), l.branch, l.repo);
	}

	private slotOf(slot: string): { me: Session; repo: Repo } {
		if (slot === USER) throw new Refused("land, push, pr, and pr_close are for agents, from their own slot's worktree");
		const me = this.bus.liveAt(slot);
		if (!me?.repo) throw new Refused(`${slot} has no agent running`);
		const repo = this.bus.repo(me.repo);
		if (!repo) throw new Refused(`${me.repo} is not a repo the bus keeps`);
		return { me, repo };
	}

	/** The slot's Landing as the page shows it. */
	view(slot: string): Landing | null {
		return this.bus.landing(slot);
	}
}
