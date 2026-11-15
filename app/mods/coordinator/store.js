// Coordinator's settings store (no UI; Settings is settings-dialog.js). This computer's own (the sidebar lists, Mod sync's source,
// the hub it chose and its API token) are a file beside Herdr's settings.json (coordinator/settings.json); the hub's (its
// development folder, machines) are on the hub (hub.js). Shared state carries both, and the hub as last seen, so every
// view sees a change at once.

import { readTextFile, appHome, machines, run, shared, setShared, layout, watchFolder } from "herdr";
import * as fs from "fs/promises";
import { sameMachine } from "./machine.js";
import { probeMachines } from "./bootstrap.js";
import { findNode } from "./layout.js";
import { parseJson } from "./shared/shared.js";

const KEY = "coordinator.settings";
const DEFAULTS = { spaces: false, agents: false, sync: { machine: null, folder: "" }, hubs: [], running: [] };
// What this computer keeps: its lists, Mod sync, the hub it chose (its machine key), the hub API it reaches (url
// and token, by machine), GitHub.
const LOCAL = ["spaces", "agents", "sync", "hub", "api", "github"];

// { spaces, agents, sync, hub, hubs: [the chosen hub: { machine, development, online, ... }], running: [machines
// still running a hub that isn't the chosen one] }
export function settings() {
  const s = shared(KEY) ?? {};
  return { ...DEFAULTS, ...s, sync: { ...DEFAULTS.sync, ...(s.sync ?? {}) }, hubs: Array.isArray(s.hubs) ? s.hubs.filter((h) => h && typeof h === "object") : [], running: Array.isArray(s.running) ? s.running : [] };
}

export const hubs = () => settings().hubs;
// The user's one hub, or null before they've chosen one.
export const hub = () => settings().hubs[0] ?? null;
export const hubOf = (machine) => hubs().find((h) => sameMachine(h.machine, machine)) ?? null;


// Show or hide Herdr's own Spaces and Agents lists to match the settings.
export function applyPanels(s = settings()) {
  for (const id of ["spaces", "agents"]) {
    const node = findNode(layout(), id);
    if (node && Boolean(node.hidden) === s[id]) run(s[id] ? "layout.show" : "layout.hide", { id });
  }
}

const folder = () => `${appHome()}/coordinator`;
const file = () => `${folder()}/settings.json`;
const pick = (s, keys) => Object.fromEntries(Object.entries(s).filter(([k]) => keys.includes(k)));

export async function writeLocal(next) {
  await fs.mkdir(folder(), { recursive: true });
  await fs.writeFile(file(), `${JSON.stringify(pick(next, LOCAL), null, 2)}\n`);
}

export function publish(next) {
  if (JSON.stringify(next) !== JSON.stringify(shared(KEY))) setShared(KEY, next);
}

// The hubs as the machines say now: a reachable machine is or isn't one; one out of reach keeps its last
// known entry, marked offline. Ordered as Herdr lists machines.
async function probeHubs() {
  const probed = await probeMachines();
  const known = settings().hubs;
  const order = machines().map((m) => m.name ?? null);
  const out = [];
  for (const m of order) {
    const p = probed.find((x) => sameMachine(x.machine, m));
    if (p) {
      if (p.hub) out.push({ machine: m, ...p.hub, online: true });
    } else {
      const k = known.find((h) => sameMachine(h.machine, m));
      if (k) out.push({ ...k, online: false });
    }
  }
  return out;
}

// The chosen hub (none chosen yet: the one machine running a hub, if only one is), and the others left running.
async function readHubs(chosen) {
  const found = await probeHubs();
  const key = (h) => h.machine ?? "";
  const hub = chosen !== undefined && chosen !== null ? chosen : found.length === 1 ? key(found[0]) : null;
  return { hubs: found.filter((h) => key(h) === hub), running: found.filter((h) => key(h) !== hub).map((h) => h.machine) };
}

export async function load() {
  const local = parseJson(await readTextFile(file()).catch(() => null)) ?? pick(settings(), LOCAL);
  publish({ ...settings(), ...pick(local, LOCAL), ...(await readHubs(local.hub)) });
}

// Keeps shared state and Herdr's lists in step with this computer's file (hand edits included), the hubs probed
// with it (when the app loads and whenever the file changes; Settings, Hub probes again as it opens); `changed` after
// each.
export function followSettings(cx, changed = () => {}) {
  const again = async (why) => {
    console.log(`coordinator: settings read (${why})`);
    await load().catch((e) => console.log(`settings: ${e?.message ?? e}`));
    applyPanels();
    changed(cx);
  };
  // Only settings.json counts: Mod sync and the State cache write beside it, and reloading for those (probing every
  // machine, keeping the hub working) made a loop.
  cx.spawn(async () => {
    await again("start");
    for (;;) {
      const changed = await watchFolder(folder()).catch(() => null);
      if (!changed) return;
      if (changed.some((p) => String(p).endsWith("/settings.json"))) await again("settings.json changed");
    }
  });
}

