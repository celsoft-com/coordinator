// Wake-up, its hub side (hub/features.js; its data is shared/feature-wake.js): each slot whose Wake-up is on has its
// agent woken, its note typed in, each time it has rested (idle or done) for its minutes; never while it works or is
// blocked on a prompt, never for a slot with no agent. Counted in memory from the first read that sees it resting, so
// a wake-up writes nothing, and a server that restarts only starts counting again. Run by Node on the hub.

import { wakeText } from "../shared/feature-wake.js";

const resting = (status) => status === "idle" || status === "done";

// What runs after each read of the slots' agents: for each slot, its agent's address and since when it has rested
// (or was last woken).
export function waker() {
  const rest = new Map();
  return ({ state, deliver, now }) => {
    for (const slot of rest.keys()) if (!state.slots?.[slot]?.plugins?.wake?.on || !state.agents?.[slot]) rest.delete(slot);
    for (const [slot, a] of Object.entries(state.agents ?? {})) {
      const wake = state.slots?.[slot]?.plugins?.wake;
      if (!wake?.on) continue;
      const was = rest.get(slot);
      if (!resting(a.status) || was?.address !== a.address) {
        rest.set(slot, { address: a.address, since: now });
        continue;
      }
      if (now - was.since < wake.every * 60_000) continue;
      rest.set(slot, { address: a.address, since: now });
      // herdr-core's --if knows idle but not done (hub/watcher.js).
      deliver(a.address, wakeText(wake), a.status === "idle" ? { only: "idle" } : {});
    }
  };
}

export default { name: "wake", actions: {}, watchAgents: waker };
