// Messages on the hub, as the mod reads and sends them: the user's inbox by slot, a slot's conversation, the
// slots whose messages wait for an agent, and the user's own messages to a slot.

import { hubs } from "./store.js";
import { coordJson } from "./install.js";
import { lacks } from "./hub-issues.js";
import { machineKey } from "./machine.js";

// { [machine key]: { inbox: { slot: { unread, last } }, waiting: { slot: count } } } from the hub, when it can answer.
export async function readMail() {
  const out = {};
  for (const h of hubs().filter((h) => h.online && lacks(h.machine).length === 0)) {
    try {
      out[machineKey(h.machine)] = await coordJson(h.machine, ["inbox"]);
    } catch {}
  }
  return out;
}

// A slot's last messages, to it and from it, oldest first.
export const slotMessages = (machine, slot, limit = 30) => coordJson(machine, ["log", String(limit), "--slot", slot]);

// The user's message to a slot's agent: delivered, or kept for its next agent.
export const sendToSlot = (machine, slot, text) => coordJson(machine, ["send", slot, text]);

// The user has seen a slot's messages.
export const markSeen = (machine, slot) => coordJson(machine, ["seen", slot]);

// A Claude started in a slot outside Coordinator, taken on: told what an agent started here is told.
export const adoptAgent = (machine, address, slot) => coordJson(machine, ["adopt", address.split("/").pop(), "--slot", slot]);

// The user's messages new since `before` ({ key: { slot: last.at } }), as [{ machine, slot, message }].
export function newForUser(before, mail) {
  const out = [];
  for (const [key, m] of Object.entries(mail)) {
    for (const [slot, e] of Object.entries(m.inbox ?? {})) {
      // A hub not read before has nothing new; a slot new on a hub read before has everything new.
      const was = before[key] === undefined ? undefined : before[key][slot] ?? "";
      if (was !== undefined && e.last && e.last.at > was && e.unread > 0) out.push({ machine: key || null, slot, message: e.last });
    }
  }
  return out;
}

// The latest message time per slot, to compare the next read with.
export const lastSeenTimes = (mail) =>
  Object.fromEntries(Object.entries(mail).map(([key, m]) => [key, Object.fromEntries(Object.entries(m.inbox ?? {}).map(([slot, e]) => [slot, e.last?.at ?? ""]))]));
