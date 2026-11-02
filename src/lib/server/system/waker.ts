/** Wake-Ups: one short line typed into each idle wired Session with unread Messages, through Herdr, which refuses while a
 * Dialog is open. And the idle watch: an agent at rest with nothing asked is nudged, then Sean is told; an agent whose work
 * landed is ended once it comes to rest, unless its slot is kept open. */

import type { Bus } from '../bus';
import type { HerdrService } from '../herdr';
import { get } from '../log';
import { BUS, inboxOf, isLive, openAsk, SEAN, slotOf, type Message, type Session } from '../model';
import type { Settings } from '../settings';
import type { Config } from './config';

const EVERY_MS = 3000;
const LOG = get('waker');
const AT_REST = new Set(['idle', 'done']);

export const NUDGE =
	'BUS: you have been at rest with nothing asked and nothing unread. If you need Sean, ask him (send ask, then AskUserQuestion); ' +
	'if your work is done, land it and send landed; otherwise carry on and set your status.';

/** Minutes a live agent has been at rest, or null while it works, waits on Sean, has Messages to read, or is kept open. */
export function restMinutes(s: Session, messages: Message[], at = Date.now()): number | null {
	const slot = slotOf(s);
	// A follower at rest waits on its lead, which is the lead's to notice, not Sean's.
	if (!(isLive(s) && slot && AT_REST.has(s.state) && s.idle_since) || s.keep_open || s.landed_at || s.lead || s.prompts.length) return null;
	if (openAsk(messages, slot) || messages.some((m) => m.to === slot && !m.delivered)) return null;
	return (at - Date.parse(s.idle_since)) / 60000;
}

/** Gone quiet: at rest past the nudge and the alert after it, with nothing asked. */
export function quiet(s: Session, messages: Message[], settings: Settings, at = Date.now()): boolean {
	const rest = restMinutes(s, messages, at);
	return rest !== null && rest >= settings.idle_nudge_minutes + settings.idle_tell_minutes;
}

export class Waker {
	private woken = new Map<string, number>();
	/** The rest each Session was last nudged and alerted for, by its idle_since, so each rest is acted on once. */
	private nudged = new Map<string, string>();
	private told = new Map<string, string>();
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
			if (!(isLive(s) && slot && s.pane && AT_REST.has(s.state))) continue;
			// Words from Sean go first, one at a time, each typed only once the agent is at rest again.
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

	/** One pass of the idle watch: end landed agents at rest, nudge quiet ones, and tell Sean of those still quiet after. */
	async watch(at = Date.now()): Promise<void> {
		const settings = this.config.current();
		const messages = this.bus.messages();
		for (const s of this.bus.sessions()) {
			const slot = slotOf(s);
			this.tellLeadIfBlocked(s);
			if (!(isLive(s) && slot && s.pane && AT_REST.has(s.state))) continue;
			if (s.landed_at && !s.keep_open && !this.bus.pending(slot).length) {
				await this.end(slot);
				continue;
			}
			const rest = restMinutes(s, messages, at);
			if (rest === null) continue;
			if (rest >= settings.idle_nudge_minutes && this.nudged.get(s.id) !== s.idle_since && (await this.herdr.wake(s.pane, NUDGE)))
				this.nudged.set(s.id, s.idle_since!);
			if (rest >= settings.idle_nudge_minutes + settings.idle_tell_minutes && this.told.get(s.id) !== s.idle_since) {
				this.told.set(s.id, s.idle_since!);
				const text = `${slot} has been at rest ${Math.round(rest)} minutes with nothing asked, after a nudge.`;
				this.bus.record(BUS, SEAN, 'message', { to: SEAN, text });
			}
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
		const text = `${slot}, which you lead, is blocked on a prompt in its session; tell Sean if it needs him there.`;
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
