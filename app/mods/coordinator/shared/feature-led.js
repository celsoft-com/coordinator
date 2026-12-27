// Led, its data side (shared/features.js): what a follower's lead was last told it needs (shared/feature-runbook.js
// `standingOf`), so each thing is told once, whichever hub server tells it. Kept on the follower's slot as { lead, keys,
// at }: who was told, the keys of what it needed then, and when; written by the hub alone (hub/feature-led.js). Pure:
// loaded by Node and by the mod.

import { followersAtWork } from "./feature-runbook.js";

// What `lead` hasn't been told of its followers: [follower, needs] for each with some (followersAtWork's), a task one
// rests on again after its lead was told of it marked `again`.
export function untold(state, lead) {
  return followersAtWork(state, lead).flatMap((f) => {
    const told = state.slots[f.slot].plugins?.led;
    const keys = told?.lead === lead ? told.keys ?? [] : [];
    const needs = f.needs.filter((n) => !keys.includes(n.key)).map((n) => (n.same && keys.some((k) => k.startsWith(n.same)) ? { ...n, again: true } : n));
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
