// The hub: the one machine the user chose to keep what isn't any one machine's
// (their settings, later issues), in ~/<HUB>. A machine is the hub when that
// folder is there, so any app finds it by looking; nothing on the user's own
// computer says which it is.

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

export async function hubThere(machine) {
  return (await sh(machine, `test -d "$HOME/${HUB}"`)).code === 0;
}

// A hub folder set aside, renamed, never deleted.
export async function retireHub(machine) {
  const r = await sh(machine, `mv "$HOME/${HUB}" "$HOME/${HUB}.moved-$(date +%Y%m%d-%H%M%S)"`);
  if (r.code !== 0) throw new Error(`couldn't set aside the hub folder on ${label(machine)}: ${r.stderr.trim()}`);
}

export async function hubRead(machine, name) {
  const r = await sh(machine, `cat "$HOME/${HUB}/$1" 2>/dev/null`, name);
  return r.code === 0 ? r.stdout : null;
}

export async function hubWrite(machine, name, text) {
  const r = await sh(machine, `f="$HOME/${HUB}/$1"; mkdir -p "$(dirname "$f")" && printf %s "$2" > "$f"`, name, text);
  if (r.code !== 0) throw new Error(`couldn't write ${name} on the hub, ${label(machine)}: ${r.stderr.trim()}`);
}

// Makes a machine the hub, moving the old hub's files over; the old folder is kept, renamed, never deleted.
export async function makeHub(to, from) {
  const made = await sh(to, `mkdir -p "$HOME/${HUB}"`);
  if (made.code !== 0) throw new Error(`couldn't make ${label(to)} the hub: ${made.stderr.trim()}`);
  if (from === undefined || from === to) return;
  const list = await sh(from, `cd "$HOME/${HUB}" && find . -type f | sed 's|^\\./||'`);
  if (list.code !== 0) throw new Error(`couldn't read the hub on ${label(from)}: ${list.stderr.trim()}`);
  for (const name of list.stdout.split("\n").filter(Boolean)) {
    const text = await hubRead(from, name);
    if (text !== null) await hubWrite(to, name, text);
  }
  await retireHub(from);
}
