// Usage limits, its data side (shared/features.js; hub/feature-limit.js does the work): agents whose turn Claude refused,
// most of all for its usage limit, and what the hub keeps of each such stop while it lasts, on its own record, so a
// restarted hub goes on trying: { limits: { <who>: { since, said, tries, next, lifted } } }, `<who>` the account a usage
// limit stopped (whoOf), else the one slot that failed for some other reason, `said` Claude's own line, `tries` how many
// times an agent was tried again, `next` when one is tried next (ms), `lifted` once one got through and the rest are
// being brought back. While an account's limit lasts (limitedOn) everything that would wake or start an agent on its
// machines waits: messages and Steps (hub/messages.js), starts and returns (worker/throttle.js), wake-ups, handoffs asked
// for, and what a lead is told. Pure: loaded by Node and by the mod.

// Claude's own words for a usage limit, never for a conversation too long for its context.
const WORDS = /hit your .*limit|usage limit|out of .*(usage|credits)|credit balance|· resets /i;
export const saysLimit = (text) => WORDS.test(text ?? "");

// Whether an agent (State's agents entry) stopped because Claude refused its turn, and whether surely for a usage limit.
export const refused = (agent) => agent?.status === "error";
export const limited = (agent) => refused(agent) && saysLimit(agent.said);

// The Claude account a machine is signed in to, as its stats read it (claudeAccount, worker/throttle.js), so machines
// sharing one stop and go on together; else the machine's own name (none yet on a hub whose computer has none).
const accountOn = (state, machine) => state?.stats?.[machine]?.claude ?? (machine || "the hub");
// The machines an account's limit stopped, for the user to read.
export const machinesOf = (state, who) => {
  const on = Object.keys(state?.stats ?? {}).filter((m) => state.stats[m].claude === who);
  return on.length ? on.join(", ") : who;
};

// What a stopped agent's stop is kept under: the account a usage limit holds for, or, when it's not surely one, the slot
// alone, so its trouble holds up no other.
export const whoOf = (slot, agent, state) => (limited(agent) ? accountOn(state, agent.machine) : slot);

// A limit of one model's, which agents on another go on through.
const ONE_MODEL = /\b(opus|sonnet|haiku|fable)\b/i;
// How long after its next try a hold still stands. Each try sets the next, so it only runs out when nobody is left to
// try: what's held is let go then, and is the try.
const HOLDS_MS = 5 * 60_000;

// Whether a usage limit stops the agents on `machine` now.
export function limitedOn(state, machine, now = Date.now()) {
  const limit = state?.hubPlugins?.hub?.plugins?.limit?.limits?.[accountOn(state, machine)];
  return Boolean(limit && !limit.lifted && saysLimit(limit.said) && !ONE_MODEL.test(limit.said) && now < limit.next + HOLDS_MS);
}
// Whether what's sent to `agent` (State's agents entry) waits: its account is limited, or it's stopped itself, until the
// hub has it carry on.
export const heldFor = (state, agent, now) => limited(agent) || limitedOn(state, agent?.machine, now);

// What a stopped agent is typed.
export const carryOn = (said) => `From coordinator: Claude refused your last turn${said ? ` ("${said}")` : ""}. It should answer again now: carry on from where you were, with anything that came for you meanwhile.`;

export default {
  name: "limit",
  on: "hub",
  fields: ["limits.*.since", "limits.*.said", "limits.*.tries", "limits.*.next", "limits.*.lifted"],
  empty: () => ({ limits: {} }),
  // One stop as it is now, or null once it's over.
  change: (data, { who, limit }, { refuse }) => {
    if (typeof who !== "string" || !who) refuse("A usage limit is an account's, or a slot's.");
    const { [who]: _, ...rest } = data.limits;
    return { limits: limit ? { ...rest, [who]: limit } : rest };
  },
  writers: "user",
};
