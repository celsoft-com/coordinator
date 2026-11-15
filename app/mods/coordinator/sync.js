// Mod sync, for developing these mods on another machine: each mod folder in the chosen folder there is pulled into
// this app with rsync over SSH, as this computer's herdr-core reaches that machine, only when
// the folder changed: each tick lists the folder's files with their checksums there (one command), and rsync runs
// when that listing differs from the last one synced, or the first time after the app loads (which also puts right
// anything changed in this app's copy). A file is deleted here only when Mod sync put it here and the folder no longer
// has it, so what Herdr or anything else writes into a mod is never touched. Polled, since Herdr's folder watching is
// local only. Run from the Coordinator panel's loop; its status is shared for Settings.

import { exec, hc, appHome, readTextFile, shared, setShared, layout } from "herdr";
import * as fs from "fs/promises";
import { findNode } from "./layout.js";

export const STATUS = "coordinator.sync";
// { gen, busy }: each sync that changes the coordinator mod counted, and every sync marked while it runs (busy: when
// it began, for a sync cut off by a reload, which no reader waits on for long), so a reader of the mod's files
// (bootstrap.js coordFiles) never takes part of one sync and part of another.
export const SYNCING = "coordinator.syncing";
export const syncing = (s = shared(SYNCING)) => Boolean(s?.busy) && Date.now() - s.busy < 120000;
// Layouts are never synced: a layout in this app is the person's own, and Herdr writes it (their clicks, the mod's
// layout.set), so a copy pulled over it would undo Herdr's and have Herdr start every mod again.

// "sum size ./mod/file" for every file of each mod in the chosen folder there (`~/`-relative or absolute).
const LIST = `cd "$HOME" && cd "$1" 2>/dev/null || { echo "no folder $1 there" >&2; exit 3; }
find . -mindepth 2 -type f ! -name '.*' -exec cksum {} +
exit 0`;
// Folder times are left alone (-O): Herdr writes into a mod as it loads it, and putting the folder's time back would
// count as a change and make Herdr load the mod again.
const RSYNC = ["-a", "-O", "-c", "--delay-updates", "--itemize-changes", "-e", "ssh -o BatchMode=yes"];
// The files Mod sync put here, from where: what it may delete when the folder no longer has them.
const KEPT = () => `${appHome()}/coordinator/sync-files.json`;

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
  // A file sent or made is a change; a line starting "." is only a time or mode put back.
  return r.stdout.split("\n").some((l) => /^[<>ch*]/.test(l.trim()));
}

export class Syncer {
  constructor() {
    this.busy = false;
    // The folder's listing as last synced: none yet after a load, so the first tick syncs.
    this.listing = null;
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
      this.publish({ from, at: changed || !was?.at ? Date.now() : was.at, error: null, mods });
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
    const r = await exec("sh", ["-c", LIST, "sh", there], { on: machine, timeout: 15000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `listing failed (${r.code})`);
    const listing = r.stdout.split("\n").filter(Boolean).sort().join("\n");
    const files = listing.split("\n").map((l) => l.replace(/^\S+ \S+ \.\//, "")).filter(Boolean);
    const names = [...new Set(files.map((f) => f.split("/")[0]))];
    if (!names.length) throw new Error(`No mods in ${folder} there: it should be a folder of mod folders (such as app/mods).`);
    const from = `${machine}:${folder}`;
    if (this.listing === `${from}\n${listing}`) return false;
    console.log(`coordinator: Mod sync syncing (${this.listing ? "the folder there changed" : "first since this copy started"})`);
    const kept = JSON.parse((await readTextFile(KEPT())) ?? "null");
    const before = kept?.from === from ? kept.files : [];
    const gen = shared(SYNCING)?.gen ?? 0;
    let coordinator = false;
    setShared(SYNCING, { gen, busy: Date.now() });
    try {
      for (const mod of names) {
        if (await pull([`${target}:${there}/${mod}/`, `${appHome()}/mods/${mod}/`])) {
          console.log(`coordinator: Mod sync changed ${mod}`);
          mods[mod] = Date.now();
          if (mod === "coordinator") coordinator = true;
        } else mods[mod] ??= null;
      }
      // Files Mod sync put here that the folder no longer has, in a mod it still has (a mod missing whole is left).
      for (const f of before.filter((f) => !files.includes(f) && names.includes(f.split("/")[0]))) {
        await exec("rm", ["-f", `${appHome()}/mods/${f}`]);
        mods[f.split("/")[0]] = Date.now();
        if (f.startsWith("coordinator/")) coordinator = true;
      }
    } finally {
      setShared(SYNCING, { gen: gen + (coordinator ? 1 : 0), busy: null });
    }
    // Synced: not again until the listing there changes, even when recording what it put here fails.
    this.listing = `${from}\n${listing}`;
    await fs.mkdir(`${appHome()}/coordinator`, { recursive: true }).then(() => fs.writeFile(KEPT(), JSON.stringify({ from, files }))).catch((e) => console.log(`Mod sync couldn't record its files: ${e?.message ?? e}`));
    for (const mod of Object.keys(mods)) if (!names.includes(mod)) delete mods[mod];
    await retireModSync();
    return true;
  }
}

// One for the whole mod, so the panel's loop and Settings' Sync now never sync at once.
export const syncer = new Syncer();

// The old Mod sync mod, removed once the layout no longer shows it (Coordinator syncs now).
async function retireModSync() {
  // Herdr's fs has no rm, so the shell removes it.
  if (!findNode(layout(), "mod-sync")) await exec("rm", ["-rf", `${appHome()}/mods/mod-sync`]);
}
