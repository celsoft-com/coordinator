// Usage limits, its data side (shared/features.js; hub/feature-limit.js does the work): agents whose turn Claude refused,
// most of all for its usage limit, and what the hub keeps of each such stop while it lasts, on its own record, so a
// restarted hub goes on trying: { limits: { <who>: { since, said, tries, next, lifted } } }, `<who>` the account a usage
// limit stopped (whoOf), else the one slot that failed for some other reason, `said` Claude's own line, `tries` how many
// times an agent was tried again, `next` when one is tried next (ms), `lifted` once one got through and the rest are
// being brought back. Pure: loaded by Node and by the mod.

// Claude's own words for a usage limit, never for a conversation too long for its context.
const WORDS = /hit your .*limit|usage limit|out of .*(usage|credits)|credit balance|· resets /i;
export const saysLimit = (text) => WORDS.test(text ?? "");

// Whether an agent (State's agents entry) stopped because Claude refused its turn, and whether surely for a usage limit.
export const refused = (agent) => agent?.status === "error";
export const limited = (agent) => refused(agent) && saysLimit(agent.said);

// What a stopped agent's stop is kept under: the account a usage limit holds for (Claude's login is its machine's), or,
// when it's not surely one, the slot alone, so its trouble holds up no other. A hub whose computer has no name yet names
// it so.
export const whoOf = (slot, agent) => (limited(agent) ? agent.machine || "the hub" : slot);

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
