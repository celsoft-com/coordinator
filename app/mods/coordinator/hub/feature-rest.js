// Rest, its hub side (hub/features.js; its data is shared/feature-rest.js): an agent that has rested (idle or done) for
// the hub's rest_after minutes, or been woken wake_limit times in a row with nothing new (hub/feature-wake.js), is
// asked for its handoff while its prompt cache is still warm; once it rests again after sending it, or REST_WAIT after
// the ask with none, its terminal is ended and its slot marked rested, so its next start is fresh (work.js startSlot).
// Never while it works, is blocked on a prompt or is stopped by a usage limit, never the Error Watcher's slot, never a slot nothing would bring back
// (work.js startable). Counted in memory from the first read that sees it resting, as Wake-up is. Run by Node on the hub.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { askText, REST_AFTER, WAKE_LIMIT } from "../shared/feature-rest.js";
import { parseSlot } from "../shared/shared.js";
import { hc } from "../worker/hc.js";
import { startable } from "./work.js";
import { limitedOn, refused } from "../shared/feature-limit.js";
import { untold } from "../shared/feature-led.js";
import { GROUP as WATCH_GROUP } from "./watcher.js";

// How long an agent asked for its handoff has to send one before it's shut down anyway.
const REST_WAIT = 10 * 60_000;
const RUN = fileURLToPath(new URL("./hub-run.js", import.meta.url));
const AS_USER = { ...process.env, COORD_AS_SLOT: "" };

const resting = (status) => status === "idle" || status === "done";
const setting = (state, name, dflt) => (Number.isInteger(state.hub?.[name]) ? state.hub[name] : dflt);
export const restAfter = (state) => setting(state, "rest_after", REST_AFTER);
export const wakeLimit = (state) => setting(state, "wake_limit", WAKE_LIMIT);

// When each slot's agent was asked for its handoff, by the hub's clock: shared by both watchers, one hub server each.
const asked = new Map();
export const askedOf = (slot) => asked.has(slot);

// Whether a slot's agent may be rested at all.
export const restable = (state, slot) => parseSlot(slot)?.group !== WATCH_GROUP && startable(slot, state);
// Whether a slot's agent has something to be told of a follower (hub/feature-led.js), so it isn't asked to end first.
export const owed = (state, slot) => untold(state, slot).length > 0;

const feature = (slot, args, input) => {
  const p = spawn(process.execPath, [RUN, "feature", "rest", slot, ...args], { detached: true, stdio: [input ? "pipe" : "ignore", "ignore", "ignore"], env: AS_USER });
  if (input) p.stdin.end(JSON.stringify(input));
  p.unref();
};

// The agent at `a` (State's agents entry) asked for its handoff, `why` being what it has done ("rested 55 minutes").
export function askRest(slot, a, why, { deliver, now }) {
  asked.set(slot, now);
  // herdr-core's --if knows idle but not done (hub/watcher.js).
  deliver(a.address, askText(why), a.status === "idle" ? { only: "idle" } : {});
  feature(slot, ["--change", JSON.stringify({ ask: why })]);
}

// What runs after each read of the slots' agents.
export function rester() {
  const since = new Map();
  return ({ state, deliver, now }) => {
    for (const slot of [...since.keys(), ...asked.keys()]) {
      if (state.agents?.[slot]) continue;
      since.delete(slot);
      asked.delete(slot);
    }
    for (const [slot, a] of Object.entries(state.agents ?? {})) {
      const was = since.get(slot);
      // While Claude refuses it, nothing is asked of it, and one asked before has its time for a handoff afresh after.
      const stopped = refused(a) || limitedOn(state, a.machine, now);
      if (stopped && asked.has(slot)) asked.set(slot, now);
      if (stopped || !resting(a.status) || was?.address !== a.address) {
        since.set(slot, { address: a.address, at: now });
        continue;
      }
      if (!restable(state, slot)) continue;
      const r = state.slots?.[slot]?.plugins?.rest ?? {};
      // An ask State has that this server didn't make (it restarted since): counted from now.
      if (r.asked && !r.rested && !asked.has(slot)) asked.set(slot, now);
      if (asked.has(slot)) {
        // Only once its ask, written in a process of its own, is in State: landing later, it would replace rested.
        if (r.asked && (r.handoff?.at >= r.asked || now - asked.get(slot) >= REST_WAIT)) {
          asked.delete(slot);
          since.delete(slot);
          feature(slot, ["--action", "shut"], { address: a.address });
        }
        continue;
      }
      const after = restAfter(state);
      if (after && now - was.at >= after * 60_000 && !owed(state, slot)) askRest(slot, a, `rested ${after} minutes`, { deliver, now });
    }
  };
}

export default {
  name: "rest",
  actions: {
    // The slot marked rested, then its agent's terminal ended, so the slot is rested by the time its agent is gone.
    shut: {
      writers: "user",
      run: async (slot, { address }, { change }) => {
        await change("rest", { rested: true });
        try {
          hc("kill", address);
        } catch {}
        return { rested: slot };
      },
    },
  },
  watchAgents: rester,
};
