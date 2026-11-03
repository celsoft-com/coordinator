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
	SEAN,
	type Issue,
	type IssueMove,
	type IssueState,
	type IssueType,
	unclosed
} from '../model';
import type { Catalogs } from './catalog';

export class Issues {
	constructor(
		readonly bus: Bus,
		readonly catalogs: Catalogs
	) {}

	async open(
		actor: string, slug: string, title: string, description: string, repo?: string | null, holder?: string | null, type?: IssueType | null
	): Promise<Issue> {
		repo = repo || (actor !== SEAN ? parseSlot(actor)[0] : null);
		if (!repo) throw new Refused('name the repo the issue is for, as org/repo');
		if (!(await this.catalogs.repoList()).includes(repo)) throw new Refused(`no repo ${repo}`);
		const issue = makeIssue({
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
		const repo = actor !== SEAN ? parseSlot(actor)[0] : null;
		if (!repo) throw new Refused('name the issue to take');
		for (const issue of this.find(repo).filter(unclosed)) {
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

	/** Anyone gives an issue to a slot of its repo, while it is free: no holder, or one with no live agent. */
	assign(actor: string, address: string, to: string): Issue {
		const slot = slotOfRepo(to, address);
		return this.change(address, (issue) => {
			mustBeOpen(issue);
			if (issue.holder && issue.holder !== slot && this.bus.liveAt(issue.holder))
				throw new Refused(`${addressOfIssue(issue)} is held by ${issue.holder}, which has an agent running; ask it to hand the issue over`);
			issue.holder = slot;
			issue.request = null;
		});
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

	comment(actor: string, address: string, text: string): Issue {
		const issue = this.change(address, (i) => i.comments.push({ by: actor, at: now(), text }));
		if (issue.holder && issue.holder !== actor) this.tell(actor, issue.holder, issue, 'commented', text);
		return issue;
	}

	/** Record the issue's plan: its holder or sean, or once closed the slot that closed it, so finished work keeps its plan.
	 * The same link approved keeps the plan and marks it; a new link starts over. */
	plan(actor: string, address: string, link: string, approved: boolean): Issue {
		const issue = this.change(address, (issue) => {
			const owner = unclosed(issue) ? issue.holder : issue.closed_by;
			if (actor !== SEAN && owner !== actor)
				throw new Refused(`${actor} does not hold ${addressOfIssue(issue)}${unclosed(issue) ? '' : ' and did not close it'}, so its plan is not yours to record`);
			const same = issue.plan?.link === link ? issue.plan : null;
			issue.plan = {
				link, by: same?.by ?? actor, at: same?.at ?? now(), approved_at: approved ? (same?.approved_at ?? now()) : null
			};
		});
		if (issue.holder && issue.holder !== actor) this.tell(actor, issue.holder, issue, approved ? 'plan approved' : 'plan recorded', link);
		return issue;
	}

	/** Close an issue. A gated agent's own issue closes only through its landing report (landing), so closed means landed. */
	close(actor: string, address: string, note: string, landing = false): Issue {
		let held: string | null = null;
		const issue = this.change(address, (issue) => {
			mustBeOpen(issue);
			if (landing && issue.holder !== actor) throw new Refused(`${actor} does not hold ${addressOfIssue(issue)}, so its landing cannot close it`);
			if (!landing && actor !== SEAN && issue.holder === actor && this.bus.liveAt(actor)?.leash === 'gated')
				throw new Refused(
					`${addressOfIssue(issue)} is your own work on a gated leash: ask Sean to approve landing it (ask, kind done), land it, ` +
						'then send landed with its link, which closes it'
				);
			held = issue.holder;
			issue.state = 'closed';
			issue.holder = null;
			issue.request = null;
			issue.closed_by = actor;
			issue.closed_at = now();
			issue.closing_note = note;
		});
		if (held && held !== actor) this.tell(actor, held, issue, 'closed', note);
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
	if (slot === SEAN) throw new Refused('an issue is held by a slot, and sean is not one; give it to a slot of its repo');
	const repo = parseIssue(address)[0];
	if (parseSlot(slot)[0] !== repo) throw new Refused(`${slot} works in another repo; only a slot of ${repo} may hold ${address}`);
	return slot;
}

function holderWithRequest(actor: string, issue: Issue): void {
	if (issue.holder !== actor) throw new Refused(`${actor} does not hold ${addressOfIssue(issue)}`);
	if (!issue.request) throw new Refused(`no one has asked for ${addressOfIssue(issue)}`);
}
