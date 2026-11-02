/** Acting on typed Messages, sent by a slot or sean: each Message Type's body is handled by the one method registered for it. */

import type { Bus } from '../bus';
import * as messages from '../messages';
import {
	addressOfIssue, BUS, inboxOf, isLive, latestPerSlot, now, Refused, SEAN, slotOf, type Held, type Issue, type IssueMove,
	type IssueState, type Message, type Session
} from '../model';
import type { Catalogs } from './catalog';
import type { Issues } from './issues';
import type { Slots } from './slots';
import type { Throttle } from './throttle';
import type { Launcher } from './launcher';
import type { Waker } from './waker';

export const CATALOG = 'catalog';

type Body = Record<string, any>;
type Answer = Record<string, unknown>;
/** The Message Types the sender may use; all of them when null. */
type Allowed = readonly string[] | null;

function issueAnswer(issue: Issue): Answer {
	return { ...issue, issue: addressOfIssue(issue) };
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
		readonly throttle: Throttle
	) {
		this.handlers = {
			message: (s, b) => this.message(s, b),
			start: (s, b) => this.start(s, b),
			stop: (s, b) => this.stop(s, b),
			resume: (s, b) => this.resume(s, b),
			adopt: (s, b) => this.adopt(s, b),
			status: (s, b) => this.status(s, b),
			paused: (s) => this.throttle.pausedBy(s),
			throttle: () => ({ ...this.throttle.view(), last: this.bus.throttle().last, pausing: this.bus.throttle().pausing }),
			start_now: (s, b) => this.startHeld(s, b.held),
			read: (s, _b, allowed) => this.read(s, allowed),
			slots: (_s, b) => this.slotList(b),
			history: (_s, b) => this.history(b),
			issue_open: async (s, b) => issueAnswer(await this.issues.open(s, b.slug, b.title, b.description, b.repo, b.holder, b.type)),
			issue_assign: (s, b) => issueAnswer(this.issues.assign(s, b.issue, b.to)),
			issue_take: (s, b) => issueAnswer(this.issues.take(s, b.issue)),
			issue_move: (s, b) => issueAnswer(this.issues.move(s, b.issue, b.to as IssueMove)),
			issue_ask: (s, b) => issueAnswer(this.issues.ask(s, b.issue, b.reason)),
			issue_hand_over: (s, b) => issueAnswer(this.issues.handOver(s, b.issue)),
			issue_keep: (s, b) => issueAnswer(this.issues.keep(s, b.issue, b.reason)),
			issue_release: (s, b) => issueAnswer(this.issues.release(s, b.issue)),
			issue_comment: (s, b) => issueAnswer(this.issues.comment(s, b.issue, b.text)),
			issue_close: (s, b) => issueAnswer(this.issues.close(s, b.issue, b.note)),
			issues: (_s, b) => ({ issues: this.issues.find(b.repo, b.state as IssueState, b.holder).map(issueAnswer) })
		};
	}

	/** Act on one typed Message from a slot (or sean) and return the bus's answer. */
	async send(sender: string, typeName: unknown, body: unknown, allowed: Allowed = null): Promise<Answer> {
		if (allowed && !allowed.includes(String(typeName)))
			throw new Refused(`'${String(typeName)}' is not yours to send; you may send ${allowed.join(', ')}`);
		const parsed = messages.parse(typeName, body ?? {});
		return this.handlers[parsed.type](sender, parsed.body, allowed);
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

	// Messages and slots

	private async message(sender: string, body: Body): Promise<Answer> {
		if (body.about) this.issues.exists(body.about);
		if (body.to !== SEAN) this.slots.known(body.to);
		const msg = this.bus.record(sender, body.to, 'message', body);
		if (body.to !== SEAN && !this.bus.liveAt(body.to)) {
			const short = this.throttle.holding();
			if (short) {
				this.throttle.hold('bring_up', sender, { to: body.to });
				return { sent: msg.id, to: body.to, held: `no agent is running there, and ${short}, so the throttle brings the slot back up once resources recover` };
			}
			await this.slots.bringUp(body.to);
			return { sent: msg.id, to: body.to, held: 'no agent is running there, so the bus is bringing the slot back up' };
		}
		return { sent: msg.id, to: body.to };
	}

	private async start(sender: string, body: Body): Promise<Answer> {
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
		const session = await this.launcher.start(body.type, body.track, body.task, sender, body.repo);
		this.bus.record(sender, BUS, 'start', body, { started: slotOf(session) });
		return { started: slotOf(session), session: session.id };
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

	private status(sender: string, body: Body): Answer {
		const me = this.bus.liveAt(sender);
		if (!me) throw new Refused(`${sender} has no agent running`);
		this.bus.updateSession(me.id, { status: body.text, status_at: now() });
		this.bus.record(sender, BUS, 'status', body);
		return { status: body.text };
	}

	private slotList(body: Body): Answer {
		const slots = latestPerSlot(this.bus.sessions())
			.filter((s) => (!body.track || s.track === body.track) && (!body.repo || s.repo === body.repo) && (!body.live || isLive(s)))
			.sort((a, b) => (slotOf(a)! < slotOf(b)! ? -1 : 1));
		return {
			slots: slots.map((s) => ({
				slot: slotOf(s), type: s.type, live: isLive(s), state: s.state, task: s.task, status: s.status, status_at: s.status_at,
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
