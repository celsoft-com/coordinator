// Wake-up, its data side (shared/features.js): a slot's agent woken by the hub each time it has rested (idle or done)
// for `every` minutes, typed its own `note`, while it's on (hub/feature-wake.js does the waking). Kept as
// { on, every, note, by, at }. Pure: loaded by Node and by the mod.

import { restAfter } from "./feature-rest.js";

export const EVERY = { least: 5, most: 1440, default: 15 };

// What the agent is typed as it's woken.
export const wakeText = ({ every, note }) =>
  `From coordinator: Wake-up (you've rested ${every} minutes; send wake with off true to stop these): ${note || "Check on your work and keep it moving."}`;

export default {
  name: "wake",
  fields: ["on", "every", "note", "by", "at"],
  empty: () => ({ on: false }),
  change: (_data, { off, every, note }, { at, by, state, refuse, strict }) => {
    if (off) return { on: false, by, at };
    const n = every ?? EVERY.default;
    if (!Number.isInteger(n) || n < EVERY.least || n > EVERY.most) refuse(`A wake-up's every is whole minutes, ${EVERY.least} to ${EVERY.most}.`);
    // As the hub appends it only: one kept from before replays as it was.
    const rest = strict ? restAfter(state) : 0;
    if (rest && n >= rest) refuse(`A wake-up every ${n} minutes would never fire: an agent that has rested ${rest} minutes (the hub's rest_after) is asked for its handoff and shut down, and a slot with no agent is never woken. ${rest > EVERY.least ? `Give an every under ${rest}.` : "No wake-up fires while rest_after is that short."}`);
    const words = typeof note === "string" ? note.trim() : "";
    if (words.length > 500) refuse("A wake-up's note is at most 500 characters.");
    return { on: true, every: n, ...(words ? { note: words } : {}), by, at };
  },
  writers: "own",
  tell: (_change, _before, after) =>
    after.on
      ? `The user turned on your wake-up: each time you've rested ${after.every} minutes, you're woken${after.note ? ` with: ${after.note}` : ""}. Send wake with off true to stop it.`
      : "The user turned off your wake-up.",
  bus: {
    type: "wake",
    about: `Your wake-up: while it's on, the hub wakes you each time you've rested (idle or done, never working or blocked on a prompt) for every minutes (${EVERY.least} to ${EVERY.most}, ${EVERY.default} by default), typing your note to yourself, such as what to check. An every at or above the hub's rest_after is refused, since your agent is shut down for resting first. Sending it again replaces it; off true turns it off. Use it to keep work moving while you wait on something outside Coordinator, and turn it off once there's nothing to wait on. A lead needs none for its followers or for issues with no slot: it's told of each.`,
    short: "wake yourself after resting every minutes, or stop",
    body: {
      every: { type: "integer", description: `minutes resting before each wake-up (optional, ${EVERY.default})` },
      note: { type: "string", description: "what you're told as you wake (optional)" },
      off: { type: "boolean", description: "turn it off (optional)" },
    },
  },
};
