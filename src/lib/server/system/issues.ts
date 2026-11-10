/** The issue tracker: issues named org/repo#slug, opened by anyone in any repo, held by at most one slot of their own repo,
 * handed between slots only by their holder's agreement or once their holder has no live agent, and ended only by a close. */

import { Unknown, type Bus } from '../bus';
import {
	addressOfIssue,
	issue as makeIssue,
	issueAddress,
	issueOrder,
	now,
	parseSlot,
	parseIssue,
	Refused,
	USER,
	type Issue,
	type Plan,
	type IssueMove,
	type IssueState,
	type IssueType,
	unclosed,
	BUS,
	waitingOn
} from '../model';
import type { Catalogs } from './catalog';

/** What a holder is told when the user approves its plan on their page, away from its session. */
const APPROVED_HINT = '. The user approved it on their page; check it with issues, read the plan\'s comments, and carry on with it.';

export class Issues {
	constructor(
		readonly bus: Bus,
		readonly catalogs: Catalogs
	) {}

	async open(
		actor: string, slug: string, title: string, description: string, repo?: string | null, holder?: string | null, type?: IssueType | null,
		blocked_by?: string[] | null, links?: { label: string; url: string }[] | null
	): Promise<Issue> {
		repo = repo || (actor !== USER ? parseSlot(actor)[0] : null);
		if (!repo) throw new Refused('name the repo the issue is for, as org/repo');
		await this.catalogs.repos.known(repo);
		blocked_by = [...new Set(blocked_by ?? [])];
		for (const on of blocked_by) this.mayWaitOn(issueAddress(repo, slug), on);
		const issue = makeIssue({
			blocked_by,
			links: (links ?? []).filter((l, n, all) => all.findIndex((x) => x.url === l.url) === n).map((l) => ({ ...l, by: actor, at: now() })),
			repo,
			slug,
			title,
			type: type ?? 'task',
			description,
			opened_by: actor,
			holder: holder ? slotOfRepo(holder, issueAddress(repo, slug)) : null
		});
		if (!this.bus.addIssue(issue)) throw new Refused(`${addressOfIssue(issue)} already exists; choose another slug`);
		return this.bus.issue(addressOfIssue(issue))!;
	}

	/** Hold the issue named, or with none named, the first free open issue in the order of the actor's repo. */
	take(actor: string, address?: string | null): Issue {
		if (address) return this.assign(actor, address, actor);
		const repo = actor !== USER ? parseSlot(actor)[0] : null;
		if (!repo) throw new Refused('name the issue to take');
		for (const issue of this.find(repo).filter(unclosed)) {
			if (this.waitingOn(issue).length) continue;
			if (!issue.holder || !this.bus.liveAt(issue.holder)) {
				try {
					return this.assign(actor, addressOfIssue(issue), actor);
				} catch (e) {
					if (!(e instanceof Refused)) throw e;
				}
			}
		}
		throw new Refused(`no open issue in ${repo} is free to take`);
	}

	/** Move an open issue to the top of its repo's order, or one place up or down; the first is the next one taken. Only
	 * open issues are ordered: held and closed ones list by when they entered their state. */
	move(actor: string, address: string, to: IssueMove): Issue {
		const issue = this.get(address);
		if (issue.state !== 'open') throw new Refused(`${address} is ${issue.state}; only open issues are ordered`);
		this.bus.reorderIssues(issue.repo, (order) => {
			const at = order.indexOf(address);
			order.splice(at, 1);
			order.splice({ top: 0, up: Math.max(at - 1, 0), down: at + 1 }[to], 0, address);
			return order;
		});
		return this.get(address);
	}

	/** Refuses, as assign would, to give the issue to the slot; changes nothing. */
	mayAssign(address: string, to: string): void {
		this.assignable(this.get(address), slotOfRepo(to, address));
	}

	private assignable(issue: Issue, slot: string): void {
		mustBeOpen(issue);
		const waits = this.waitingOn(issue);
		if (waits.length) throw new Refused(`${addressOfIssue(issue)} is blocked: it waits on ${waits.join(', ')} to land`);
		if (issue.holder && issue.holder !== slot && this.bus.liveAt(issue.holder))
			throw new Refused(`${addressOfIssue(issue)} is held by ${issue.holder}, which has an agent running; ask it to hand the issue over`);
	}

	/** Anyone gives an issue to a slot of its repo, while it is free: no holder, or one with no live agent. */
	assign(actor: string, address: string, to: string): Issue {
		const slot = slotOfRepo(to, address);
		return this.change(address, (issue) => {
			this.assignable(issue, slot);
			issue.holder = slot;
			issue.request = null;
		});
	}

	/** Set an issue's follower repos, the user's word alone: kept repos other than its own, while it is not closed. */
	async setFollowers(actor: string, address: string, repos: string[]): Promise<Issue> {
		if (actor !== USER) throw new Refused("only user sets an issue's follower repos");
		const own = this.get(address).repo;
		const kept: string[] = [];
		for (const r of repos) {
			const repo = (await this.catalogs.repos.known(r)).repo;
			if (repo === own) throw new Refused(`${repo} is ${address}'s own repo; its holder works there, so it is never a follower`);
			if (kept.includes(repo)) throw new Refused(`${repo} is named twice`);
			kept.push(repo);
		}
		const issue = this.change(address, (issue) => {
			mustBeOpen(issue);
			issue.followers = kept;
		});
		if (issue.holder) this.tell(actor, issue.holder, issue, 'follower repos', kept.join(', ') || 'none');
		return issue;
	}

	/** Make an issue wait on another, in any repo, until that one lands. Anyone may; its holder is told. */
	block(actor: string, address: string, on: string): Issue {
		this.mayWaitOn(address, on);
		const issue = this.change(address, (issue) => {
			mustBeOpen(issue);
			if (issue.blocked_by.includes(on)) throw new Refused(`${address} already waits on ${on}`);
			issue.blocked_by.push(on);
		});
		if (issue.holder && issue.holder !== actor) this.tell(actor, issue.holder, issue, 'now waits on', on);
		return issue;
	}

	/** Stop an issue waiting on another; if that was the last thing it waited on, it is ready. */
	unblock(actor: string, address: string, on: string): Issue {
		let was = 0;
		const issue = this.change(address, (issue) => {
			if (!issue.blocked_by.includes(on)) throw new Refused(`${address} does not wait on ${on}`);
			was = this.waitingOn(issue).length;
			issue.blocked_by = issue.blocked_by.filter((b) => b !== on);
		});
		if (was && unclosed(issue) && !this.waitingOn(issue).length) this.ready(actor, issue, `it no longer waits on ${on}`);
		return issue;
	}

	/** The issues it still waits on to land. */
	waitingOn(issue: Issue): string[] {
		return waitingOn(issue, (a) => this.bus.issue(a));
	}

	ask(actor: string, address: string, reason: string): Issue {
		const slot = slotOfRepo(actor, address);
		const issue = this.change(address, (issue) => {
			mustBeOpen(issue);
			if (!issue.holder || !this.bus.liveAt(issue.holder)) throw new Refused(`${addressOfIssue(issue)} has no live holder; take it instead`);
			if (issue.holder === slot) throw new Refused(`${slot} already holds ${addressOfIssue(issue)}`);
			issue.request = { by: slot, reason, at: now() };
		});
		this.tell(actor, issue.holder!, issue, 'asked', reason);
		return issue;
	}

	handOver(actor: string, address: string): Issue {
		let asked = '';
		const issue = this.change(address, (issue) => {
			holderWithRequest(actor, issue);
			asked = issue.request!.by;
			issue.holder = asked;
			issue.request = null;
		});
		this.tell(actor, asked, issue, 'handed over', '');
		return issue;
	}

	keep(actor: string, address: string, reason: string): Issue {
		let asked = '';
		const issue = this.change(address, (issue) => {
			holderWithRequest(actor, issue);
			asked = issue.request!.by;
			issue.request = null;
		});
		this.tell(actor, asked, issue, 'kept', reason);
		return issue;
	}

	release(actor: string, address: string): Issue {
		return this.change(address, (issue) => {
			if (issue.holder !== actor) throw new Refused(`${actor} does not hold ${addressOfIssue(issue)}`);
			issue.holder = null;
			issue.request = null;
		});
	}

	/** Add a link to the issue's work outside the bus, once per URL; with remove, take the one with that URL away. */
	link(actor: string, address: string, label: string, url: string, remove = false): Issue {
		return this.change(address, (i) => {
			const at = i.links.findIndex((l) => l.url === url);
			if (remove) {
				if (at < 0) throw new Refused(`${address} has no link ${url}`);
				i.links.splice(at, 1);
			} else if (at < 0) i.links.push({ label, url, by: actor, at: now() });
		});
	}

	comment(actor: string, address: string, text: string): Issue {
		const issue = this.change(address, (i) => i.comments.push({ by: actor, at: now(), text }));
		if (issue.holder && issue.holder !== actor) this.tell(actor, issue.holder, issue, 'commented', text);
		return issue;
	}

	/** Record one of the issue's plans: its holder or user, or once closed the slot that closed it, so finished work keeps its
	 * plans. A new link adds a plan; a known one renames it when named, and marks it approved, which stays once set. version is
	 * the newest version of the document the plan links to, recorded with an approval; null for any other link. replaces names a
	 * plan already on the issue that link takes the place of, keeping its name, author, and approval, its approved version then
	 * the one it now links to. */
	plan(
		actor: string, address: string, link: string, name: string | undefined, approved: boolean, version: number | null = null, replaces: string | null = null
	): Issue {
		let plan: Plan | undefined;
		const issue = this.change(address, (issue) => {
			const owner = unclosed(issue) ? issue.holder : issue.closed_by;
			if (actor !== USER && owner !== actor)
				throw new Refused(`${actor} does not hold ${addressOfIssue(issue)}${unclosed(issue) ? '' : ' and did not close it'}, so its plans are not yours to record`);
			if (replaces) {
				plan = issue.plans.find((p) => p.link === replaces);
				if (!plan) throw new Refused(`${addressOfIssue(issue)} has no plan ${replaces} to replace`);
				if (link !== replaces && issue.plans.some((p) => p.link === link)) throw new Refused(`${link} is already another plan of ${addressOfIssue(issue)}`);
				plan.link = link;
				if (plan.approved_at) plan.approved_version = version;
			} else plan = issue.plans.find((p) => p.link === link);
			if (!plan) issue.plans.push((plan = { name: name ?? 'Plan', link, by: actor, at: now(), approved_at: null, approved_version: null }));
			else if (name) plan.name = name;
			if (approved && (!plan.approved_at || (version !== null && version !== plan.approved_version))) {
				plan.approved_at = now();
				plan.approved_version = version;
			}
		});
		if (issue.holder && issue.holder !== actor)
			this.tell(actor, issue.holder, issue, approved ? 'plan approved' : 'plan recorded', `${plan!.name}: ${link}${approved && actor === USER ? APPROVED_HINT : ''}`);
		return issue;
	}

	/** Delete one of the issue's plans, by anyone at any time: only its link goes, never a document it links to. */
	unplan(actor: string, address: string, link: string): Issue {
		let name = '';
		const issue = this.change(address, (issue) => {
			const plan = issue.plans.find((p) => p.link === link);
			if (!plan) throw new Refused(`${addressOfIssue(issue)} has no plan ${link}`);
			name = plan.name;
			issue.plans = issue.plans.filter((p) => p !== plan);
		});
		if (issue.holder && issue.holder !== actor) this.tell(actor, issue.holder, issue, 'plan deleted', `${name}: ${link}`);
		return issue;
	}

	/** Close an issue. A gated agent's own issue closes only through its landing report (landing), so closed means landed. */
	close(actor: string, address: string, note: string, landing = false): Issue {
		let held: string | null = null;
		const issue = this.change(address, (issue) => {
			mustBeOpen(issue);
			if (landing && issue.holder !== actor) throw new Refused(`${actor} does not hold ${addressOfIssue(issue)}, so its landing cannot close it`);
			if (!landing && actor !== USER && issue.holder === actor && this.bus.liveAt(actor)?.leash === 'gated')
				throw new Refused(
					`${addressOfIssue(issue)} is your own work on a gated leash: ask the user to approve landing it (ask, kind done), then ` +
						'send land with about: the issue, which closes it once the work lands'
				);
			held = issue.holder;
			issue.state = 'closed';
			issue.holder = null;
			issue.request = null;
			issue.closed_by = actor;
			issue.closed_at = now();
			issue.closing_note = note;
			issue.landed = landing;
		});
		if (held && held !== actor) this.tell(actor, held, issue, 'closed', note);
		const waiting = this.bus.issues().filter((i) => unclosed(i) && i.blocked_by.includes(address));
		if (landing) {
			for (const i of waiting) if (!this.waitingOn(i).length) this.ready(BUS, i, `${address} landed`);
		} else if (waiting.length) {
			this.tell(BUS, USER, issue, 'closed without landing',
				`it still blocks ${waiting.map(addressOfIssue).join(', ')}; drop the dependency with issue_unblock to free them`);
		}
		return issue;
	}

	find(repo?: string | null, state?: IssueState | null, holder?: string | null): Issue[] {
		return this.bus
			.issues()
			.filter((i) => (!repo || i.repo === repo) && (!state || i.state === state) && (!holder || i.holder === holder))
			.sort(issueOrder);
	}

	exists(address: string): void {
		this.get(address);
	}

	/** An issue may wait on another that exists, is not itself, did not close without landing, and does not already wait on it
	 * at any depth: the graph never holds a cycle. */
	private mayWaitOn(address: string, on: string): void {
		if (on === address) throw new Refused(`${address} cannot wait on itself`);
		const blocker = this.bus.issue(on);
		if (!blocker) throw new Refused(`no issue ${on}`);
		if (blocker.state === 'closed' && !blocker.landed) throw new Refused(`${on} was closed without landing, so ${address} would wait on it forever`);
		const chain = this.chain(on, address, new Set());
		if (chain) throw new Refused(`${chain.join(' waits on ')}, so ${address} cannot wait on ${on}`);
	}

	/** The chain of waits from one issue to another, if there is one. */
	private chain(from: string, to: string, seen: Set<string>): string[] | null {
		if (from === to) return [to];
		if (seen.has(from)) return null;
		seen.add(from);
		for (const b of this.bus.issue(from)?.blocked_by ?? []) {
			const rest = this.chain(b, to, seen);
			if (rest) return [from, ...rest];
		}
		return null;
	}

	/** An issue that waits on nothing unlanded is ready: its holder, if any, and user are told. */
	private ready(actor: string, issue: Issue, why: string): void {
		for (const to of new Set([issue.holder, USER])) if (to && to !== actor) this.tell(actor, to, issue, 'ready', `${why}; it waits on nothing now`);
	}

	private get(address: string): Issue {
		const issue = this.bus.issue(address);
		if (!issue) throw new Refused(`no issue ${address}`);
		return issue;
	}

	private change(address: string, change: (issue: Issue) => void): Issue {
		try {
			return this.bus.changeIssue(address, change);
		} catch (e) {
			if (e instanceof Unknown) throw new Refused(e.message);
			throw e;
		}
	}

	private tell(actor: string, to: string, issue: Issue, event: string, text: string): void {
		this.bus.record(actor, to, 'issue', { issue: addressOfIssue(issue), event, text });
	}
}

function mustBeOpen(issue: Issue): void {
	if (!unclosed(issue)) throw new Refused(`${addressOfIssue(issue)} is closed`);
}

/** Only a slot of the issue's own repo may hold it: a slot of another repo is no place its work can happen. */
function slotOfRepo(slot: string, address: string): string {
	if (slot === USER) throw new Refused('an issue is held by a slot, and user is not one; give it to a slot of its repo');
	const repo = parseIssue(address)[0];
	if (parseSlot(slot)[0] !== repo) throw new Refused(`${slot} works in another repo; only a slot of ${repo} may hold ${address}`);
	return slot;
}

function holderWithRequest(actor: string, issue: Issue): void {
	if (issue.holder !== actor) throw new Refused(`${actor} does not hold ${addressOfIssue(issue)}`);
	if (!issue.request) throw new Refused(`no one has asked for ${addressOfIssue(issue)}`);
}
