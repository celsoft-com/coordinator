/** Firing the bus's events: each built-in moment in a slot's work, named in EVENTS, recorded on the bus and answered with
 * the handlers of the slot's repo's profile, queued to be typed into its agent as the user. */

import type { AgentType } from '../agentTypes';
import type { Bus } from '../bus';
import { BUS, now, parseSlot } from '../model';
import type { Event } from '../../schemas/profiles';
import type { Skills } from './skills';

/** The Message Type of an event's record: from the bus to the slot, read already, so it never wakes the agent. */
export const EVENT = 'event';

export class Events {
	constructor(
		readonly bus: Bus,
		readonly skills: Skills,
		readonly types: Record<string, AgentType>
	) {}

	/** The event happened in the slot: record it, and queue its handlers for the slot's agent, or its next one. The start
	 * prompt carries agent_started's own, so firing it only records. */
	fire(slot: string, event: Event, about: string | null = null, kind?: AgentType): string[] {
		const last = this.bus.liveAt(slot) ?? this.bus.latestAt(slot);
		const type = kind ?? (last?.type ? this.types[last.type] : undefined);
		const [repo] = parseSlot(slot);
		const handlers = type ? (this.skills.resolve(repo, type).handlers[event] ?? []) : [];
		this.bus.record(BUS, slot, EVENT, { name: event, ...(about ? { about } : {}), handlers }, { delivered: now() });
		if (last && handlers.length && event !== 'agent_started') {
			const text = `From this repo's profile, on ${event}:\n\n${handlers.join('\n\n')}`;
			this.bus.updateSession(last.id, { events: [...last.events, text] });
		}
		return handlers;
	}
}
