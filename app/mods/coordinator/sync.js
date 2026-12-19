// Mod sync, for developing these mods on another machine: each tick reads every mod's version there and here
// (`shared/version.json`, the one version the whole mod has, as the hub and machines read it), and mirrors a mod over
// SSH with rsync only when they differ (what the repo no longer has deleted). Nothing else is compared or written.

import { exec, hc, appHome, shared, setShared, readTextFile } from "herdr";
import { keepState } from "./hub-state.js";
import { reportError, beingReplaced } from "./errors.js";
import { isBug } from "./shared/errors.js";
import { keepDrafts } from "./drafts.js";

export const STATUS = "coordinator.sync";

// "name<TAB>version" for each mod folder in a folder (`~/`-relative or absolute): its version.json, one line.
const VERSIONS = `cd "$HOME" && cd "$1" 2>/dev/null || { echo "no folder $1 there" >&2; exit 3; }
for d in */; do [ -d "$d" ] || continue; printf '%s\t%s\n' "\${d%/}" "$(tr -d ' \n' < "$d/shared/version.json" 2>/dev/null)"; done`;
const versions = (out) => Object.fromEntries(out.split("\n").filter(Boolean).map((l) => l.split("\t")));
// Herdr writes jsconfig.json and its typings into each mod as it loads it: those are the app's, never synced or
// deleted. Folder times are left alone (-O): putting a folder's time back would count as a change and make Herdr load
// the mod again.
const RSYNC = ["-a", "-O", "-c", "--delete", "--exclude=/jsconfig.json", "--exclude=/*.d.ts", "--delay-updates", "--itemize-changes", "-e", "ssh -o BatchMode=yes"];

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
  // A file sent, made or deleted (`*deleting`) is a change; a line starting "." is only a time or mode put back.
  return r.stdout.split("\n").some((l) => /^[<>ch*]/.test(l.trim()));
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
      const changed = await this.sync(source, mods);
      this.publish({ from, at: changed ? Date.now() : was?.at ?? null, error: null, mods });
    } catch (e) {
      this.publish({ from, at: was?.at ?? null, error: String(e?.message ?? e), mods });
      // Its status says why it failed, and the next tick tries again; only a bug in our own code goes to the hub's
      // log, never a line to the machine lost, a refusal or a failed rsync.
      if (isBug(e)) reportError("mod sync", e);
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
    const r = await exec("sh", ["-c", VERSIONS, "sh", there], { on: machine, timeout: 15000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `reading versions failed (${r.code})`);
    const theirs = versions(r.stdout);
    const names = Object.keys(theirs);
    if (!names.length) throw new Error(`No mods in ${folder} there: it should be a folder of mod folders (such as app/mods).`);
    const mine = versions((await exec("sh", ["-c", VERSIONS, "sh", `${appHome()}/mods`], { timeout: 15000 })).stdout);
    const stale = names.filter((mod) => theirs[mod] !== mine[mod]);
    if (!stale.length) return false;
    for (const mod of stale) {
      // The coordinator mod's new files reload it, and its copy of State and the text typed in its fields with it:
      // kept for the next load to draw; a draw or click the reload stops is no bug (errors.js).
      const own = mod === "coordinator";
      if (own) {
        keepState();
        keepDrafts();
        beingReplaced(true);
      }
      let changed = false;
      try {
        changed = await pull([`${target}:${there}/${mod}/`, `${appHome()}/mods/${mod}/`]);
      } finally {
        if (own && !changed) beingReplaced(false);
      }
      mods[mod] = changed ? Date.now() : mods[mod] ?? null;
    }
    for (const mod of Object.keys(mods)) if (!names.includes(mod)) delete mods[mod];
    return true;
  }
}

// One for the whole mod, so the panel's loop and Settings' Sync now never sync at once.
export const syncer = new Syncer();

// This app's own coordinator mod's version.json, or null.
export const ownVersion = () => readTextFile(`${appHome()}/mods/coordinator/shared/version.json`).then((t) => JSON.parse(t)).catch(() => null);
