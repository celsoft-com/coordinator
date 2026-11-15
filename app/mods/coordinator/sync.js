// Mod sync, for developing these mods on another machine: each tick reads every mod's version there and here
// (`shared/version.json`, the one version the whole mod has, as the hub and machines read it), and mirrors a mod over
// SSH with rsync only when they differ (what the repo no longer has deleted). Nothing else is compared or written.

import { exec, hc, appHome, shared, setShared } from "herdr";

export const STATUS = "coordinator.sync";
// { gen, busy }: each sync that changes the coordinator mod counted, and every sync marked while it runs (busy: when
// it began, for a sync cut off by a reload, which no reader waits on for long), so a reader of the mod's files
// (bootstrap.js coordFiles) never takes part of one sync and part of another.
export const SYNCING = "coordinator.syncing";
export const syncing = (s = shared(SYNCING)) => Boolean(s?.busy) && Date.now() - s.busy < 120000;

// "name<TAB>version" for each mod folder in a folder (`~/`-relative or absolute): its version.json, one line; and
// "/origin<TAB>url", the folder's git origin, when it's in a repo (no folder's name starts with "/"). Read by what each
// line says, never by where it is, since output may come trimmed.
const VERSIONS = `cd "$HOME" && cd "$1" 2>/dev/null || { echo "no folder $1 there" >&2; exit 3; }
o=$(git remote get-url origin 2>/dev/null) && printf '/origin\t%s\n' "$o"
for d in */; do [ -d "$d" ] || continue; printf '%s\t%s\n' "\${d%/}" "$(tr -d ' \n' < "$d/shared/version.json" 2>/dev/null)"; done`;
const lines = (out) => out.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.split("\t"));
const versions = (out) => Object.fromEntries(lines(out).filter(([name]) => !name.startsWith("/")));
// The repo (org/name) the folder's git origin names, or null.
const repoOf = (out) => (lines(out).find(([name]) => name === "/origin")?.[1] ?? "").replace(/\.git$/, "").split(/[:/]/).slice(-2).filter(Boolean).join("/") || null;
// Herdr writes jsconfig.json and its typings into each mod as it loads it: those are the app's, never synced or
// deleted. Folder times are left alone (-O): putting a folder's time back would count as a change and make Herdr load
// the mod again.
const RSYNC = ["-a", "-O", "-c", "--delete", "--exclude=/jsconfig.json", "--exclude=/*.d.ts", "--delay-updates", "--itemize-changes", "-e", "ssh -o BatchMode=yes"];

// { from: "machine:folder", at, error, mods: { name: changedAt | null }, repo: the repo (org/name) the folder is in, or
// null } as last synced.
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
    const found = { repo: was?.from === from ? was.repo ?? null : null };
    try {
      const changed = await this.sync(source, mods, found);
      this.publish({ from, at: changed ? Date.now() : was?.at ?? null, error: null, mods, repo: found.repo });
    } catch (e) {
      this.publish({ from, at: was?.at ?? null, error: String(e?.message ?? e), mods, repo: found.repo });
    } finally {
      this.busy = false;
    }
    return syncStatus();
  }

  publish(status) {
    if (JSON.stringify(status) !== JSON.stringify(syncStatus())) setShared(STATUS, status);
  }

  async sync({ machine, folder }, mods, found) {
    const target = await targetOf(machine);
    const there = folder.replace(/^~\/?/, "") || ".";
    const r = await exec("sh", ["-c", VERSIONS, "sh", there], { on: machine, timeout: 15000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `reading versions failed (${r.code})`);
    found.repo = repoOf(r.stdout);
    const theirs = versions(r.stdout);
    const names = Object.keys(theirs);
    if (!names.length) throw new Error(`No mods in ${folder} there: it should be a folder of mod folders (such as app/mods).`);
    const mine = versions((await exec("sh", ["-c", VERSIONS, "sh", `${appHome()}/mods`], { timeout: 15000 })).stdout);
    const stale = names.filter((mod) => theirs[mod] !== mine[mod]);
    if (!stale.length) return false;
    const gen = shared(SYNCING)?.gen ?? 0;
    let coordinator = false;
    setShared(SYNCING, { gen, busy: Date.now() });
    try {
      for (const mod of stale) {
        if (await pull([`${target}:${there}/${mod}/`, `${appHome()}/mods/${mod}/`])) {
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
