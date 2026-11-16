// Messages on the hub, as the mod reads and sends them: the user's inbox by slot, a slot's conversation, the
// slots whose messages wait for an agent, and the user's own messages to a slot.

import { coordJson } from "./install.js";

// The user's message to a slot's agent: delivered, or kept for its next agent.
export const sendToSlot = (slot, text) => coordJson(["send", slot, text]);

// The user has seen a slot's messages.
export const markSeen = (slot) => coordJson(["seen", slot]);


// The user's messages new since `before` ({ slot: last.at }) in the hub's inbox, as [{ slot, message }]: a slot new
// since has everything new.
export function newForUser(before, inbox) {
  return Object.entries(inbox)
    .filter(([slot, e]) => e.last && e.last.at > (before[slot] ?? "") && e.unread > 0)
    .map(([slot, e]) => ({ slot, message: e.last }));
}

// The latest message time per slot, to compare the next read with.
export const lastSeenTimes = (inbox) => Object.fromEntries(Object.entries(inbox).map(([slot, e]) => [slot, e.last?.at ?? ""]));
