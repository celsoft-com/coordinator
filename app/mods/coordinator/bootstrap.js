// What the mod does on a machine itself, through the user's Herdr, and only what no hub can do for it yet: finding
// which machine holds a hub, making one or switching one off, putting coord on the hub and starting its server when
// none answers, taking the user's token, checking the hub can run coord at all (reached, with Node), and giving a
// machine the user switched on the hub's SSH key with its host keys (until it has that key, only the user's Herdr
// reaches it). Every other piece of machine work is the hub's, asked through its API. With console.js and zed.js (the
// user's own computer) and sync.js (the mod's own code), the only mod module that runs anything on a machine; a test
// holds it.

import { readTextFile, appHome, machines, hc, shared, setShared } from "herdr";
import { sh, machineLabel, machineKey } from "./machine.js";
import { settings, writeLocal, publish } from "./store.js";
import { COORD_HOME, RUN_INSTALL, WITH_NODE, parseJson } from "./shared/shared.js";
import * as fs from "fs/promises";
import { CHECK, TRUSTED, valuesOf, problemsOf } from "./shared/checks.js";
import { timed } from "./timing.js";

const HUB = ".local/state/coordinator/hub";
const DEFAULTS = { development: "~/Development" };

// coord's folders, as this mod's copy has them: [[path, text]], each path `<folder>/<file>`. One read while Mod sync
// writes them is part old and part new: the hub's installer refuses it, since its folders don't hash to its
// version.json, and the next call to the hub copies them whole.
const FOLDERS = ["shared", "worker", "hub"];
export async function coordFiles() {
  const base = `${appHome()}/mods/coordinator`;
  const all = [];
  for (const f of FOLDERS)
    for (const n of (await fs.readdir(`${base}/${f}`)).filter((n) => /^[a-z0-9-]+\.(js|json)$/.test(n)).sort()) all.push([`${f}/${n}`, await readTextFile(`${base}/${f}/${n}`)]);
  return all;
}

// The hub's version.json and, after a `--` line, the Version's name when its installer finds it intact.
const THEIRS = `${WITH_NODE}
c="$HOME/$1/current"; [ -f "$c/shared/version.json" ] || exit 0
cat "$c/shared/version.json"; printf '\\n--\\n'; node "$c/worker/install-code.js" --check "$c" 2>/dev/null; exit 0`;
// Makes a folder to stage a copy in, in the coord home ~/$1: its path.
const STAGE = `mkdir -p "$HOME/$1" && mktemp -d "$HOME/$1/.staging-XXXXXX"`;
// Writes $2 to the file $1 (its folder made), or adds it ($3 = more): Herdr's exec takes no stdin, so a file's text
// goes as arguments, in pieces small enough for any system's limit on one.
const WRITE = `mkdir -p "$(dirname "$1")" && if [ "$3" = more ]; then printf %s "$2" >> "$1"; else printf %s "$2" > "$1"; fi`;
const PIECE = 64 * 1024;

// This mod's coord on the hub: its version read there first; none, an older one, or one not intact, and this mod's
// copy is staged there a file at a time through Herdr and installed by the copy's own installer (install-code.js),
// whole or not at all. A hub on a newer version than this mod's is left alone, the panel's header saying this app's
// mod needs updating. { version, changed }.
export async function installCoord(machine, { copying } = {}) {
  const all = await coordFiles();
  const missing = all.find(([, text]) => text === null);
  if (missing) throw new Error(`the mod has no ${missing[0]}`);
  const fail = (r) => new Error(`couldn't install coord on ${machineLabel(machine)}: ${(r.stderr || r.stdout).trim()}`);
  const mine = JSON.parse(all.find(([p]) => p === "shared/version.json")[1]);
  const read = await sh(machine, THEIRS, [COORD_HOME]);
  const [json, intact] = read.code === 0 ? read.stdout.split("\n--\n") : [""];
  const theirs = parseJson(json?.trim() ?? "");
  if (theirs?.version > mine.version) {
    oldMod(machine, mine.version, theirs.version);
    throw new Error(`This app's Coordinator mod (version ${mine.version}) is older than the hub's (version ${theirs.version}); nothing was changed on the hub.`);
  }
  oldMod(machine, null);
  const same = theirs?.version === mine.version && JSON.stringify(theirs.hashes) === JSON.stringify(mine.hashes) && Boolean(intact?.trim());
  if (same) return { version: intact.trim(), changed: false };
  copying?.();
  const made = await sh(machine, STAGE, [COORD_HOME]);
  if (made.code !== 0) throw fail(made);
  const staged = made.stdout.trim();
  for (const [name, text] of all)
    for (let at = 0; at === 0 || at < text.length; at += PIECE) {
      const r = await sh(machine, WRITE, [`${staged}/${name}`, text.slice(at, at + PIECE), at ? "more" : ""]);
      if (r.code !== 0) throw fail(r);
    }
  const r = await sh(machine, RUN_INSTALL, [COORD_HOME, staged], { timeout: 120000 });
  if (r.code !== 0) throw fail(r);
  return JSON.parse(r.stdout.trim().split("\n").pop());
}

// The panel's header says this app's mod is older than the hub's (null: it isn't).
function oldMod(machine, mine, theirs) {
  const kept = { ...(shared(BOOT) ?? {}) };
  const was = kept[machineKey(machine)];
  const others = (was?.problems ?? []).filter((p) => p.id !== "mod-old");
  const problems = mine === null ? others : [...others, { id: "mod-old", level: "error", say: `This app's Coordinator mod is version ${mine}, older than the hub's version ${theirs}, so it leaves the hub alone.`, fix: "Update the Coordinator mod in this app." }];
  if (problems.length) kept[machineKey(machine)] = { problems, github: null, at: Date.now() };
  else delete kept[machineKey(machine)];
  if (JSON.stringify(kept) !== JSON.stringify(shared(BOOT) ?? {})) setShared(BOOT, kept);
}

const MISSING = 200;
const runCoord = (machine, args, timeout) =>
  sh(machine, `c="$HOME/${COORD_HOME}/bin/coord"; [ -x "$c" ] || exit ${MISSING}; exec "$c" "$@"`, args, { timeout });

// coord's system work run on a machine through Herdr (setting up a hub before it's the chosen one), coord put there
// first when it isn't yet: { code, stdout, stderr }.
export async function coordThere(machine, args, timeout = 60000) {
  const r = await runCoord(machine, args, timeout);
  if (r.code !== MISSING) return r;
  await installCoord(machine);
  return runCoord(machine, args, timeout);
}

// The hub's server started, on this mod's code, when none answers: coord's status there returns once one serves.
export async function startServer(machine) {
  await installCoord(machine);
  return coordThere(machine, ["status"], 60000);
}

// A token from the hub for this mod (coord's own output, through Herdr), kept on this computer: { url, token }. The
// hub's first certificate can take half a minute.
export async function connectApi(machine) {
  const r = await coordThere(machine, ["hub", "token"], 180000);
  if (r.code !== 0) throw new Error(`couldn't connect to ${machineLabel(machine)}'s API: ${r.stderr.trim() || r.stdout.trim()}`);
  const got = JSON.parse(r.stdout.trim().split("\n").pop());
  const next = { ...settings(), api: { ...(settings().api ?? {}), [machineKey(machine)]: got } };
  await writeLocal(next);
  publish(next);
  return got;
}

// The hub's address asked of it through Herdr, when this computer can't reach the one it kept: kept when it moved
// (true), else false; an error saying why the hub has none (no Tailscale there).
export async function readdress(machine) {
  const r = await coordThere(machine, ["hub", "url"], 30000);
  if (r.code !== 0) throw new Error(`${machineLabel(machine)} has no address for its API: ${r.stderr.trim() || r.stdout.trim()}`);
  const { url } = JSON.parse(r.stdout.trim().split("\n").pop());
  const kept = settings().api?.[machineKey(machine)];
  if (!kept || kept.url === url) return false;
  const next = { ...settings(), api: { ...settings().api, [machineKey(machine)]: { ...kept, url } } };
  await writeLocal(next);
  publish(next);
  return true;
}

// Each ready machine as { machine, hub: null | { ...its settings } }; unreachable ones are left out.
export async function probeMachines() {
  const ready = machines().filter((m) => m.layout === "ready").map((m) => m.name);
  const probed = await Promise.all(
    ready.map(async (machine) => {
      // A hub's settings are its State's: coord reads them there (a hub always has coord).
      const r = await timed(`hub probe of ${machine}`, () => sh(machine, `[ -d "$HOME/${HUB}" ] || exit 9; c="$HOME/${COORD_HOME}/bin/coord"; [ -x "$c" ] && exec "$c" hub settings; exit 0`, [], { timeout: 20000 })).catch(() => null);
      if (!r || (r.code !== 0 && r.code !== 9)) return null;
      const kept = parseJson(r.stdout.trim()) ?? {};
      return { machine, hub: r.code === 9 ? null : { development: kept.development ?? DEFAULTS.development, throttle: kept.throttle !== false, machines: Array.isArray(kept.machines) ? kept.machines : [] } };
    }),
  );
  return probed.filter(Boolean);
}

// On: the hub folder made, or the latest one switched off brought back (true). Off: the folder kept, renamed.
export async function switchHub(machine, on) {
  const script = on
    ? `d="$HOME/${HUB}"; [ -d "$d" ] && { echo kept; exit 0; }; last=$(ls -d "$d".off-* 2>/dev/null | tail -n 1); if [ -n "$last" ]; then mv "$last" "$d" && echo kept; else mkdir -p "$d"; fi`
    : `d="$HOME/${HUB}"; [ -d "$d" ] || exit 0; mv "$d" "$d.off-$(date +%Y%m%d-%H%M%S)"`;
  const r = await sh(machine, script);
  if (r.code !== 0) throw new Error(`couldn't switch ${machineLabel(machine)} ${on ? "on" : "off"} as a hub: ${r.stderr.trim()}`);
  // Switched on: whether it holds a hub from before (kept), or starts empty.
  return r.stdout.trim() === "kept";
}

// A hub shut down: its server stopped and its folder switched off (kept, so it comes back whole if chosen again).
export async function shutDownHub(machine) {
  await sh(machine, `command -v hc >/dev/null 2>&1 && hc rm coordinator >/dev/null 2>&1; exit 0`);
  await switchHub(machine, false);
}

// How the user's Herdr reaches each machine: [{ name, target, via }].
export const knownTargets = async () => JSON.parse((await hc(["machine", "ls", "--json"])).stdout || "{}").machines ?? [];

// Adds $1 to ~/.ssh/authorized_keys unless it's there.
const AUTHORIZE = `d="$HOME/.ssh"; f="$d/authorized_keys"; mkdir -p "$d" && chmod 700 "$d"
grep -qxF "$1" "$f" 2>/dev/null || printf '%s\\n' "$1" >> "$f"; chmod 600 "$f"`;
const HOST_KEYS = `cat /etc/ssh/ssh_host_*_key.pub 2>/dev/null`;

// The hub's SSH key (`key`) given to a machine the user switched on, and its host keys read there for the hub to
// trust: the host keys.
export async function enroll(name, key) {
  const auth = await sh(name, AUTHORIZE, [key]);
  if (auth.code !== 0) throw new Error(`couldn't add the hub's key on ${name}: ${auth.stderr.trim()}`);
  return (await sh(name, HOST_KEYS)).stdout;
}

// Whether coord can run on the hub at all, before it does: the setup check's problems when it can't be reached or has
// no Node (kept by machine in shared state, for the panel's header until the hub checks itself), else none; never
// with Install, which the hub's own coord would run.
const BOOT = "coordinator.bootCheck";
export async function bootCheck(machine, development) {
  const r = await sh(machine, CHECK, [development, TRUSTED]).catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
  const problems = r.code !== 0
    ? [{ id: "reach", level: "error", say: `Coordinator couldn't run a check there (${r.stderr.trim() || `exit ${r.code}`}).`, fix: "Make sure the machine is connected in Herdr's Settings, Machines, then check again." }]
    : problemsOf(valuesOf(r.stdout)).filter((p) => p.id === "node").map(({ action, ...p }) => p);
  const kept = { ...(shared(BOOT) ?? {}) };
  const was = kept[machineKey(machine)];
  if (!problems.length) delete kept[machineKey(machine)];
  else if (JSON.stringify(was?.problems) !== JSON.stringify(problems)) kept[machineKey(machine)] = { problems, github: null, at: Date.now() };
  if (JSON.stringify(kept) !== JSON.stringify(shared(BOOT) ?? {})) setShared(BOOT, kept);
  return problems;
}

// The latest boot check of a hub that can't run coord yet, or null.
export const bootChecked = (machine) => (shared(BOOT) ?? {})[machineKey(machine)] ?? null;
