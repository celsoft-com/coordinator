// The machines under the hub, as the mod brings them there: each the user switched on (the hub's settings, machines)
// gets the hub's SSH key, and the hub adds it to its own herdr-core (given the machine's host keys, read through
// Herdr) and keeps coord current there. Switched off, it's released: the hub forgets it and its key line goes.

import { hc, machines } from "herdr";
import { sh, sameMachine } from "./machine.js";
import { coord, coordJson } from "./install.js";

// Adds $1 to ~/.ssh/authorized_keys unless it's there.
const AUTHORIZE = `d="$HOME/.ssh"; f="$d/authorized_keys"; mkdir -p "$d" && chmod 700 "$d"
grep -qxF "$1" "$f" 2>/dev/null || printf '%s\\n' "$1" >> "$f"; chmod 600 "$f"`;
const UNAUTHORIZE = `f="$HOME/.ssh/authorized_keys"; [ -f "$f" ] || exit 0
grep -vxF "$1" "$f" > "$f.coord" ; cat "$f.coord" > "$f"; rm -f "$f.coord"`;
const HOST_KEYS = `cat /etc/ssh/ssh_host_*_key.pub 2>/dev/null`;

// The machines under the hub, from the hub: [{ name, target }].
export const underHub = async (hub) => (await coordJson(hub, ["machine", "ls"])).machines ?? [];

// Each machine switched on (wanted: names) and ready in the user's Herdr brought under the hub, or coord made
// current there when it is already. { [name]: { added, changed } | { error } }.
export async function bringUnder(hub, wanted) {
  const want = new Set(wanted ?? []);
  const ready = machines().filter((m) => m.name && want.has(m.name) && !sameMachine(m.name, hub) && m.layout === "ready").map((m) => m.name);
  if (!ready.length) return {};
  const known = JSON.parse((await hc(["machine", "ls", "--json"])).stdout || "{}").machines ?? [];
  const there = new Set((await underHub(hub)).map((m) => m.name));
  const out = {};
  for (const name of ready) {
    out[name] = await (there.has(name) ? coordJson(hub, ["machine", "update", name]).then((r) => r[name]) : bring(hub, name, known.find((k) => k.name === name)))
      .catch((e) => ({ error: String(e?.message ?? e) }));
  }
  return out;
}

// A machine taken from under the hub: the hub forgets it, and its key line goes from the machine (when it's in reach).
// The hub's own computer (`self`) is never under its herdr-core and keeps its key: only its slots and settings go.
export async function release(hub, name, { self = false } = {}) {
  await coordJson(hub, ["machine", "rm", name]);
  if (self) return;
  const { key } = await coordJson(hub, ["hub", "key"]);
  await sh(name, UNAUTHORIZE, [key]).catch(() => null);
}

async function bring(hub, name, known) {
  if (!known?.target) throw new Error(`Herdr doesn't say how it reaches ${name}.`);
  if (known.via) throw new Error(`${name} is reached through a command, not SSH, so the hub can't reach it.`);
  const { key } = await coordJson(hub, ["hub", "key"]);
  const auth = await sh(name, AUTHORIZE, [key]);
  if (auth.code !== 0) throw new Error(`couldn't add the hub's key on ${name}: ${auth.stderr.trim()}`);
  const keys = await sh(name, HOST_KEYS);
  const r = await coord(hub, ["machine", "add", name, known.target], { input: keys.stdout, timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `the hub couldn't add ${name}`);
  return JSON.parse(r.stdout);
}
