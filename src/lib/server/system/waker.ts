/** Wake-Ups: one short line typed into each idle wired Session with unread Messages, through Herdr, which refuses while a
 * Dialog is open. And ending an agent whose work landed once it comes to rest, unless its slot is kept open. An agent that is
 * only idle is never typed into; the page flags it gone quiet ({@link quiet}). */

import type { Bus } from '../bus';
import type { HerdrService } from '../herdr';
import { get } from '../log';
import { BUS, inboxOf, isLive, openAsk, slotOf, USER, type Message, type Session } from '../model';
import type { Settings } from '../settings';
import type { Config } from './config';
import { PR_OPEN } from '../stages';

const EVERY_MS = 3000;
const LOG = get('waker');
const AT_REST = new Set(['idle', 'done']);
/** An event's handlers are typed as soon as Herdr takes them: Claude Code queues text typed while it works. */
const TAKES_EVENTS = new Set(['idle', 'done', 'working']);

/** Minutes a live agent has been at rest, or null while it works, waits on the user, has Messages to read, or is kept open. */
export function restMinutes(s: Session, messages: Message[], at = Date.now()): number | null {
	const slot = slotOf(s);
	// A follower at rest waits on its lead, which is the lead's to notice, not the user's.
	if (!(isLive(s) && slot && AT_REST.has(s.state) && s.idle_since) || s.keep_open || s.landed_at || s.stage === PR_OPEN || s.lead || s.finishing || s.prompts.length) return null;
	if (openAsk(messages, slot) || messages.some((m) => m.to === slot && !m.delivered)) return null;
	return (at - Date.parse(s.idle_since)) / 60000;
}

/** Gone quiet: at rest past the Idle warning, with nothing asked. */
export function quiet(s: Session, messages: Message[], settings: Settings, at = Date.now()): boolean {
	const rest = restMinutes(s, messages, at);
	return rest !== null && rest >= settings.idle_warning_minutes;
}

export class Waker {
	private woken = new Map<string, number>();
	/** The asks whose Dialog was dismissed, so each is dismissed only once. */
	private dismissed = new Set<number>();
	/** Followers whose lead was told they are blocked, until they are not. */
	private blocked = new Set<string>();

	constructor(
		readonly bus: Bus,
		readonly herdr: HerdrService,
		readonly config: Config,
		/** End a slot's agent, for one whose work landed. */
		readonly end: (slot: string) => Promise<void> = async () => {}
	) {}

	async step(): Promise<string[]> {
		const retry = this.config.current().wake_retry_seconds * 1000;
		const woken: string[] = [];
		for (const s of this.bus.sessions()) {
			const slot = inboxOf(s);
			if (isLive(s) && slot && s.pane && s.events.length && TAKES_EVENTS.has(s.state)) {
				if (await this.herdr.wake(s.pane, s.events[0])) this.bus.updateSession(s.id, { events: s.events.slice(1) });
				continue;
			}
			if (isLive(s) && slot && s.pane && s.state === 'blocked') await this.dismissAnswered(slot, s.pane);
			if (!(isLive(s) && slot && s.pane && AT_REST.has(s.state))) continue;
			// Words from the user go first, one at a time, each typed only once the agent is at rest again.
			if (s.prompts.length) {
				if (await this.herdr.wake(s.pane, s.prompts[0])) this.bus.updateSession(s.id, { prompts: s.prompts.slice(1) });
				continue;
			}
			const pending = this.bus.pending(slot);
			if (!pending.length || Date.now() - (this.woken.get(slot) ?? 0) < retry) continue;
			const senders = [...new Set(pending.map((m) => m.from))].sort().join(', ');
			if (await this.herdr.wake(s.pane, `BUS: ${pending.length} new from ${senders}. Read them with the bus send tool, type read.`)) {
				this.woken.set(slot, Date.now());
				woken.push(slot);
			}
		}
		return woken;
	}

	/** An agent blocked on the question it asked the user, who answered on the page or through their console instead, never
	 * hears that answer while the Dialog refuses its Wake-Up: close the Dialog once, so the next pass wakes it. */
	private async dismissAnswered(slot: string, pane: string): Promise<void> {
		const ask = openAsk(this.bus.messages(), slot);
		if (!ask || this.dismissed.has(ask.id) || !this.bus.pending(slot).some((m) => m.from === USER && m.id > ask.id)) return;
		this.dismissed.add(ask.id);
		await this.herdr.dismiss(pane);
	}

	/** End each landed agent, or one whose final PR waits on its merge, once it comes to rest with nothing to read, unless its slot is kept open. */
	async watch(): Promise<void> {
		for (const s of this.bus.sessions()) {
			const slot = slotOf(s);
			this.tellLeadIfBlocked(s);
			if (!(isLive(s) && slot && s.pane && AT_REST.has(s.state))) continue;
			if ((s.landed_at || (s.stage === PR_OPEN && this.bus.landing(slot)?.end)) && !s.keep_open && !this.bus.pending(slot).length && !s.events.length) await this.end(slot);
		}
	}

	/** A follower blocked on a dialog waits on someone who may never look at it, so its lead is told, once per block. */
	private tellLeadIfBlocked(s: Session): void {
		const slot = slotOf(s);
		if (!(isLive(s) && slot && s.lead && s.state === 'blocked')) {
			this.blocked.delete(s.id);
			return;
		}
		if (this.blocked.has(s.id)) return;
		this.blocked.add(s.id);
		const text = `${slot}, which you lead, is blocked on a prompt in its session; tell the user if it needs them there.`;
		this.bus.record(BUS, s.lead, 'message', { to: s.lead, text });
	}

	/** The slot's agent read its Messages, so the next one wakes it at once. */
	read(slot: string): void {
		this.woken.delete(slot);
	}

	async run(stop: () => boolean): Promise<void> {
		while (!stop()) {
			try {
				await this.step();
				await this.watch();
			} catch (e) {
				LOG.exception(e, 'a Wake-Up pass failed');
			}
			await new Promise((r) => setTimeout(r, EVERY_MS));
		}
	}
}
