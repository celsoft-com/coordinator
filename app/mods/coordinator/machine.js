// Every command the mod runs on a machine goes through here, with the PATH the
// user's own shell sets: their shell ($SHELL), whatever it is, is asked once as a terminal would start it (login,
// interactive), so its startup files run, and prints its PATH with printenv, a
// program every shell can run. Commands are plain sh with that PATH. Asked again
// when the machine is checked again.

import { exec, window } from "herdr";
import { hub } from "./store.js";
import { hubState } from "./hub-state.js";

// A machine as Herdr names it (null: this computer): as a key, compared, and for people. For people this computer is
// localhost, and so is the hub's own computer by its State name while the hub is this computer.
export const machineKey = (machine) => machine ?? "";
export const sameMachine = (a, b) => (a ?? null) === (b ?? null);
// `h`: the hub, when the caller has read it already.
export const machineLabel = (machine, h = hub()) => (!machine || (h && !h.machine && machine === hubState()?.hub?.self) ? "localhost" : machine);
const shells = new Map();

// Prints the shell, then its PATH as the last line (whatever startup files print comes between and is dropped).
const ASK = `s="\${SHELL:-/bin/sh}"
printf '%s\\n' "$s"
"$s" -l -i -c 'printenv PATH' 2>/dev/null </dev/null | tail -n 1`;

// { shell, path, ms, error } for a machine: its user's shell and the PATH it set, as last asked.
export async function userShell(machine) {
  if (!shells.has(machineKey(machine))) {
    const started = Date.now();
    const r = await exec("sh", ["-c", ASK], { on: machine, timeout: 20000 }).catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
    const lines = r.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    const path = lines.length > 1 ? lines[lines.length - 1] : "";
    shells.set(machineKey(machine), {
      shell: lines[0] ?? null,
      path,
      ms: Date.now() - started,
      error: path ? null : r.stderr.trim() || (r.code === -1 ? "timed out" : `the shell printed no PATH (exit ${r.code})`),
    });
  }
  return shells.get(machineKey(machine));
}

// Asks the machine's shell for its PATH again on the next command (after the user changed their setup).
export function forgetPath(machine) {
  shells.delete(machineKey(machine));
}

// { code, stdout, stderr } of an sh script run with args on a machine (null: this computer).
export async function sh(machine, script, args = [], { timeout = 30000 } = {}) {
  const { path } = await userShell(machine);
  return exec("sh", ["-c", '[ -n "$1" ] && PATH="$1:$PATH" && export PATH; s="$2"; shift 2; exec /bin/sh -c "$s" sh "$@"', "sh", path, script, ...args], { on: machine, timeout });
}

// Opens a link in the user's browser, on their own computer (exec without a machine runs here).
export function openLink(url) {
  const platform = window()?.platform;
  return exec(platform === "macos" ? "open" : platform === "windows" ? "explorer.exe" : "xdg-open", [url]).catch(() => null);
}
