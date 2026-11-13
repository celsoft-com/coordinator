// The Hub's State, and the one way it changes: applying an Event. The Hub's server applies each Event as it
// appends it to its log (log.js); the mod applies the same Events to its own copy, with this same code, so the two
// never drift. An Event already applied is skipped, and one that skips ahead is refused, so a copy of State is
// never applied twice or out of order: at worst it's behind. Pure: loaded by Node on the Hub and by the mod.

// Messages kept in State: the latest this many.
const MESSAGES = 5000;

export const empty = () => ({ seq: 0, messages: [], pending: {}, seen: {} });

const without = (o, k) => {
  const out = { ...o };
  delete out[k];
  return out;
};

// What each kind of Event does to State.
const EVENTS = {
  // A message sent; one for a slot with no agent is also kept for its next agent (pending, by when it was sent).
  "message.sent": (s, { message }) => ({
    ...s,
    messages: [...s.messages, message].slice(-MESSAGES),
    pending: message.state === "queued" ? { ...s.pending, [message.to]: [...(s.pending[message.to] ?? []), message.at] } : s.pending,
  }),
  // A message typed into an agent that wasn't there after all: kept for the slot's next agent instead.
  "message.undelivered": (s, { to, at }) => ({
    ...s,
    messages: s.messages.map((m) => (m.to === to && m.at === at ? { ...m, state: "queued" } : m)),
    pending: { ...s.pending, [to]: [...(s.pending[to] ?? []), at] },
  }),
  // The messages kept for a slot, given to its agent as it started.
  "message.taken": (s, { slot }) => ({ ...s, pending: without(s.pending, slot) }),
  // The user has seen a slot's messages, up to this moment.
  "message.seen": (s, { slot, at }) => ({ ...s, seen: { ...s.seen, [slot]: at } }),
};

export const TYPES = Object.keys(EVENTS);

// State with one more Event applied: unchanged when it's in already; refused when one before it is missing, or of
// a kind this code doesn't know (newer than it).
export function apply(state, event) {
  if (event.seq <= state.seq) return state;
  if (event.seq !== state.seq + 1) throw Object.assign(new Error(`Event ${event.seq} came after ${state.seq}: the ones between are missing.`), { gap: true });
  const change = EVENTS[event.type];
  if (!change) throw Object.assign(new Error(`There's no Event ${event.type} in this code: it's older than the Hub's.`), { unknown: true });
  return { ...change(state, event), seq: event.seq };
}
