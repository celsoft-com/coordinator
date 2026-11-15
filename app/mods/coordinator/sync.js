// Mod sync, for developing these mods on another machine: each mod folder in the chosen folder there is pulled into
// this app with rsync over SSH, as this computer's herdr-core reaches that machine, only when the folder there
// changed: each tick lists its files with their checksums (one command there), and when that listing is new, this
// app's copy is listed the same way; rsync runs only for a mod with a file that differs. Never otherwise, since rsync
// touches every file it compares and Herdr then loads every copy of the mod again, which starts Mod sync again.
// It writes nothing but the changed mods' files: no record of its own, no deletes, no layouts (a layout in this app is
// the person's, and Herdr writes it). Polled, since Herdr's folder watching is local only. Run from the Coordinator
// panel's buttons; its status is shared for Settings.

import { exec, hc, appHome, shared, setShared } from "herdr";

export const STATUS = "coordinator.sync";
// { gen, busy }: each sync that changes the coordinator mod counted, and every sync marked while it runs (busy: when
// it began, for a sync cut off by a reload, which no reader waits on for long), so a reader of the mod's files
// (bootstrap.js coordFiles) never takes part of one sync and part of another.
export const SYNCING = "coordinator.syncing";
export const syncing = (s = shared(SYNCING)) => Boolean(s?.busy) && Date.now() - s.busy < 120000;

// "sum size ./mod/file" for every file of each mod in the chosen folder there (`~/`-relative or absolute).
const LIST = `cd "$HOME" && cd "$1" 2>/dev/null || { echo "no folder $1 there" >&2; exit 3; }
find . -mindepth 2 -type f ! -name '.*' -exec cksum {} +
exit 0`;
// Folder times are left alone (-O): Herdr writes into a mod as it loads it, and putting the folder's time back would
// count as a change and make Herdr load the mod again.
const RSYNC = ["-a", "-O", "-c", "--delay-updates", "--itemize-changes", "-e", "ssh -o BatchMode=yes"];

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
    // The folder's listing as last seen: none yet after a load, so the first tick only takes it.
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
      this.publish({ from, at: changed ? Date.now() : was?.at ?? null, error: null, mods });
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
    // Unchanged there since a tick that found this app's copy the same: nothing to look at here.
    if (this.listing === `${from}\n${listing}`) return false;
    // This app's copy listed the same way: only the mods with a file there that isn't here, byte for byte, are pulled.
    const here = await exec("sh", ["-c", LIST, "sh", `${appHome()}/mods`], { timeout: 15000 });
    const mine = new Set(here.stdout.split("\n").filter(Boolean));
    const stale = names.filter((mod) => listing.split("\n").some((l) => l.includes(` ./${mod}/`) && !mine.has(l)));
    this.listing = `${from}\n${listing}`;
    if (!stale.length) return false;
    console.log(`coordinator: Mod sync syncing ${stale.join(", ")} (different from the folder there)`);
    const gen = shared(SYNCING)?.gen ?? 0;
    let coordinator = false;
    setShared(SYNCING, { gen, busy: Date.now() });
    try {
      for (const mod of stale) {
        if (await pull([`${target}:${there}/${mod}/`, `${appHome()}/mods/${mod}/`])) {
          console.log(`coordinator: Mod sync changed ${mod}`);
          mods[mod] = Date.now();
          if (mod === "coordinator") coordinator = true;
        } else mods[mod] ??= null;
      }
    } finally {
      setShared(SYNCING, { gen: gen + (coordinator ? 1 : 0), busy: null });
    }
    for (const mod of Object.keys(mods)) if (!names.includes(mod)) delete mods[mod];
    return true;
  }
}

// One for the whole mod, so the panel's loop and Settings' Sync now never sync at once.
export const syncer = new Syncer();
