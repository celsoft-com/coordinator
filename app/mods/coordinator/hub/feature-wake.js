// Wake-up, its hub side (hub/features.js; its data is shared/feature-wake.js): each slot whose Wake-up is on has its
// agent woken, its note typed in, each time it has rested (idle or done) for its minutes; never while it works or is
// blocked on a prompt or a usage limit stops it, never for a slot with no agent. Counted in memory from the first read that sees it resting, so
// a wake-up writes nothing, and a server that restarts only starts counting again. Woken the hub's wake_limit times in
// a row with nothing new between them (no message to the slot, no change to its Runbook), its next Wake-up asks for its
// handoff instead, and it rests (hub/feature-rest.js). Run by Node on the hub.

import { wakeText } from "../shared/feature-wake.js";
import { limitedOn } from "../shared/feature-limit.js";
import { wakeLimit } from "../shared/feature-rest.js";
import { askRest, askedOf, owed, restable } from "./feature-rest.js";

const resting = (status) => status === "idle" || status === "done";

// What's new for a slot: its last message and its Runbook as they are.
const newsOf = (state, slot) => JSON.stringify([state.messages?.findLast((m) => m.to === slot)?.at ?? null, state.slots?.[slot]?.plugins?.runbook ?? null]);

// What runs after each read of the slots' agents: for each slot, its agent's address, since when it has rested (or was
// last woken), and how many times in a row it was woken with nothing new (`woken`, as of `news`).
export function waker() {
  const rest = new Map();
  return ({ state, deliver, now }) => {
    for (const slot of rest.keys()) if (!state.slots?.[slot]?.plugins?.wake?.on || !state.agents?.[slot]) rest.delete(slot);
    for (const [slot, a] of Object.entries(state.agents ?? {})) {
      const wake = state.slots?.[slot]?.plugins?.wake;
      if (!wake?.on) continue;
      const was = rest.get(slot);
      if (!resting(a.status) || was?.address !== a.address) {
        rest.set(slot, { ...(was?.address === a.address ? was : {}), address: a.address, since: now });
        continue;
      }
      // While a usage limit stops it, nothing: it counts afresh once that's over.
      if (limitedOn(state, a.machine, now)) {
        rest.set(slot, { address: a.address, since: now });
        continue;
      }
      if (askedOf(slot) || now - was.since < wake.every * 60_000) continue;
      const news = newsOf(state, slot);
      const woken = news === was.news ? (was.woken ?? 0) + 1 : 1;
      rest.set(slot, { address: a.address, since: now, news, woken });
      const limit = wakeLimit(state);
      if (limit && woken > limit && restable(state, slot) && !owed(state, slot)) {
        askRest(slot, a, `been woken ${limit} times in a row with nothing new`, { deliver, now });
        continue;
      }
      // herdr-core's --if knows idle but not done (hub/watcher.js).
      deliver(a.address, wakeText(wake), a.status === "idle" ? { only: "idle" } : {});
    }
  };
}

export default { name: "wake", actions: {}, watchAgents: waker };
