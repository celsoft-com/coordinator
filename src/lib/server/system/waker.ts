/** Wake-Ups: one short line typed into an idle wired Session when a Message that needs it arrives, through Herdr, which
 * refuses while a Dialog is open. A working agent hears of its Messages from its plugin's hook instead, so nothing is typed
 * into it. Each arrival wakes once, quiet Messages never, and a slot woken past the wake budget in an hour is not woken
 * again until the user messages it. And ending an agent whose work landed once it comes to rest, unless its slot is kept
 * open. An agent that is only idle is never typed into; the page flags it gone quiet ({@link quiet}). */

import type { Bus } from '../bus';
import type { HerdrService } from '../herdr';
import { get } from '../log';
import { BUS, inboxOf, isLive, isQuiet, openAsk, slotOf, USER, type Message, type Session } from '../model';
import type { Settings } from '../settings';
import type { Config } from './config';
import { PR_OPEN } from '../stages';

const EVERY_MS = 3000;
const LOG = get('waker');
const AT_REST = new Set(['idle', 'done']);
const HOUR_MS = 3600_000;
/** What is typed: never how many or from whom, since more may come before the agent reads. */
export const WAKE_LINE = 'BUS: Messages are waiting. Read them with the bus send tool, type read.';

/** Whether a Message wakes the slot's idle agent: one from the user or the bus (its events with something to say, PR news,
 * its followers' landings), or from a slot it works with, its lead, a follower, the slot that started it or one it started.
 * Catalog changes, Reminders, and other slots' Messages are quiet: the agent hears of them on its next turn. The console, the user's
 * inbox, is woken for every Message to the user. */
export function wakes(m: Message, slot: string, sessions: Session[]): boolean {
	if (isQuiet(m)) return false;
	if (slot === USER || m.from === USER || m.from === BUS) return true;
	const at = (x: string) => sessions.filter((s) => slotOf(s) === x).at(-1);
	const mine = at(slot);
	const theirs = at(m.from);
	return mine?.lead === m.from || theirs?.lead === slot || mine?.parent === m.from || theirs?.parent === slot;
}

/** Minutes a live agent has been at rest, or null while it works, waits on the user, has Messages to read, or is kept open. */
export function restMinutes(s: Session, messages: Message[], at = Date.now()): number | null {
	const slot = slotOf(s);
	// A follower at rest waits on its lead, which is the lead's to notice, not the user's.
	if (!(isLive(s) && slot && AT_REST.has(s.state) && s.idle_since) || s.keep_open || s.landed_at || s.stage === PR_OPEN || s.lead || s.finishing) return null;
	if (openAsk(messages, slot) || messages.some((m) => m.to === slot && !m.delivered)) return null;
	return (at - Date.parse(s.idle_since)) / 60000;
}

/** Gone quiet: at rest past the Idle warning, with nothing asked. */
export function quiet(s: Session, messages: Message[], settings: Settings, at = Date.now()): boolean {
	const rest = restMinutes(s, messages, at);
	return rest !== null && rest >= settings.idle_warning_minutes;
}

export class Waker {
	/** The newest Message each slot was woken for, so an arrival wakes it once. */
	private woken = new Map<string, number>();
	/** When each slot was woken in the last hour, for the wake budget. */
	private times = new Map<string, number[]>();
	/** Slots past the wake budget, with the newest Message then, until the user messages them. */
	private held = new Map<string, number>();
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

	async step(at = Date.now()): Promise<string[]> {
		const budget = this.config.current().wake_budget;
		const sessions = this.bus.sessions();
		const woken: string[] = [];
		for (const s of sessions) {
			const slot = inboxOf(s);
			if (isLive(s) && slot && s.pane && s.state === 'blocked') await this.dismissAnswered(slot, s.pane);
			if (!(isLive(s) && slot && s.pane && AT_REST.has(s.state))) continue;
			const pending = this.bus.pending(slot);
			const held = this.held.get(slot);
			if (held !== undefined && pending.some((m) => m.from === USER && m.id > held)) {
				this.held.delete(slot);
				this.times.delete(slot);
			}
			const newest = Math.max(0, ...pending.filter((m) => wakes(m, slot, sessions)).map((m) => m.id));
			if (newest <= (this.woken.get(slot) ?? 0) || this.held.has(slot)) continue;
			const recent = (this.times.get(slot) ?? []).filter((t) => at - t < HOUR_MS);
			if (recent.length >= budget) {
				this.held.set(slot, newest);
				this.bus.record(BUS, USER, 'message', {
					to: USER,
					text: `${slot} was woken ${recent.length} times in the last hour, past the wake budget, so the bus stops waking it until you message it.`
				});
				continue;
			}
			// A wake Herdr refused (a Dialog open, the user's draft in the box) is tried again on the next pass.
			if (await this.herdr.wake(s.pane, WAKE_LINE)) {
				this.woken.set(slot, newest);
				this.times.set(slot, [...recent, at]);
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
			if ((s.landed_at || (s.stage === PR_OPEN && this.bus.landing(slot)?.end)) && !s.keep_open && !this.bus.pending(slot).some((m) => !isQuiet(m))) await this.end(slot);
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
