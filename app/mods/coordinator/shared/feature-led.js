// Led, its data side (shared/features.js): what a follower's lead was last told it needs (shared/feature-runbook.js
// `standingOf`), so each thing is told once, whichever hub server tells it. Kept on the follower's slot as { lead, keys,
// at }: who was told, the keys of what it needed then, and when; written by the hub alone (hub/feature-led.js). The open
// issues with no slot a lead was told of (derive.js `unslottedOf`) are kept the same way on its own slot. Pure: loaded
// by Node and by the mod.

import { followersAtWork } from "./feature-runbook.js";
import { unslottedOf } from "./derive.js";

// The keys of what `lead` was told a follower needs.
export function toldOf(state, lead, slot) {
  const told = state.slots[slot]?.plugins?.led;
  return told?.lead === lead ? told.keys ?? [] : [];
}

// The open issues with no slot `lead` hears of, as what its own slot needs, or null for none; each told once, after a
// while (`later`), since one just opened is often about to be started.
function issuesNeed(state, lead) {
  const needs = unslottedOf(state, lead).map((i) => ({ key: `issue ${i.id}`, later: "unslotted", why: `${i.id}: ${i.title}` }));
  return needs.length ? { slot: lead, needs } : null;
}

// What `lead` hasn't been told: [follower, needs] for each of its followers with some (followersAtWork's), and its own
// slot's for the open issues with no slot.
export function untold(state, lead) {
  return [...followersAtWork(state, lead), issuesNeed(state, lead)].filter(Boolean).flatMap((f) => {
    const keys = toldOf(state, lead, f.slot);
    const needs = f.needs.filter((n) => !keys.includes(n.key));
    return needs.length ? [[f, needs]] : [];
  });
}

export default {
  name: "led",
  fields: ["lead", "keys.[]", "at"],
  references: [{ at: "lead", to: "slot" }],
  empty: () => ({}),
  change: (_data, { lead, keys }, { at, refuse }) => {
    if (typeof lead !== "string" || !Array.isArray(keys)) refuse("What a lead was told is { lead, keys }.");
    return { lead, keys, at };
  },
  writers: "user",
};
