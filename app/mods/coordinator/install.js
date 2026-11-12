// Puts coord on a machine, at ~/<COORD_HOME>, matching this mod's copy; files
// already the same are left alone. Agents get its bin/ on their PATH at launch.

import { exec, readTextFile, appHome } from "herdr";
import { COORD_HOME } from "./shared.js";

// Herdr's exec runs with a thin PATH; when node isn't on it, the user's own shell's PATH is taken
// (Node from mise, nvm or Homebrew, and git, gh and hc for the server).
const SHIM = `#!/bin/sh
if ! command -v node >/dev/null 2>&1; then
  p=$("\${SHELL:-/bin/sh}" -lic 'printf "\\n%s" "$PATH"' 2>/dev/null </dev/null | tail -n 1)
  [ -n "$p" ] && PATH="$p:$PATH" && export PATH
fi
command -v node >/dev/null 2>&1 || { echo "coord needs Node 18 or newer on this machine, and found none (on PATH or in your login shell). Install it, then try again." >&2; exit 127; }
exec node "$(dirname "$0")/../coord.js" "$@"
`;

// Writes $2 to $HOME/$1 unless it already holds exactly that.
const WRITE = `f="$HOME/$1"; mkdir -p "$(dirname "$f")"
printf %s "$2" | cmp -s - "$f" 2>/dev/null || printf %s "$2" > "$f"
case "$f" in */bin/*) chmod +x "$f";; esac`;

async function files() {
  const own = async (name) => [name, await readTextFile(`${appHome()}/mods/coordinator/${name}`)];
  return [...(await Promise.all(["coord.js", "server.js", "land.js", "shared.js", "issues.js"].map(own))), ["package.json", '{ "type": "module" }\n'], ["bin/coord", SHIM]];
}

export async function installCoord(machine) {
  for (const [name, text] of await files()) {
    if (text === null) throw new Error(`the mod has no ${name}`);
    const r = await exec("sh", ["-c", WRITE, "sh", `${COORD_HOME}/${name}`, text], { on: machine });
    if (r.code !== 0) throw new Error(`couldn't install coord on ${machine}: ${r.stderr.trim()}`);
  }
}

const MISSING = 200;
const runCoord = (machine, args) =>
  exec("sh", ["-c", `c="$HOME/${COORD_HOME}/bin/coord"; [ -x "$c" ] || exit ${MISSING}; exec "$c" "$@"`, "sh", ...args], { on: machine, timeout: 60000 });

// Runs coord on a machine with its arguments, installing it there first when it isn't yet.
export async function coord(machine, ...args) {
  const r = await runCoord(machine, args);
  if (r.code !== MISSING) return r;
  await installCoord(machine);
  return runCoord(machine, args);
}

// coord current on the machine and its server running, so it watches its landings even after a restart.
export async function keepCurrent(machine) {
  await installCoord(machine);
  const r = await coord(machine, "status");
  if (r.code !== 0) throw new Error(`coord on ${machine ?? "this computer"}: ${r.stderr.trim()}`);
}

// The argv that starts Claude with coord on its PATH and the brief added to its system prompt;
// resuming continues the worktree's latest conversation, or starts a new one when it has none.
export function agentArgv(brief, resume = false) {
  const start = 'claude --append-system-prompt "$1"';
  const line = resume ? `claude --continue --append-system-prompt "$1" || exec ${start}` : `exec ${start}`;
  return ["sh", "-c", `PATH="$HOME/${COORD_HOME}/bin:$PATH"; ${line}`, "sh", brief];
}
