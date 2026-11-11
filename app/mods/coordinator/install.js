// Puts coord on a machine, at ~/<COORD_HOME>, matching this mod's copy; files
// already the same are left alone. Agents get its bin/ on their PATH at launch.

import { exec, readTextFile, appHome } from "herdr";
import { COORD_HOME } from "./shared.js";

const SHIM = `#!/bin/sh
exec node "$(dirname "$0")/../coord.js" "$@"
`;

// Writes $2 to $HOME/$1 unless it already holds exactly that.
const WRITE = `f="$HOME/$1"; mkdir -p "$(dirname "$f")"
printf %s "$2" | cmp -s - "$f" 2>/dev/null || printf %s "$2" > "$f"
case "$f" in */bin/*) chmod +x "$f";; esac`;

async function files() {
  const own = async (name) => [name, await readTextFile(`${appHome()}/mods/coordinator/${name}`)];
  return [...(await Promise.all(["coord.js", "server.js", "land.js", "shared.js"].map(own))), ["package.json", '{ "type": "module" }\n'], ["bin/coord", SHIM]];
}

export async function installCoord(machine) {
  for (const [name, text] of await files()) {
    if (text === null) throw new Error(`the mod has no ${name}`);
    const r = await exec("sh", ["-c", WRITE, "sh", `${COORD_HOME}/${name}`, text], { on: machine });
    if (r.code !== 0) throw new Error(`couldn't install coord on ${machine}: ${r.stderr.trim()}`);
  }
}

// The argv that starts Claude with coord on its PATH and the brief added to its system prompt.
export const agentArgv = (brief) => ["sh", "-c", `PATH="$HOME/${COORD_HOME}/bin:$PATH"; exec claude --append-system-prompt "$1"`, "sh", brief];
