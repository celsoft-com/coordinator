// Rest, its data side (shared/features.js; hub/feature-rest.js asks and shuts down): an agent that has rested long
// enough is asked for its handoff, then shut down, and its slot's next start is fresh, opening with that handoff.
// Kept on the slot as { asked, why, handoff: { text, at }, rested }: when it was asked and why, the handoff its agent
// sent, and when it was shut down; all of it cleared once a fresh start has given the handoff. Pure: loaded by Node
// and by the mod.

const MOST = 4000;
// The hub's settings' defaults: minutes an agent rests, and Wake-ups in a row with nothing new, before it's asked for
// its handoff; 0 turns either off.
export const REST_AFTER = 55;
export const WAKE_LIMIT = 3;
const setting = (state, name, dflt) => (Number.isInteger(state.hub?.[name]) ? state.hub[name] : dflt);
export const restAfter = (state) => setting(state, "rest_after", REST_AFTER);
export const wakeLimit = (state) => setting(state, "wake_limit", WAKE_LIMIT);

// What a resting agent is typed as it's asked for its handoff (`why`: what it has done, such as rested 30 minutes).
export const askText = (why) =>
  `From coordinator: You've ${why}. Send handoff with where you stand (what's done, what's next, and anything your next agent needs that isn't in your Runbook or issue), then end your turn. Your agent is shut down then, and the next one starts fresh from your handoff and your current Step, so nothing old is sent again uncached.`;

// What a fresh start after resting opens with: the handoff, then its current Step (`step`, as stepText says it).
export const handoffText = (handoff, step) =>
  [handoff?.text ? `Your handoff, from before you rested:\n\n${handoff.text}` : "", step].filter(Boolean).join("\n\n");

export default {
  name: "rest",
  fields: ["asked", "why", "handoff.text", "handoff.at", "rested"],
  empty: () => ({}),
  // The agent's handoff (its bus type's body, { text }); the hub's ask, its shutdown (rested) and its fresh start
  // (given, which clears it all).
  change: (data, c, { at, by, refuse }) => {
    if (c.text !== undefined) {
      const text = typeof c.text === "string" ? c.text.trim() : "";
      if (!text) refuse("A handoff says where you stand.");
      if (text.length > MOST) refuse(`A handoff is at most ${MOST} characters.`);
      return { ...data, handoff: { text, at } };
    }
    if (by) refuse("Only the hub asks for a handoff, shuts an agent down or clears it.");
    if (c.ask) return { asked: at, why: String(c.ask) };
    if (c.rested) return { ...data, rested: at };
    if (c.given) return {};
    refuse("A change to rest is a handoff (text), an ask, rested or given.");
  },
  writers: "own",
  answer: (after, { by }) => (by ? "Your handoff is kept. End your turn now: your agent is shut down, and the next one starts fresh from it." : after),
  bus: {
    type: "handoff",
    about: "Where you stand, for your next agent, when the hub asks for it as your agent rests: what's done, what's next, and anything it needs that isn't in your Runbook or issue. End your turn after it: your agent is shut down, and the next one starts fresh, opening with your handoff and your current Step.",
    short: "say where you stand before your agent rests",
    body: { text: { type: "string", description: "where you stand" } },
    required: ["text"],
  },
};
