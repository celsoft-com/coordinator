// Every command the mod runs on a machine goes through here, with the PATH the
// user's own shell sets: their shell, whatever it is, is asked once as a
// terminal would start it (login, interactive), so its startup files run, and
// prints its PATH with printenv, a program every shell can run. Commands are
// plain sh with that PATH. Asked again when the machine is checked again.

import { exec } from "herdr";

const key = (machine) => machine ?? "";
const paths = new Map();

// The last line, so whatever startup files print comes before it and is dropped.
const ASK = `"\${SHELL:-/bin/sh}" -l -i -c 'printenv PATH' 2>/dev/null </dev/null | tail -n 1`;

async function userPath(machine) {
  if (!paths.has(key(machine))) {
    const r = await exec("sh", ["-c", ASK], { on: machine, timeout: 20000 }).catch(() => null);
    paths.set(key(machine), r?.stdout.trim() || "");
  }
  return paths.get(key(machine));
}

// Asks the machine's shell for its PATH again on the next command (after the user changed their setup).
export function forgetPath(machine) {
  paths.delete(key(machine));
}

// { code, stdout, stderr } of an sh script run with args on a machine (null: this computer).
export async function sh(machine, script, args = [], { timeout = 30000 } = {}) {
  const path = await userPath(machine);
  return exec("sh", ["-c", '[ -n "$1" ] && PATH="$1:$PATH" && export PATH; s="$2"; shift 2; exec /bin/sh -c "$s" sh "$@"', "sh", path, script, ...args], { on: machine, timeout });
}
