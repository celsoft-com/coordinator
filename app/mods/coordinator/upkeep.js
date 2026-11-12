// A hub kept working: checked for what it needs, and, once it has Node, coord current there and its server running.

import { recheck } from "./check.js";
import { keepCurrent } from "./install.js";

// Says what the hub lacks (its check's problems).
export async function upkeep(hub) {
  const problems = await recheck(hub.machine, hub.development);
  if (!problems.some((p) => p.id === "node" || p.id === "reach")) await keepCurrent(hub.machine).catch((e) => console.log(String(e?.message ?? e)));
  return problems;
}
