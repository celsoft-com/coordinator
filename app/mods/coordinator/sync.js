// Mod sync, for developing these mods on another machine: each mod folder in the chosen folder there (and the layouts
// beside it) is pulled into this app with rsync over SSH, as this computer's herdr-core reaches that machine. rsync
// compares both sides every time and changes only what differs, so this app's copy is made the folder's again
// whatever happened to it, and puts a mod's changed files in place together at the end. Polled, since Herdr's folder
// watching is local only. Run from the Coordinator panel's loop; its status is shared for Settings.

import { exec, hc, appHome, shared, setShared, layout } from "herdr";
import { findNode } from "./layout.js";

export const STATUS = "coordinator.sync";
// { gen, busy }: each sync that changes the coordinator mod counted, and every sync marked while it runs (busy: when
// it began, for a sync cut off by a reload, which no reader waits on for long), so a reader of the mod's files
// (bootstrap.js coordFiles) never takes part of one sync and part of another.
export const SYNCING = "coordinator.syncing";
export const syncing = (s = shared(SYNCING)) => Boolean(s?.busy) && Date.now() - s.busy < 120000;
// The layouts beside the mods folder (../layouts/*.json), as Settings names them.
const LAYOUTS = "=layouts";

// The mod folders in the chosen folder there (`~/`-relative or absolute), one per line.
const MODS = `cd "$HOME" && cd "$1" 2>/dev/null || { echo "no folder $1 there" >&2; exit 3; }
for d in */; do [ -d "$d" ] && echo "\${d%/}"; done; exit 0`;
// Herdr writes its typings and jsconfig.json into each mod as it loads it: those are the app's, never synced or deleted.
const RSYNC = ["-a", "-c", "--delay-updates", "--itemize-changes", "--exclude=jsconfig.json", "--exclude=*.d.ts", "-e", "ssh -o BatchMode=yes"];

// { from: "machine:folder", at, error, mods: { name: changedAt | null } } as last synced.
export const syncStatus = () => shared(STATUS) ?? null;

// The SSH target this computer's herdr-core reaches a machine by.
async function targetOf(machine) {
  const r = await hc(["machine", "ls", "--json"]);
  const m = (JSON.parse(r.stdout || "{}").machines ?? []).find((x) => x.name === machine);
  if (!m) throw new Error(`${machine} isn't one of this computer's machines.`);
  if (m.via) throw new Error(`${machine} is reached through a command, not SSH, so Mod sync can't copy from it.`);
  return m.target;
}

// rsync run on this computer: whether it changed anything here.
async function pull(args) {
  const r = await exec("rsync", [...RSYNC, ...args], { timeout: 120000 });
  if (r.code !== 0) throw new Error(`rsync: ${r.stderr.trim() || `exit ${r.code}`}`);
  return r.stdout.split("\n").some((l) => l.trim());
}

export class Syncer {
  constructor() {
    this.busy = false;
  }

  // One sync from `source` ({ machine, folder }), unless one is running; says what it found.
  async tick(source) {
    if (!source?.machine || !source?.folder || this.busy) return syncStatus();
    this.busy = true;
    const from = `${source.machine}:${source.folder}`;
    const was = syncStatus();
    const mods = was?.from === from ? { ...was.mods } : {};
    try {
      await this.sync(source, mods);
      this.publish({ from, at: Date.now(), error: null, mods });
    } catch (e) {
      this.publish({ from, at: was?.at ?? null, error: String(e?.message ?? e), mods });
    } finally {
      this.busy = false;
    }
    return syncStatus();
  }

  publish(status) {
    if (JSON.stringify(status) !== JSON.stringify(syncStatus())) setShared(STATUS, status);
  }

  async sync({ machine, folder }, mods) {
    const target = await targetOf(machine);
    const there = folder.replace(/^~\/?/, "") || ".";
    const r = await exec("sh", ["-c", MODS, "sh", there], { on: machine, timeout: 15000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `listing failed (${r.code})`);
    const names = r.stdout.split("\n").filter(Boolean);
    if (!names.length) throw new Error(`No mods in ${folder} there: it should be a folder of mod folders (such as app/mods).`);
    // What differs, found first without changing anything (rsync -n), so a sync with nothing to do marks nothing.
    const differ = [];
    for (const mod of names) {
      const args = ["--delete", `${target}:${there}/${mod}/`, `${appHome()}/mods/${mod}/`];
      if (await pull(["-n", ...args])) differ.push([mod, args]);
      else mods[mod] ??= null;
    }
    const gen = shared(SYNCING)?.gen ?? 0;
    if (differ.length) setShared(SYNCING, { gen, busy: Date.now() });
    try {
      // Each mod made exactly the folder's (a mod missing from the folder whole is never removed here).
      for (const [mod, args] of differ) {
        await pull(args);
        mods[mod] = Date.now();
      }
    } finally {
      if (differ.length) setShared(SYNCING, { gen: gen + (differ.some(([m]) => m === "coordinator") ? 1 : 0), busy: null });
    }
    // The layouts beside it, added or changed; Herdr's own there are left alone.
    if (await pull(["--include=*.json", "--exclude=*", `${target}:${there}/../layouts/`, `${appHome()}/layouts/`]).catch(() => false)) mods[LAYOUTS] = Date.now();
    for (const mod of Object.keys(mods)) if (mod !== LAYOUTS && !names.includes(mod)) delete mods[mod];
    await retireModSync();
  }
}

// One for the whole mod, so the panel's loop and Settings' Sync now never sync at once.
export const syncer = new Syncer();

// The old Mod sync mod, removed once the layout no longer shows it (Coordinator syncs now).
async function retireModSync() {
  // Herdr's fs has no rm, so the shell removes it.
  if (!findNode(layout(), "mod-sync")) await exec("rm", ["-rf", `${appHome()}/mods/mod-sync`]);
}
