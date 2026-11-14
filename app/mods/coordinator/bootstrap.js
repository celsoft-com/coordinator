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
import { COORD_HOME, SHIM, parseJson } from "./shared.js";
import { CHECK, TRUSTED, valuesOf, problemsOf } from "./checks.js";

const HUB = ".local/state/coordinator/hub";
const DEFAULTS = { development: "~/Development" };

// coord's files, as this mod's copy has them: [[path, text]].
export async function coordFiles() {
  const own = async (name) => [name, await readTextFile(`${appHome()}/mods/coordinator/${name}`)];
  return [...(await Promise.all(["coord.js", "server.js", "land.js", "shared.js", "issues.js", "records.js", "refusal.js", "lock.js", "hc.js", "messages.js", "docs.js", "repo-settings.js", "scripts.js", "throttle.js", "changes.js", "profiles.js", "launch.js", "secrets.js", "accounts.js", "api.js", "machines.js", "repo-list.js", "skills.js", "skills-bundle.json", "start.js", "bus.js", "port.js", "steps.js", "reminders.js", "pages.js", "turns.js", "state.js", "schema.js", "log.js", "hub-log.js", "imports.js", "draft.js", "hub-settings.js", "derive.js", "hub-run.js", "repo-own.js", "work.js", "checks.js"].map(own))), ["package.json", '{ "type": "module" }\n'], ["bin/coord", SHIM]];
}

// Writes $2 to $HOME/$1 unless it already holds exactly that.
const WRITE = `f="$HOME/$1"; mkdir -p "$(dirname "$f")"
printf %s "$2" | cmp -s - "$f" 2>/dev/null || printf %s "$2" > "$f"
case "$f" in */bin/*) chmod +x "$f";; esac`;

// coord's files put on a machine at ~/<COORD_HOME>, those already the same left alone, marked installing meanwhile so
// coord there never runs half of them: before the hub's server answers, the only way they get there.
export async function installCoord(machine) {
  const all = await coordFiles();
  const missing = all.find(([, text]) => text === null);
  if (missing) throw new Error(`the mod has no ${missing[0]}`);
  const changed = [];
  for (const [name, text] of all) {
    const r = await sh(machine, `f="$HOME/$1"; printf %s "$2" | cmp -s - "$f" 2>/dev/null`, [`${COORD_HOME}/${name}`, text]);
    if (r.code !== 0) changed.push([name, text]);
  }
  if (!changed.length) return;
  await sh(machine, `mkdir -p "$HOME/$1" && touch "$HOME/$1/.installing"`, [COORD_HOME]);
  try {
    for (const [name, text] of changed) {
      const r = await sh(machine, WRITE, [`${COORD_HOME}/${name}`, text]);
      if (r.code !== 0) throw new Error(`couldn't install coord on ${machineLabel(machine)}: ${r.stderr.trim()}`);
    }
  } finally {
    await sh(machine, `rm -f "$HOME/$1/.installing"`, [COORD_HOME]);
  }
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

// The hub's server started, on its code, when none answers: coord's status there returns once one serves.
export const startServer = (machine) => coordThere(machine, ["status"], 60000);

// A token from the hub for this mod (coord's own output, through Herdr), kept on this computer: { url, token }.
export async function connectApi(machine) {
  const r = await coordThere(machine, ["hub", "token"], 30000);
  if (r.code !== 0) throw new Error(`couldn't connect to ${machineLabel(machine)}'s API: ${r.stderr.trim() || r.stdout.trim()}`);
  const got = JSON.parse(r.stdout.trim().split("\n").pop());
  const next = { ...settings(), api: { ...(settings().api ?? {}), [machineKey(machine)]: got } };
  await writeLocal(next);
  publish(next);
  return got;
}

// Each ready machine as { machine, hub: null | { ...its settings } }; unreachable ones are left out.
export async function probeMachines() {
  const ready = machines().filter((m) => m.layout === "ready").map((m) => m.name);
  const probed = await Promise.all(
    ready.map(async (machine) => {
      // A hub's settings are its State's: coord reads them there (a hub always has coord).
      const r = await sh(machine, `[ -d "$HOME/${HUB}" ] || exit 9; c="$HOME/${COORD_HOME}/bin/coord"; [ -x "$c" ] && exec "$c" hub settings; exit 0`, [], { timeout: 20000 }).catch(() => null);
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
// no Node (kept by machine in shared state, for its heading until the hub checks itself), else none.
const BOOT = "coordinator.bootCheck";
export async function bootCheck(machine, development) {
  const r = await sh(machine, CHECK, [development, TRUSTED]).catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
  const problems = r.code !== 0
    ? [{ id: "reach", level: "error", say: `Coordinator couldn't run a check there (${r.stderr.trim() || `exit ${r.code}`}).`, fix: "Make sure the machine is connected in Herdr's Settings, Machines, then check again." }]
    : problemsOf(valuesOf(r.stdout)).filter((p) => p.id === "node");
  const kept = { ...(shared(BOOT) ?? {}) };
  if (problems.length) kept[machineKey(machine)] = { problems, github: null, at: Date.now() };
  else delete kept[machineKey(machine)];
  setShared(BOOT, kept);
  return problems;
}

// The latest boot check of a hub that can't run coord yet, or null.
export const bootChecked = (machine) => (shared(BOOT) ?? {})[machineKey(machine)] ?? null;
