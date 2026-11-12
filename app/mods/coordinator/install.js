// Puts coord on a machine, at ~/<COORD_HOME>, matching this mod's copy; files
// already the same are left alone. Agents get its bin/ on their PATH at launch.

import { readTextFile, appHome } from "herdr";
import { sh, machineLabel } from "./machine.js";
import { COORD_HOME } from "./shared.js";

// Run from the user's shell (an agent's terminal, or machine.js), so node is found as they'd find it.
const SHIM = `#!/bin/sh
command -v node >/dev/null 2>&1 || { echo "coord needs Node 18 or newer on this machine, and your shell there finds none. Install it, then try again." >&2; exit 127; }
exec node "$(dirname "$0")/../coord.js" "$@"
`;

// Writes $2 to $HOME/$1 unless it already holds exactly that.
const WRITE = `f="$HOME/$1"; mkdir -p "$(dirname "$f")"
printf %s "$2" | cmp -s - "$f" 2>/dev/null || printf %s "$2" > "$f"
case "$f" in */bin/*) chmod +x "$f";; esac`;

async function files() {
  const own = async (name) => [name, await readTextFile(`${appHome()}/mods/coordinator/${name}`)];
  return [...(await Promise.all(["coord.js", "server.js", "land.js", "shared.js", "issues.js", "records.js", "refusal.js", "lock.js", "hc.js", "messages.js", "docs.js", "repo-settings.js", "scripts.js", "throttle.js", "changes.js"].map(own))), ["package.json", '{ "type": "module" }\n'], ["bin/coord", SHIM]];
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

// Runs coord on a machine with its arguments (within timeout ms), installing it there first when it isn't yet.
export async function coord(machine, args, { timeout = 60000 } = {}) {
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

// The argv that starts Claude with coord on its PATH and the brief added to its system prompt;
// resuming continues the worktree's latest conversation, or starts a new one when it has none.
export function agentArgv(brief, resume = false) {
  // Messages kept for the slot while no agent ran start the conversation, when there are any.
  const start = 'claude --append-system-prompt "$1" ${first:+"$first"}';
  const line = resume ? `claude --continue --append-system-prompt "$1" \${first:+"$first"} || exec ${start}` : `exec ${start}`;
  // The slot's kept stage shown on this new terminal first (quietly: a hub whose coord can't run still starts Claude).
  return ["sh", "-c", `PATH="$HOME/${COORD_HOME}/bin:$PATH"; coord slot relabel >/dev/null 2>&1; first=$(coord slot take 2>/dev/null); ${line}`, "sh", brief];
}

// coord's JSON answer, or its refusal as an error.
export async function coordJson(machine, args, options) {
  const r = await coord(machine, [...args, "--json"], options);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `coord ${args.join(" ")} failed`);
  return JSON.parse(r.stdout);
}
