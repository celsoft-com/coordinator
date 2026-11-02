/** Acting on typed Messages, sent by a lane address or sean: each Message Type's body is handled by the one method registered for it. */

import type { Bus } from '../bus';
import * as messages from '../messages';
import { addressOfIssue, BUS, isLive, now, Refused, SEAN, sessionAddress, type Issue, type IssueMove, type IssueState } from '../model';
import type { Catalogs } from './catalog';
import type { Issues } from './issues';
import type { Lanes } from './lanes';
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
		readonly lanes: Lanes,
		readonly issues: Issues,
		readonly catalogs: Catalogs,
		readonly waker: Waker
	) {
		this.handlers = {
			message: (s, b) => this.message(s, b),
			start: (s, b) => this.start(s, b),
			stop: (s, b) => this.stop(s, b),
			resume: (s, b) => this.resume(s, b),
			adopt: (s, b) => this.adopt(s, b),
			status: (s, b) => this.status(s, b),
			read: (s) => this.read(s),
			issue_open: async (s, b) => issueAnswer(await this.issues.open(s, b.slug, b.title, b.description, b.repo, b.holder)),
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

	/** Act on one typed Message from a lane address (or sean) and return the bus's answer. */
	async send(sender: string, typeName: unknown, body: unknown): Promise<Answer> {
		const parsed = messages.parse(typeName, body ?? {});
		return this.handlers[parsed.type](sender, parsed.body);
	}

	/** Tell every lane with an agent running that the catalog changed; each hears of it with its next read. */
	announceCatalog(): void {
		for (const s of this.bus.sessions()) {
			const lane = sessionAddress(s);
			if (isLive(s) && lane) this.bus.record(BUS, lane, CATALOG, {});
		}
	}

	// Messages and lanes

	private async message(sender: string, body: Body): Promise<Answer> {
		if (body.about) this.issues.exists(body.about);
		if (body.to !== SEAN) this.lanes.known(body.to);
		const msg = this.bus.record(sender, body.to, 'message', body);
		if (body.to !== SEAN && !this.bus.liveAt(body.to)) {
			await this.lanes.bringUp(body.to);
			return { sent: msg.id, to: body.to, held: 'no agent is running there, so the bus is bringing the lane back up' };
		}
		return { sent: msg.id, to: body.to };
	}

	private async start(sender: string, body: Body): Promise<Answer> {
		const session = await this.launcher.start(body.type, body.key, body.task, sender, body.repo);
		this.bus.record(sender, BUS, 'start', body, { started: sessionAddress(session) });
		return { started: sessionAddress(session), session: session.id };
	}

	private async adopt(sender: string, body: Body): Promise<Answer> {
		const session = await this.launcher.adopt(body.type, body.key, body.task, sender, body.repo);
		this.bus.record(sender, BUS, 'adopt', body);
		return { adopted: sessionAddress(session) };
	}

	private async stop(sender: string, body: Body): Promise<Answer> {
		await this.launcher.stop(body.to);
		this.bus.record(sender, BUS, 'stop', body);
		return { stopping: body.to };
	}

	private async resume(sender: string, body: Body): Promise<Answer> {
		this.lanes.known(body.to);
		if (this.bus.liveAt(body.to)) throw new Refused(`${body.to} already has an agent running`);
		await this.lanes.bringUp(body.to);
		this.bus.record(sender, BUS, 'resume', body);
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
