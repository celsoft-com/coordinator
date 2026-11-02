/** Acting on typed Messages, sent by a slot or sean: each Message Type's body is handled by the one method registered for it. */

import type { Bus } from '../bus';
import * as messages from '../messages';
import { addressOfIssue, BUS, isLive, now, Refused, SEAN, slotOf, type Held, type Issue, type IssueMove, type IssueState } from '../model';
import type { Catalogs } from './catalog';
import type { Issues } from './issues';
import type { Slots } from './slots';
import type { Throttle } from './throttle';
import type { Launcher } from './launcher';
import type { Waker } from './waker';

export const CATALOG = 'catalog';

type Body = Record<string, any>;
type Answer = Record<string, unknown>;

function issueAnswer(issue: Issue): Answer {
	return { ...issue, issue: addressOfIssue(issue) };
}

export class Messaging {
	private handlers: Record<string, (sender: string, body: Body) => Promise<Answer> | Answer>;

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
			read: (s) => this.read(s),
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
	async send(sender: string, typeName: unknown, body: unknown): Promise<Answer> {
		const parsed = messages.parse(typeName, body ?? {});
		return this.handlers[parsed.type](sender, parsed.body);
	}

	/** Tell every slot with an agent running that the catalog changed; each hears of it with its next read. */
	announceCatalog(): void {
		for (const s of this.bus.sessions()) {
			const slot = slotOf(s);
			if (isLive(s) && slot) this.bus.record(BUS, slot, CATALOG, {});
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

	private async read(sender: string): Promise<Answer> {
		const pending = this.bus.pending(sender);
		this.bus.deliver(sender, pending.map((m) => m.id), now());
		this.waker.read(sender);
		const out: Answer = {
			messages: pending.filter((m) => m.type !== CATALOG).map((m) => ({ id: m.id, from: m.from, type: m.type, body: m.body, at: m.at }))
		};
		if (pending.some((m) => m.type === CATALOG)) out.catalog = (await this.catalogs.current()).render();
		return out;
	}
}
