/** Firing the bus's events: each built-in moment in a slot's work, named in EVENTS, answered by a bus Message to the slot
 * carrying what the agent is told: the coordinator's own words for it, then the handlers of the slot's repo's profile. The
 * agent reads it like any Message; one with nothing to say is recorded read, so it never wakes the agent. */

import type { AgentType } from '../agentTypes';
import type { Bus } from '../bus';
import { BUS, now, parseSlot } from '../model';
import type { Event } from '../../schemas/profiles';
import type { Skills } from './skills';

/** The Message Type of an event's record: from the bus to the slot. */
export const EVENT = 'event';

export class Events {
	constructor(
		readonly bus: Bus,
		readonly skills: Skills,
		readonly types: Record<string, AgentType>
	) {}

	/** The event happened in the slot: send it the coordinator's words, then its profile's handlers, in one Message. The start
	 * prompt carries agent_started's own, so firing it only records. */
	fire(slot: string, event: Event, about: string | null = null, kind?: AgentType, own: string[] = []): string[] {
		const last = this.bus.liveAt(slot) ?? this.bus.latestAt(slot);
		const type = kind ?? (last?.type ? this.types[last.type] : undefined);
		const [repo] = parseSlot(slot);
		const handlers = [...own, ...(type ? (this.skills.resolve(repo, type).handlers[event] ?? []) : [])];
		const told = handlers.length && event !== 'agent_started';
		this.bus.record(BUS, slot, EVENT, { name: event, ...(about ? { about } : {}), handlers }, told ? {} : { delivered: now() });
		return handlers;
	}
}
