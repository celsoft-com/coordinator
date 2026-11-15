// The hub, as the mod keeps it: the one machine holding everything, which the user chooses in Settings (finding,
// making and switching one off are bootstrap.js's): its settings changed through its API, and what its server last
// announced on its terminal.

import { terminals } from "herdr";
import { LABEL } from "./shared/shared.js";
import { coordJson } from "./install.js";

// Changes some of a hub's settings, keeping the rest as they are on the hub: an Event on its log, through coord.
export async function writeHubSettings(machine, change) {
  await coordJson(machine, ["hub", "settings", "--set", JSON.stringify(change)]);
}

// What the hub's server last announced (labels on its coordinator terminal: LABEL.changed, inbox, pending),
// by machine key ("" here): { [key]: labels }.
export function serverLabels() {
  const out = {};
  for (const t of terminals()) {
    if (t.name !== "coordinator") continue;
    const at = String(t.address ?? "");
    out[at.includes("/") ? at.slice(0, at.indexOf("/")) : ""] = t.labels ?? {};
  }
  return out;
}

// When the hub's issues last changed, by machine key.
export const changeStamps = () => Object.fromEntries(Object.entries(serverLabels()).map(([k, l]) => [k, l[LABEL.changed] ?? ""]));
