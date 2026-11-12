// Coordinator's settings store (no UI; Settings is settings-dialog.js). This computer's own (the sidebar lists, Mod sync's source)
// are a file beside Herdr's settings.json (coordinator/settings.json); each hub's
// (its development folder) are on the hub (hub.js). Shared state carries both,
// and the hubs as last seen, so every mod (mod-sync included) sees a change at once.

import { readTextFile, appHome, machines, run, shared, setShared, layout, watchFolder } from "herdr";
import * as fs from "fs/promises";
import { sh } from "./machine.js";
import { probeMachines } from "./hub.js";

const KEY = "coordinator.settings";
const DEFAULTS = { spaces: false, agents: false, sync: { machine: null, folder: "" }, hubs: [] };
const LOCAL = ["spaces", "agents", "sync"];
// mod-sync's own files, installed from the sync folder so it can update itself from then on.
const SYNC_FILES = ["main.js", "mod.json"];

// { spaces, agents, sync, hubs: [{ machine, development, online }] }
export function settings() {
  const s = shared(KEY) ?? {};
  return { ...DEFAULTS, ...s, sync: { ...DEFAULTS.sync, ...(s.sync ?? {}) }, hubs: Array.isArray(s.hubs) ? s.hubs.filter((h) => h && typeof h === "object") : [] };
}

export const hubs = () => settings().hubs;
const same = (a, b) => (a ?? null) === (b ?? null);
export const hubOf = (machine) => hubs().find((h) => same(h.machine, machine)) ?? null;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Show or hide Herdr's own Spaces and Agents lists to match the settings.
export function applyPanels(s = settings()) {
  for (const id of ["spaces", "agents"]) {
    const node = find(layout(), id);
    if (node && Boolean(node.hidden) === s[id]) run(s[id] ? "layout.show" : "layout.hide", { id });
  }
}

// Copies mod-sync from the sync folder into this app, where it then keeps itself current.
export async function installSync(sync) {
  const r = await sh(sync.machine, 'd="$1"; case "$d" in "~"/*) d="$HOME/${d#"~/"}";; esac; cd "$d/mod-sync" && pwd', [sync.folder]);
  if (r.code !== 0) throw new Error(`no mod-sync folder in ${sync.folder} on ${sync.machine}`);
  const from = r.stdout.trim();
  const to = `${appHome()}/mods/mod-sync`;
  await fs.mkdir(to, { recursive: true });
  for (const f of SYNC_FILES) {
    const text = await readTextFile(`${from}/${f}`, { on: sync.machine });
    if (text !== null && (await readTextFile(`${to}/${f}`).catch(() => null)) !== text) await fs.writeFile(`${to}/${f}`, text);
  }
}

const folder = () => `${appHome()}/coordinator`;
const file = () => `${folder()}/settings.json`;
const HUBS_EVERY_MS = 30_000;
const pick = (s, keys) => Object.fromEntries(Object.entries(s).filter(([k]) => keys.includes(k)));
const parse = (text) => {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};

export async function writeLocal(next) {
  await fs.mkdir(folder(), { recursive: true });
  await fs.writeFile(file(), `${JSON.stringify(pick(next, LOCAL), null, 2)}\n`);
}

export function publish(next) {
  if (JSON.stringify(next) !== JSON.stringify(shared(KEY))) setShared(KEY, next);
}

// The hubs as the machines say now: a reachable machine is or isn't one; one out of reach keeps its last
// known entry, marked offline. Ordered as Herdr lists machines.
async function readHubs() {
  const probed = await probeMachines();
  const known = settings().hubs;
  const order = machines().map((m) => m.name ?? null);
  const out = [];
  for (const m of order) {
    const p = probed.find((x) => same(x.machine, m));
    if (p) {
      if (p.hub) out.push({ machine: m, ...p.hub, online: true });
    } else {
      const k = known.find((h) => same(h.machine, m));
      if (k) out.push({ ...k, online: false });
    }
  }
  return out;
}

export async function load() {
  const local = parse(await readTextFile(file()).catch(() => null)) ?? pick(settings(), LOCAL);
  publish({ ...settings(), ...pick(local, LOCAL), hubs: await readHubs() });
}

// Keeps shared state and Herdr's lists in step with this computer's file (hand edits included) and the hubs.
export function followSettings(cx) {
  const again = async () => {
    await load().catch((e) => console.log(`settings: ${e?.message ?? e}`));
    applyPanels();
  };
  cx.spawn(async () => {
    await again();
    for (;;) {
      if (!(await watchFolder(folder()).then(() => true, () => false))) return;
      await again();
    }
  });
  cx.timer.every(HUBS_EVERY_MS, (cx) => cx.spawn(again));
}

