// A hub: a machine the user chose to work on, keeping what is theirs there
// (their settings, later issues) in ~/<HUB>. Each hub is its own world; nothing
// passes between hubs. A machine is a hub when that folder is there, so a new
// computer finds its hubs by looking.

import { exec, machines } from "herdr";

const HUB = ".local/state/coordinator/hub";

const sh = (machine, script, ...args) => exec("sh", ["-c", script, "sh", ...args], { on: machine, timeout: 20000 });

const label = (machine) => machine ?? "this computer";

// Every ready machine with a hub folder (null is this computer).
export async function findHubs() {
  const ready = machines().filter((m) => m.layout === "ready").map((m) => m.name);
  const found = await Promise.all(ready.map(async (m) => ((await sh(m, `test -d "$HOME/${HUB}"`).catch(() => null))?.code === 0 ? m : undefined)));
  return found.filter((m) => m !== undefined);
}

export async function hubRead(machine, name) {
  const r = await sh(machine, `cat "$HOME/${HUB}/$1" 2>/dev/null`, name);
  return r.code === 0 ? r.stdout : null;
}

export async function hubWrite(machine, name, text) {
  const r = await sh(machine, `f="$HOME/${HUB}/$1"; mkdir -p "$(dirname "$f")" && printf %s "$2" > "$f"`, name, text);
  if (r.code !== 0) throw new Error(`couldn't write ${name} on the hub, ${label(machine)}: ${r.stderr.trim()}`);
}

// Makes a machine a hub: its own world, starting empty.
export async function makeHub(machine) {
  const r = await sh(machine, `mkdir -p "$HOME/${HUB}"`);
  if (r.code !== 0) throw new Error(`couldn't make ${label(machine)} a hub: ${r.stderr.trim()}`);
}
