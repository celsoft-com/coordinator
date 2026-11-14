// Mod sync, for developing these mods on another machine: every mod folder in the chosen folder there (and the
// layouts beside it) is mirrored into this app, so a save there reloads the mod here. Polled, since Herdr's
// folder watching is local only. Run from the Coordinator panel's loop; its status is shared for Settings.

import { exec, readTextFile, appHome, shared, setShared, layout } from "herdr";
import * as fs from "fs/promises";
import { findNode } from "./layout.js";

export const STATUS = "coordinator.sync";
// { gen, busy }: each sync that writes the mod's files counted, and marked while it writes (busy: when it began, for a
// sync cut off by a reload, which no reader waits on for long), so a reader of them (bootstrap.js coordFiles) never
// takes part of one sync and part of another.
export const SYNCING = "coordinator.syncing";
export const syncing = (s = shared(SYNCING)) => Boolean(s?.busy) && Date.now() - s.busy < 120000;
const KINDS = ["js", "json", "svg", "md"];
// Layouts beside the mods folder (../layouts/*.json) go to the app's layouts/.
const LAYOUTS = "=layouts";

// Prints the folder's real path, then "crc size ./mod/file" for every mod file and layout.
const LIST = `d="$1"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/\${d#"~/"}";; esac
cd "$d" 2>/dev/null || { echo "no folder $d" >&2; exit 3; }
pwd
find . -mindepth 2 -type f \\( ${KINDS.map((k) => `-name '*.${k}'`).join(" -o ")} \\) -exec cksum {} +
[ -d ../layouts ] && cd ../layouts && find . -maxdepth 1 -type f -name '*.json' -exec cksum {} + | sed 's|\\./|./${LAYOUTS}/|'
exit 0`;

function parse(stdout) {
  const [base, ...rows] = stdout.split("\n").filter(Boolean);
  const files = new Map();
  for (const row of rows) {
    const m = row.match(/^(\d+) (\d+) \.\/(.+)$/);
    if (m) files.set(m[3], `${m[1]}:${m[2]}`);
  }
  return { base, files };
}

const dir = (path) => path.slice(0, path.lastIndexOf("/"));
const modOf = (path) => path.split("/")[0];
// main.js last, so a reload sees every file it imports.
const order = (a, b) => (a.endsWith("/main.js") ? 1 : 0) - (b.endsWith("/main.js") ? 1 : 0) || a.localeCompare(b);
const remote = (base, path) => (path.startsWith(`${LAYOUTS}/`) ? `${base}/../layouts/${path.slice(LAYOUTS.length + 1)}` : `${base}/${path}`);
const local = (path) => (path.startsWith(`${LAYOUTS}/`) ? `${appHome()}/layouts/${path.slice(LAYOUTS.length + 1)}` : `${appHome()}/mods/${path}`);
const sumsFile = () => `${appHome()}/coordinator/sync-sums.json`;

// { from: "machine:folder", at, error, mods: { name: changedAt | null } } as last synced.
export const syncStatus = () => shared(STATUS) ?? null;

export class Syncer {
  constructor() {
    this.from = null;
    this.sums = null;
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
      // What was synced, and from where: kept with the sums, so a new source (even across a reload) starts fresh.
      if (this.sums === null) {
        const kept = JSON.parse((await readTextFile(sumsFile())) ?? "null");
        this.from = kept && !Array.isArray(kept) ? kept.from : null;
        this.sums = new Map(kept && !Array.isArray(kept) ? kept.sums : []);
      }
      if (this.from !== from) this.sums = new Map();
      this.from = from;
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
    const r = await exec("sh", ["-c", LIST, "sh", folder], { on: machine, timeout: 15000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `listing failed (${r.code})`);
    const { base, files } = parse(r.stdout);
    if (!files.size) throw new Error(`No mods in ${folder} there: it should be a folder of mod folders (such as app/mods).`);
    const changed = [...files.keys()].filter((p) => this.sums.get(p) !== files.get(p)).sort(order);
    // Only a file gone from a mod still there: a mod missing from the source whole is never removed here.
    const present = new Set([...files.keys()].map(modOf));
    const gone = [...this.sums.keys()].filter((p) => !files.has(p) && present.has(modOf(p)));
    if (changed.length || gone.length) setShared(SYNCING, { gen: (shared(SYNCING)?.gen ?? 0) + 1, busy: Date.now() });
    try {
      await this.write(base, machine, files, changed, gone, mods);
    } finally {
      setShared(SYNCING, { ...shared(SYNCING), busy: null });
    }
    for (const path of [...this.sums.keys()].filter((p) => !present.has(modOf(p)))) this.sums.delete(path);
    for (const mod of present) mods[mod] ??= null;
    for (const mod of Object.keys(mods)) if (!present.has(mod)) delete mods[mod];
    await fs.mkdir(dir(sumsFile()), { recursive: true });
    await fs.writeFile(sumsFile(), JSON.stringify({ from: this.from, sums: [...this.sums] }));
    await retireModSync();
  }

  async write(base, machine, files, changed, gone, mods) {
    for (const path of changed) {
      const text = await readTextFile(remote(base, path), { on: machine });
      if (text === null) continue;
      const target = local(path);
      if ((await readTextFile(target).catch(() => null)) !== text) {
        await fs.mkdir(dir(target), { recursive: true });
        await fs.writeFile(target, text);
        mods[modOf(path)] = Date.now();
      }
      this.sums.set(path, files.get(path));
    }
    for (const path of gone) {
      await exec("rm", ["-f", local(path)]);
      this.sums.delete(path);
      mods[modOf(path)] = Date.now();
    }
  }
}

// One for the whole mod, so the panel's loop and Settings' Sync now never sync at once.
export const syncer = new Syncer();

// The old Mod sync mod, removed once the layout no longer shows it (Coordinator syncs now).
async function retireModSync() {
  // Herdr's fs has no rm, so the shell removes it.
  if (!findNode(layout(), "mod-sync")) await exec("rm", ["-rf", `${appHome()}/mods/mod-sync`]);
}
