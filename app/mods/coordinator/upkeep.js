// A hub kept working: checked for whether it can run coord at all (bootstrap.js), then coord current there and its
// server running, its own name among the machines told to it, where Mod sync syncs from told to it, the hub's check of itself, then the machines the user
// switched on brought under it (hub-machines.js), what came of that shared for Settings, and the hub's skill installs
// made wherever they're missing.

import { shared, setShared, machines } from "herdr";
import { bootCheck } from "./bootstrap.js";
import { keepCurrent, coord, hubUrl } from "./install.js";
import { recheck } from "./check.js";
import { bringUnder } from "./hub-machines.js";
import { writeHubSettings } from "./hub.js";
import { hubState } from "./hub-state.js";
import { settings, hub as chosenHub } from "./store.js";
import { timed } from "./timing.js";
import { sameMachine } from "./machine.js";
import { reportError } from "./errors.js";
import { isBug } from "./shared/errors.js";

const MACHINES = "coordinator.machines";
const keep = (status) => JSON.stringify(status) !== JSON.stringify(machinesStatus()) && setShared(MACHINES, status);

// { error, machines: { [name]: { added, changed } | { error } } } as last brought under the hub.
export const machinesStatus = () => shared(MACHINES) ?? null;

// Whether the machines the user switched on should be brought under the hub again: null when each is (or none is
// switched on), else how the user's Herdr reaches the hub and each one not brought under yet. A machine switched on
// while Herdr couldn't reach it, or the hub, is skipped; this changes as Herdr reaches it, so it's brought under then.
export function bringDue(state, hub) {
  if (!hub || !state) return null;
  const done = machinesStatus()?.machines ?? {};
  const layout = (name) => machines().find((m) => sameMachine(m.name ?? null, name))?.layout ?? null;
  const waiting = (state.hub?.machines ?? []).filter((n) => !sameMachine(n, hub.machine) && n !== state.hub?.self && !(done[n] && !done[n].error));
  return waiting.length ? JSON.stringify([layout(hub.machine), ...waiting.map((n) => [n, layout(n)])]) : null;
}

// The hub's own computer as its State names it: the name the user's Herdr gives it, or, when it's this computer
// (which Herdr leaves unnamed), the first part of its Tailscale name, as the hub's address has it.
export const selfOf = async (hub) => hub.machine || new URL(await hubUrl()).hostname.split(".")[0];

// Where this computer's Mod sync syncs from, told to the hub (hub.mod_sync), which starts the slots of that folder's
// repo there; only when the hub has it otherwise. This computer is named only while it's the hub, which alone reaches it.
export async function tellModSync() {
  const { machine: from, folder } = settings().sync;
  const hub = chosenHub();
  const machine = from || (hub && !hub.machine ? await selfOf(hub) : null);
  const mine = machine && folder ? { machine, folder } : null;
  if (JSON.stringify(hubState()?.hub?.mod_sync ?? null) !== JSON.stringify(mine)) await writeHubSettings({ mod_sync: mine });
}

// Says what the hub lacks (its check's problems).
export async function upkeep(hub) {
  const boot = await timed("upkeep: the hub's setup check", () => bootCheck(hub.machine, hub.development));
  if (boot.length) return boot;
  let problems = [];
  try {
    await timed("upkeep: coord current on the hub", () => keepCurrent());
    // The hub's own computer, by the name the user's Herdr gives it, so it checks and reaches itself.
    const self = await selfOf(hub);
    if (hubState()?.hub?.self !== self) await timed("upkeep: the hub's own name", () => writeHubSettings({ self }));
    await tellModSync();
    problems = await timed("upkeep: the hub's check of itself", () => recheck(hub.machine, hub.development));
    keep({ error: null, machines: await timed("upkeep: machines brought under the hub", () => bringUnder(hubState()?.hub?.machines ?? hub.machines)) });
    // Every install made wherever it's missing, a machine just switched on included; in the background there.
    await timed("upkeep: skill installs", () => coord(["skills", "sync-soon"]));
  } catch (e) {
    console.log(String(e?.message ?? e));
    keep({ error: String(e?.message ?? e), machines: machinesStatus()?.machines ?? {} });
    // Its status says why it failed, and the next upkeep tries again; only a bug in our own code goes to the hub's
    // log, never a line to the hub lost, a refusal or a failed command, as Mod sync does.
    if (isBug(e)) reportError("upkeep", e);
  }
  return problems;
}
