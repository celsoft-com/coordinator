/** Acting on typed Messages, sent by a slot or sean: each Message Type's body is handled by the one method registered for it. */

import type { Bus } from '../bus';
import { briefing, handover, released, unled } from '../leads';
import * as messages from '../messages';
import { allStages, BUILDING, LAND_REVIEW, LANDED, LANDING, nameable, PLAN_REVIEW, PLANNING, registrable } from '../stages';
import {
	addressOfIssue, BUS, inboxOf, isLive, latestPerSlot, leadsAtAnyDepth, now, openAsk, Refused, SEAN, slotOf, type Held, type Issue, type IssueMove,
	type IssueState, type Message, type Session
} from '../model';
import type { Catalogs } from './catalog';
import type { Issues } from './issues';
import type { Landings } from './landings';
import type { Slots } from './slots';
import type { Throttle } from './throttle';
import type { Launcher } from './launcher';
import type { Waker } from './waker';

export const CATALOG = 'catalog';

/** Where a commit of a repo is seen on GitHub. */
export function commitLink(repo: string, commit: string): string {
	return `https://github.com/${repo}/commit/${commit}`;
}

type Body = Record<string, any>;
type Answer = Record<string, unknown>;
/** The Message Types the sender may use; all of them when null. */
type Allowed = readonly string[] | null;

/** The task a start naming an issue gives its agent: the bus says it holds the issue, since the bus made it so. */
function withIssue(task: string, address: string): string {
	return `${task}\n\nYou hold the issue ${address}. When your work is done, send land with about: the issue, which closes it once the work lands.`;
}

function issueAnswer(issues: Issues, issue: Issue): Answer {
	return { ...issue, issue: addressOfIssue(issue), blocked: issues.waitingOn(issue).length > 0 };
}

export class Messaging {
	private handlers: Record<string, (sender: string, body: Body, allowed: Allowed) => Promise<Answer> | Answer>;

	constructor(
		readonly bus: Bus,
		readonly launcher: Launcher,
		readonly slots: Slots,
		readonly issues: Issues,
		readonly catalogs: Catalogs,
		readonly waker: Waker,
		readonly throttle: Throttle,
		readonly landings: Landings
	) {
		landings.hooks = {
			landed: (slot, link, note, about, end, commit) => this.finish(slot, link, note, about, end, commit),
			tell: async (slot, text, about) => void (await this.send(BUS, 'message', { to: slot, text, ...(about ? { about } : {}) }))
		};
		this.handlers = {
			message: (s, b) => this.message(s, b),
			start: (s, b) => this.start(s, b),
			stop: (s, b) => this.stop(s, b),
			resume: (s, b) => this.resume(s, b),
			adopt: (s, b) => this.adopt(s, b),
			status: (s, b) => this.status(s, b),
			stages: () => ({ stages: allStages(this.bus.registeredStages()) }),
			stage_add: (s, b) => this.stageAdd(s, b),
			ask: (s, b) => this.ask(s, b),
			landed: (s, b) => this.landed(s, b),
			land: (s, b) => this.landings.land(s, b as never),
			push: (s) => this.landings.push(s),
			pr: (s, b) => this.pr(s, b),
			pr_close: (s, b) => this.prClose(s, b),
			github: (s, b) => this.landings.read(s, b.what, b.number),
			repo_settings: async (s, b) => ({ ...(await this.catalogs.repos.setSettings(s, b.repo, b.settings)) }),
			leash: (s, b) => this.leash(s, b),
			lead: (s, b) => this.lead(s, b),
			paused: (s) => this.throttle.pausedBy(s),
			throttle: () => ({ ...this.throttle.view(), last: this.bus.throttle().last, pausing: this.bus.throttle().pausing }),
			start_now: (s, b) => this.startHeld(s, b.held),
			read: (s, _b, allowed) => this.read(s, allowed),
			slots: async (_s, b) => this.slotList(b.repo ? { ...b, repo: (await this.catalogs.repos.known(b.repo)).repo } : b),
			history: (_s, b) => this.history(b),
			repos: async (_s, b) => (b.repo ? { ...(await this.catalogs.repos.detail(b.repo, !!b.fresh)) } : { repos: await this.catalogs.repos.summaries() }),
			repo_add: (s, b) => this.catalogs.repos.add(s, b.repo),
			repo_forget: async (s, b) => ({ forgot: (await this.catalogs.repos.forget(s, b.repo)).repo }),
			issue_open: async (s, b) => issueAnswer(this.issues, await this.issues.open(s, b.slug, b.title, b.description, b.repo, b.holder, b.type, b.blocked_by)),
			issue_assign: (s, b) => issueAnswer(this.issues, this.issues.assign(s, b.issue, b.to)),
			issue_take: (s, b) => issueAnswer(this.issues, this.issues.take(s, b.issue)),
			issue_move: (s, b) => issueAnswer(this.issues, this.issues.move(s, b.issue, b.to as IssueMove)),
			issue_ask: (s, b) => issueAnswer(this.issues, this.issues.ask(s, b.issue, b.reason)),
			issue_hand_over: (s, b) => issueAnswer(this.issues, this.issues.handOver(s, b.issue)),
			issue_keep: (s, b) => issueAnswer(this.issues, this.issues.keep(s, b.issue, b.reason)),
			issue_release: (s, b) => issueAnswer(this.issues, this.issues.release(s, b.issue)),
			issue_block: (s, b) => issueAnswer(this.issues, this.issues.block(s, b.issue, b.on)),
			issue_unblock: (s, b) => issueAnswer(this.issues, this.issues.unblock(s, b.issue, b.on)),
			issue_comment: (s, b) => issueAnswer(this.issues, this.issues.comment(s, b.issue, b.text)),
			issue_plan: (s, b) => this.plan(s, b),
			issue_close: (s, b) => issueAnswer(this.issues, this.issues.close(s, b.issue, b.note)),
			issues: async (_s, b) => {
				if (b.repo) await this.catalogs.repos.known(b.repo);
				return { issues: this.issues.find(b.repo, b.state as IssueState, b.holder).map((i) => issueAnswer(this.issues, i)) };
			}
		};
	}

	/** Act on one typed Message from a slot (or sean) and return the bus's answer. */
	async send(sender: string, typeName: unknown, body: unknown, allowed: Allowed = null): Promise<Answer> {
		if (allowed && !allowed.includes(String(typeName)))
			throw new Refused(`'${String(typeName)}' is not yours to send; you may send ${allowed.join(', ')}`);
		const parsed = messages.parse(typeName, body ?? {});
		this.carriedOn(sender, parsed.type);
		return this.handlers[parsed.type](sender, parsed.body, allowed);
	}

	/** Sean answered a landing ask once the agent sends anything after it: its work is landing. */
	private carriedOn(sender: string, type: string): void {
		const me = sender !== SEAN ? this.bus.liveAt(sender) : null;
		if (me?.stage === LAND_REVIEW && type !== 'ask' && openAsk(this.bus.messages(), sender)?.body.kind === 'done')
			this.bus.updateSession(me.id, { stage: LANDING });
	}

	/** A Message from a Session's Port: from its slot, or as sean for the console, within its Agent Type's Message Types. */
	sendFrom(session: Session, typeName: unknown, body: unknown): Promise<Answer> {
		const sender = inboxOf(session);
		if (!sender) throw new Refused('this Session has no slot, so it cannot use the bus');
		return this.send(sender, typeName, body, this.launcher.types[session.type ?? '']?.messages ?? null);
	}

	/** Tell every Session with an agent running that the catalog changed; each hears of it with its next read. */
	announceCatalog(): void {
		for (const s of this.bus.sessions()) {
			const inbox = inboxOf(s);
			if (isLive(s) && inbox) this.bus.record(BUS, inbox, CATALOG, {});
		}
	}

	/** Tell every agent running on a slot, from the bus. */
	tellLive(text: string): void {
		for (const s of this.bus.sessions()) {
			const slot = slotOf(s);
			if (isLive(s) && slot && s.repo) this.bus.record(BUS, slot, 'message', { to: slot, text });
		}
	}

	// Messages and slots

	private async message(sender: string, body: Body): Promise<Answer> {
		if (body.about) this.issues.exists(body.about);
		if (body.to !== SEAN) this.slots.known(body.to);
		const msg = this.bus.record(sender, body.to, 'message', body);
		// New word to an agent whose work landed is new work, so the bus no longer ends it at rest.
		const there = body.to !== SEAN ? this.bus.liveAt(body.to) : null;
		if (there?.landed_at) this.bus.updateSession(there.id, { landed_at: null, stage: PLANNING });
		const held = body.to !== SEAN ? await this.wakeSlot(sender, body.to) : null;
		return held ? { sent: msg.id, to: body.to, held } : { sent: msg.id, to: body.to };
	}

	/** Bring a slot with no agent running back up, or have the throttle hold that while resources are short; what happened, or null when it runs. */
	private async wakeSlot(sender: string, slot: string): Promise<string | null> {
		if (this.bus.liveAt(slot)) return null;
		const short = this.throttle.holding();
		if (short) {
			this.throttle.hold('bring_up', sender, { to: slot });
			return `no agent is running there, and ${short}, so the throttle brings the slot back up once resources recover`;
		}
		await this.slots.bringUp(slot);
		return 'no agent is running there, so the bus is bringing the slot back up';
	}

	/** Start an agent, or hold the start while resources are short. A start naming an issue gives it to the new slot first, so
	 * the agent never runs, or waits to run, without the issue its task is about. */
	private async start(sender: string, body: Body): Promise<Answer> {
		if (body.issue) {
			const { slot } = await this.launcher.startable(body.type, body.track, sender, body.repo);
			this.issues.assign(sender, body.issue, slot);
			body = { ...body, task: withIssue(body.task, body.issue) };
		}
		const short = this.throttle.holding();
		if (short) {
			const held = this.throttle.hold('start', sender, body);
			return { held: held.id, reason: `${short}, so the throttle starts it once resources recover and tells you by message` };
		}
		return this.startNow(sender, body);
	}

	/** Run work the throttle held: a start, whose sender is told how it went, or bringing a slot back up. */
	async release(item: Held): Promise<void> {
		if (item.kind === 'bring_up') return this.slots.bringUp(String(item.body.to));
		const what = `${item.body.type} on ${item.body.track}`;
		try {
			const out = await this.startNow(item.sender, item.body);
			this.bus.record(BUS, item.sender, 'message', { to: item.sender, text: `Your held start of ${what} is running now, at ${out.started}.` });
		} catch (e) {
			this.bus.record(BUS, item.sender, 'message', { to: item.sender, text: `Your held start of ${what} failed: ${(e as Error).message}` });
		}
	}

	/** Sean's Start now: held work run at once, whatever resources say. Only he overrides the throttle. */
	private async startHeld(sender: string, id: number): Promise<Answer> {
		if (sender !== SEAN) throw new Refused('only sean starts held work early; the throttle runs it once resources recover');
		const item = this.throttle.take(id);
		if (!item) throw new Refused(`nothing held as ${id}`);
		await this.release(item);
		this.bus.record(sender, BUS, 'start_now', { held: id });
		return { released: item.id };
	}

	private async startNow(sender: string, body: Body): Promise<Answer> {
		let session: Session;
		try {
			session = await this.launcher.start(body.type, body.track, body.task, sender, body.repo, body.leash, body.keep_open);
		} catch (e) {
			if (body.issue) this.unhold(body.issue);
			throw e;
		}
		this.bus.record(sender, BUS, 'start', body, { started: slotOf(session) });
		return { started: slotOf(session), session: session.id };
	}

	/** A start that failed lets go of the issue it was given, unless an agent is running at its holder after all. */
	private unhold(address: string): void {
		const holder = this.bus.issue(address)?.holder;
		if (holder && !this.bus.liveAt(holder)) this.issues.release(holder, address);
	}

	private async adopt(sender: string, body: Body): Promise<Answer> {
		const session = await this.launcher.adopt(body.type, body.track, body.task, sender, body.repo);
		this.bus.record(sender, BUS, 'adopt', body);
		return { adopted: slotOf(session) };
	}

	private async stop(sender: string, body: Body): Promise<Answer> {
		await this.launcher.stop(body.to);
		this.bus.record(sender, BUS, 'stop', body);
		return { stopping: body.to };
	}

	private async resume(sender: string, body: Body): Promise<Answer> {
		this.slots.known(body.to);
		if (this.bus.liveAt(body.to)) throw new Refused(`${body.to} already has an agent running`);
		this.bus.record(sender, BUS, 'resume', body);
		const short = this.throttle.holding();
		if (short) {
			this.throttle.hold('bring_up', sender, { to: body.to });
			return { held: body.to, reason: `${short}, so the throttle brings it back up once resources recover` };
		}
		await this.slots.bringUp(body.to);
		return { resuming: body.to };
	}

	/** The stage an agent names and what it is doing; refused once its work landed, until new work arrives. */
	private status(sender: string, body: Body): Answer {
		const me = this.bus.liveAt(sender);
		if (!me) throw new Refused(`${sender} has no agent running`);
		if (me.landed_at) throw new Refused('your work landed, so there is nothing more to report; a new message to you is new work');
		const stage = nameable(this.bus.registeredStages(), body.stage);
		this.bus.updateSession(me.id, { stage, status: body.text ?? null, status_at: now() });
		this.bus.record(sender, BUS, 'status', body);
		return { stage, status: body.text ?? null };
	}

	/** Register a stage for every agent, and tell them through the catalog. */
	private stageAdd(sender: string, body: Body): Answer {
		const stage = registrable(this.bus.registeredStages(), body.name, body.usage, sender, now());
		this.bus.addStage(stage);
		if (this.catalogs.check()) this.announceCatalog();
		return { added: stage, next: 'name it with status' };
	}

	/** Record a plan; once approved, the holder's work is building. */
	private plan(sender: string, body: Body): Answer {
		const issue = this.issues.plan(sender, body.issue, body.link, body.approved ?? false);
		const holder = body.approved && issue.holder ? this.bus.liveAt(issue.holder) : null;
		if (holder && !holder.landed_at) this.bus.updateSession(holder.id, { stage: BUILDING });
		return issueAnswer(this.issues, issue);
	}

	/** An agent about to ask Sean in its own session: recorded to him, so his console hears of it and his page shows it waiting. */
	private ask(sender: string, body: Body): Answer {
		const me = this.liveOrRefuse(sender);
		if (body.about) this.issues.exists(body.about);
		const stage = body.kind === 'plan' ? PLAN_REVIEW : body.kind === 'done' ? LAND_REVIEW : null;
		if (stage) this.bus.updateSession(me.id, { stage });
		const msg = this.bus.record(sender, SEAN, 'ask', body);
		return { asked: msg.id, next: 'Sean is told you are waiting; ask him now with your AskUserQuestion tool, and wait for his answer' };
	}

	/** A Work PR opened for the sender, commented on the issue it is about, which is checked first so nothing opens for an issue that is not there. */
	private async pr(sender: string, body: Body): Promise<Answer> {
		if (body.about && !this.bus.issue(body.about)) throw new Refused(`no issue ${body.about}`);
		const out = await this.landings.pr(sender, body as never);
		if (body.about && out.state === 'open' && out.created) this.issues.comment(sender, body.about, `Opened the Work PR ${out.link}: ${body.title}`);
		return out;
	}

	/** A Work PR closed for the sender, commented on its issue. */
	private async prClose(sender: string, body: Body): Promise<Answer> {
		const was = this.bus.workPrs().find((w) => w.slot === sender && w.number === body.number && w.repo === (body.repo ?? this.bus.liveAt(sender)?.repo));
		const out = await this.landings.prClose(sender, body as never);
		if (was?.state === 'open' && out.state === 'closed' && was.about && this.bus.issue(was.about))
			this.issues.comment(sender, was.about, `Closed the Work PR ${out.link}${out.reason ? `; ${out.reason}` : ''}`);
		return out;
	}

	/** Work that needs no land, reported by its agent: nothing to push, or already on the default branch as the commit it names,
	 * which is resolved in its repo and linked. Work with commits to land lands with land, which finishes it itself. */
	private async landed(sender: string, body: Body): Promise<Answer> {
		const me = this.liveOrRefuse(sender);
		const ahead = await this.landings.unlanded(sender);
		if (ahead) throw new Refused(`your branch has ${ahead} commit${ahead === 1 ? '' : 's'} the default branch lacks; send land, which reports landed once it lands`);
		let commit: string | null = null;
		if (body.commit) {
			const repo = me.repo!;
			commit = await this.catalogs.repos.git.commit(this.launcher.checkout(repo), body.commit);
			if (!commit) throw new Refused(`no commit ${body.commit} in ${repo}; send the hash of the commit your work landed as`);
		} else if (!body.note) throw new Refused('say what was done: the commit your work landed as, or a note when there was nothing to push');
		const link = commit ? commitLink(me.repo!, commit) : null;
		this.finish(sender, link, body.note ?? null, body.about ?? null, true, commit);
		return {
			landed: link ?? body.note, commit, closed: body.about ?? null,
			next: me.keep_open ? 'your slot is kept open, so stay up for more work' : 'the bus ends your Session once you come to rest'
		};
	}

	/** Work landed: the issue it was for closes with its link, Sean and any lead are told, and the agent is ended once it
	 * comes to rest unless kept open; without end, only the telling, and the agent carries on building. */
	private finish(slot: string, link: string | null, note: string | null, about: string | null, end: boolean, commit: string | null = null): void {
		const said = link ? `Landed: ${link}` + (note ? `. ${note}` : '') : `Done: ${note}`;
		const me = this.bus.liveAt(slot) ?? this.bus.latestAt(slot);
		if (about && end) this.issues.close(slot, about, said, true);
		if (me && !end) this.bus.updateSession(me.id, { stage: BUILDING, status: said, status_at: now() });
		else if (me) this.bus.updateSession(me.id, { landed_at: now(), stage: LANDED, status: said, status_at: now() });
		this.bus.record(slot, SEAN, 'landed', {
			...(commit ? { commit } : {}), ...(link ? { link } : {}), ...(note ? { note } : {}), ...(about ? { about } : {}), ...(end ? {} : { more: true })
		});
		if (me?.lead) this.bus.record(BUS, me.lead, 'message', { to: me.lead, text: `${slot}, which you lead, landed its work: ${said}`, ...(about ? { about } : {}) });
	}

	/** Sean sets a slot's leash and keep open, on the slot's record so every agent there has it; the slot is told. */
	private leash(sender: string, body: Body): Answer {
		if (sender !== SEAN) throw new Refused("only sean sets a slot's leash");
		const last = this.slots.known(body.to);
		const fields: Partial<Session> = {};
		if (body.leash) fields.leash = body.leash;
		if (body.keep_open !== undefined) fields.keep_open = body.keep_open;
		this.bus.updateSession(last.id, fields);
		const s = this.bus.session(last.id);
		const said = (s.leash === 'gated' ? 'gated: ask Sean before building and before landing' : 'free: build and land without asking first') +
			(s.keep_open ? '; kept open after landing' : '; ended once your work lands');
		this.bus.record(SEAN, body.to, 'message', { to: body.to, text: `Your leash is now ${said}. Follow it from your next step.` });
		return { to: body.to, leash: s.leash, keep_open: s.keep_open };
	}

	/** Sean gives a slot a lead, or clears it; each slot it concerns is told in its own session, as Sean, once at rest. */
	private async lead(sender: string, body: Body): Promise<Answer> {
		if (sender !== SEAN) throw new Refused("only sean gives a slot its lead");
		const follower = this.slots.known(body.to);
		const lead: string | null = body.lead ?? null;
		if (lead) {
			this.slots.known(lead);
			if (lead === body.to) throw new Refused(`${body.to} cannot lead itself`);
			if (leadsAtAnyDepth(this.bus.sessions(), body.to, lead)) throw new Refused(`${body.to} already leads ${lead}, so ${lead} cannot lead it`);
		}
		const was = follower.lead;
		if (was === lead) return { to: body.to, lead };
		this.bus.updateSession(follower.id, { lead });
		this.bus.record(SEAN, BUS, 'lead', body);
		if (was) {
			this.say(body.to, released(was));
			this.say(was, unled(body.to));
		}
		const held: Answer = {};
		if (lead) {
			this.say(body.to, handover(lead));
			this.say(lead, briefing(body.to));
			for (const slot of [body.to, lead]) {
				const why = await this.wakeSlot(sender, slot);
				if (why) held[slot] = why;
			}
		}
		return { to: body.to, lead, ...(Object.keys(held).length ? { held } : {}) };
	}

	/** Queue words to type into a slot's agent as Sean, once it is at rest; the slot's latest Session carries them to its next agent. */
	private say(slot: string, text: string): void {
		const s = this.bus.liveAt(slot) ?? this.slots.known(slot);
		this.bus.updateSession(s.id, { prompts: [...s.prompts, text] });
	}

	private liveOrRefuse(slot: string): Session {
		const me = this.bus.liveAt(slot);
		if (!me) throw new Refused(`${slot} has no agent running`);
		return me;
	}

	private slotList(body: Body): Answer {
		const slots = latestPerSlot(this.bus.sessions())
			.filter((s) => (!body.track || s.track === body.track) && (!body.repo || s.repo === body.repo) && (!body.live || isLive(s)))
			.sort((a, b) => (slotOf(a)! < slotOf(b)! ? -1 : 1));
		return {
			slots: slots.map((s) => ({
				slot: slotOf(s), type: s.type, live: isLive(s), state: s.state, stage: s.stage, task: s.task, status: s.status, status_at: s.status_at,
				leash: s.leash, keep_open: s.keep_open, lead: s.lead, waiting_on_sean: !!openAsk(this.bus.messages(), slotOf(s)!),
				parent: s.parent, started: s.started, ended: s.ended
			}))
		};
	}

	private history(body: Body): Answer {
		const about = (m: Message) => m.body.about === body.about || m.body.issue === body.about;
		const found = this.bus
			.messages()
			.filter((m) => (!body.with || m.from === body.with || m.to === body.with) && (!body.about || about(m)) && (!body.unread || !m.delivered));
		return { messages: found.slice(-body.limit).map((m) => ({ id: m.id, at: m.at, from: m.from, to: m.to, type: m.type, body: m.body, delivered: m.delivered })) };
	}

	private async read(sender: string, allowed: Allowed): Promise<Answer> {
		const pending = this.bus.pending(sender);
		this.bus.deliver(sender, pending.map((m) => m.id), now());
		this.waker.read(sender);
		const out: Answer = {
			messages: pending.filter((m) => m.type !== CATALOG).map((m) => ({ id: m.id, from: m.from, type: m.type, body: m.body, at: m.at }))
		};
		if (pending.some((m) => m.type === CATALOG)) out.catalog = (await this.catalogs.current(allowed)).render();
		return out;
	}
}
