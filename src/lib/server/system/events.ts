/** Firing the bus's events: each built-in moment in a slot's work, named in EVENTS, answered by a bus Message to the slot
 * carrying what the agent is told: the coordinator's built-in handlers first, then the handlers of the slot's repo's profile,
 * their variables filled in. The agent reads it like any Message; one with nothing to say is recorded read, so it never wakes
 * the agent. Reminders, turn_ended's handlers, come due by the agent's turns and are quiet: at most one waits. */

import type { AgentType } from '../agentTypes';
import { builtIns } from '../brief';
import type { Bus } from '../bus';
import { BUS, isReminder, now, parseSlot, type Session } from '../model';
import { fill, type Event } from '../../schemas/profiles';
import type { Skills } from './skills';

/** The Message Type of an event's record: from the bus to the slot. */
export const EVENT = 'event';

/** What a handler's variables are filled with for an agent: its slot and folder, the user, and the event's own. */
export function variables(slot: string, s: Session | null | undefined, user: string, own: Record<string, string | null | undefined> = {}): Record<string, string> {
	const [repo, track] = parseSlot(slot);
	const all: Record<string, string | null | undefined> = { repo, track, slot, worktree: s?.cwd, user, ...own };
	return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => !!e[1]));
}

export class Events {
	constructor(
		readonly bus: Bus,
		readonly skills: Skills,
		readonly types: Record<string, AgentType>,
		readonly user: () => string
	) {}

	/** The event happened in the slot: send it the built-in handlers, then its profile's, in one Message. `other` is the other
	 * slot of a lead event. The start prompt carries agent_started's, so firing it only records. */
	fire(slot: string, event: Event, about: string | null = null, kind?: AgentType, other?: string): string[] {
		const last = this.bus.liveAt(slot) ?? this.bus.latestAt(slot);
		const type = kind ?? (last?.type ? this.types[last.type] : undefined);
		const [repo] = parseSlot(slot);
		const values = variables(slot, last, this.user(), { issue: about, [event.startsWith('lead_') ? 'lead' : 'follower']: other });
		const own = event === 'agent_started' ? [] : builtIns(event, { repo, leash: last?.leash ?? 'gated', keepOpen: last?.keep_open ?? false, lead: last?.lead ?? null, other });
		const handlers = [...own, ...(type ? (this.skills.resolve(repo, type, last?.profile ?? null).handlers[event] ?? []) : []).map((t) => fill(t, values))];
		const told = handlers.length && event !== 'agent_started';
		this.bus.record(BUS, slot, EVENT, { name: event, ...(about ? { about } : {}), handlers }, told ? {} : { delivered: now() });
		return handlers;
	}

	/** Herdr saw the slot's agent finish a turn: count it, and give the Reminders it brings due, in one quiet Message, unless
	 * one still waits unread or the work has landed. */
	turnEnded(slot: string): void {
		const s = this.bus.liveAt(slot);
		if (!s) return;
		const turns = s.turns + 1;
		this.bus.updateSession(s.id, { turns });
		const type = s.type ? this.types[s.type] : undefined;
		if (!type || s.landed_at || this.bus.pending(slot).some(isReminder)) return;
		const values = variables(slot, s, this.user(), { turns: String(turns) });
		const due = this.skills.resolve(parseSlot(slot)[0], type, s.profile).reminders.filter((r) => turns % r.every === 0).map((r) => fill(r.text, values));
		if (due.length) this.bus.record(BUS, slot, EVENT, { name: 'turn_ended', handlers: due });
	}
}
