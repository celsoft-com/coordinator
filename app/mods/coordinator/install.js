// Puts coord on a machine, at ~/<COORD_HOME>, matching this mod's copy; files
// already the same are left alone. Agents get its bin/ on their PATH at launch.

import { readTextFile, appHome } from "herdr";
import { sh, machineLabel, machineKey } from "./machine.js";
import { settings, hubOf, writeLocal, publish } from "./store.js";
import { COORD_HOME, LABEL } from "./shared.js";

// Run from the user's shell (machine.js) or a bare terminal (an agent's tab); in a bare one, node is looked for
// on the PATH the user's login shell gives (where version managers such as mise put it).
export const SHIM = `#!/bin/sh
command -v node >/dev/null 2>&1 || PATH="$("\${SHELL:-/bin/sh}" -lic 'printf "\\ncoord-path:%s\\n" "$PATH"' 2>/dev/null </dev/null | sed -n 's/^coord-path://p'):$PATH"
command -v node >/dev/null 2>&1 || { echo "coord needs Node 18 or newer on this machine, and your shell there finds none. Install it, then try again." >&2; exit 127; }
exec node "$(dirname "$0")/../coord.js" "$@"
`;

// Writes $2 to $HOME/$1 unless it already holds exactly that.
const WRITE = `f="$HOME/$1"; mkdir -p "$(dirname "$f")"
printf %s "$2" | cmp -s - "$f" 2>/dev/null || printf %s "$2" > "$f"
case "$f" in */bin/*) chmod +x "$f";; esac`;

async function files() {
  const own = async (name) => [name, await readTextFile(`${appHome()}/mods/coordinator/${name}`)];
  return [...(await Promise.all(["coord.js", "server.js", "land.js", "shared.js", "issues.js", "records.js", "refusal.js", "lock.js", "hc.js", "messages.js", "docs.js", "repo-settings.js", "scripts.js", "throttle.js", "changes.js", "profiles.js", "launch.js", "secrets.js", "accounts.js", "api.js", "machines.js", "repo-list.js"].map(own))), ["package.json", '{ "type": "module" }\n'], ["bin/coord", SHIM]];
}

// Installs coord's files on a machine, marked as installing meanwhile so coord there never runs half of them.
export async function installCoord(machine) {
  const all = await files();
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

// The hub's API, as this computer reaches it: { url, token } for a machine whose hub gave this mod a token.
const apiOf = (machine) => settings().api?.[machineKey(machine)] ?? null;

// A token from the hub for this mod (through Herdr, coord's own output), kept on this computer.
async function connectApi(machine) {
  await installCoord(machine);
  const r = await runCoord(machine, ["hub", "token"], 30000);
  if (r.code !== 0) throw new Error(`couldn't connect to ${machineLabel(machine)}'s API: ${r.stderr.trim() || r.stdout.trim()}`);
  const got = JSON.parse(r.stdout.trim().split("\n").pop());
  const next = { ...settings(), api: { ...(settings().api ?? {}), [machineKey(machine)]: got } };
  await writeLocal(next);
  publish(next);
  return got;
}

// One coord command on the hub through its API: { code, stdout, stderr }. A refused token (another computer took a
// new one) gets this computer a new one, once. A server restarting on new code (503) or not running at all is
// waited for by running coord's status there through Herdr, which returns once a server of its code serves; then
// the call is tried again, once.
async function callApi(machine, args, timeout, input, again = true, waited = false) {
  const api = apiOf(machine);
  let res = null;
  let error = null;
  try {
    res = await fetch(`${api.url}/coord`, { method: "POST", headers: { authorization: `Bearer ${api.token}`, "content-type": "application/json" }, body: JSON.stringify({ args, input }) });
  } catch (e) {
    error = e;
  }
  if (res?.status === 401 && again) {
    await connectApi(machine);
    return callApi(machine, args, timeout, input, false, waited);
  }
  if ((error || res?.status === 503) && !waited) {
    await runCoord(machine, ["status"], 60000);
    return callApi(machine, args, timeout, input, again, true);
  }
  if (error) return { code: 1, stdout: "", stderr: `couldn't reach the hub's API at ${api.url}: ${error?.message ?? error}` };
  if (!res.ok) return { code: 1, stdout: "", stderr: res.status === 503 ? "the hub's server is restarting on new code; try again" : `the hub's API answered ${res.status}` };
  return res.json();
}

// Runs coord with its arguments (within timeout ms): on a hub, through its API (connecting first when this computer
// has no token for it), given input on its stdin; on another machine, through Herdr, installing coord there first
// when it isn't yet.
// The first call to a hub after the mod loads waits for coord there to be this mod's, so a command the mod just
// gained is never sent to an older coord.
const current = new Map();
const currentOn = (machine) => {
  const key = machineKey(machine);
  if (!current.has(key)) current.set(key, installCoord(machine).catch((e) => { current.delete(key); throw e; }));
  return current.get(key);
};

export async function coord(machine, args, { timeout = 60000, input } = {}) {
  if (hubOf(machine)) {
    await currentOn(machine);
    if (!apiOf(machine)) await connectApi(machine);
    return callApi(machine, args, timeout, input);
  }
  const r = await runCoord(machine, args, timeout);
  if (r.code !== MISSING) return r;
  await installCoord(machine);
  return runCoord(machine, args, timeout);
}

// coord current on the machine and its server running, so it watches its landings even after a restart.
export async function keepCurrent(machine) {
  await installCoord(machine);
  const r = await coord(machine, ["status"]);
  if (r.code !== 0) throw new Error(`coord on ${machineLabel(machine)}: ${r.stderr.trim()}`);
}

// The argv Herdr runs in a slot's tab: coord's own start for its agent, which works out its brief, profiles,
// skills and first prompt on the hub; resuming continues the worktree's latest conversation, or starts afresh.
export function agentArgv(resume = false) {
  return ["sh", "-c", `PATH="$HOME/${COORD_HOME}/bin:$PATH"; exec coord agent "$@"`, "sh", ...(resume ? ["--resume"] : [])];
}

// Whether an agent's terminal knows how to work here: Coordinator started it (its argv runs coord, as every
// start since the first did), or it was taken on since (labelled briefed).
export const briefed = (term) => Boolean(term?.labels?.[LABEL.briefed]) || (term?.argv ?? []).some((x) => String(x).includes(`${COORD_HOME}/bin`));

// coord's JSON answer, or its refusal as an error.
export async function coordJson(machine, args, options) {
  const r = await coord(machine, [...args, "--json"], options);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `coord ${args.join(" ")} failed`);
  return JSON.parse(r.stdout);
}
