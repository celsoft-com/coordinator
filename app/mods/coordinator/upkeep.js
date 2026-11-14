// A hub kept working: checked for whether it can run coord at all (bootstrap.js), then coord current there and its
// server running, its own name among the machines told to it, the hub's check of itself, then the machines the user
// switched on brought under it (hub-machines.js), what came of that shared for Settings, and the hub's skill installs
// made wherever they're missing.

import { shared, setShared } from "herdr";
import { bootCheck } from "./bootstrap.js";
import { keepCurrent, coord } from "./install.js";
import { recheck } from "./check.js";
import { bringUnder } from "./hub-machines.js";
import { writeHubSettings } from "./hub.js";
import { hubState } from "./hub-state.js";
import { machineLabel } from "./machine.js";

const MACHINES = "coordinator.machines";

// { at, error, machines: { [name]: { added, changed } | { error } } } as last brought under the hub.
export const machinesStatus = () => shared(MACHINES) ?? null;

// Says what the hub lacks (its check's problems).
export async function upkeep(hub) {
  const boot = await bootCheck(hub.machine, hub.development);
  if (boot.length) return boot;
  let problems = [];
  try {
    await keepCurrent(hub.machine);
    // The hub's own computer, by the name the user's Herdr gives it, so it checks and reaches itself.
    const self = machineLabel(hub.machine);
    if (hubState()?.hub?.self !== self) await writeHubSettings(hub.machine, { self });
    problems = await recheck(hub.machine, hub.development);
    setShared(MACHINES, { at: Date.now(), error: null, machines: await bringUnder(hub.machine, hub.machines) });
    // Every install made wherever it's missing, a machine just switched on included; in the background there.
    await coord(hub.machine, ["skills", "sync-soon"]);
  } catch (e) {
    console.log(String(e?.message ?? e));
    setShared(MACHINES, { at: Date.now(), error: String(e?.message ?? e), machines: machinesStatus()?.machines ?? {} });
  }
  return problems;
}
