// A hub kept working: checked for what it needs, and, once it has Node, coord current there and its server running,
// then the machines the user switched on brought under it (hub-machines.js), what came of that shared for Settings.

import { shared, setShared } from "herdr";
import { recheck } from "./check.js";
import { keepCurrent } from "./install.js";
import { bringUnder } from "./hub-machines.js";

const MACHINES = "coordinator.machines";

// { at, error, machines: { [name]: { added, changed } | { error } } } as last brought under the hub.
export const machinesStatus = () => shared(MACHINES) ?? null;

// Says what the hub lacks (its check's problems).
export async function upkeep(hub) {
  const problems = await recheck(hub.machine, hub.development);
  if (problems.some((p) => p.id === "node" || p.id === "reach")) return problems;
  try {
    await keepCurrent(hub.machine);
    setShared(MACHINES, { at: Date.now(), error: null, machines: await bringUnder(hub.machine, hub.machines) });
  } catch (e) {
    console.log(String(e?.message ?? e));
    setShared(MACHINES, { at: Date.now(), error: String(e?.message ?? e), machines: machinesStatus()?.machines ?? {} });
  }
  return problems;
}
