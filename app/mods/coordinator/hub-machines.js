// The machines under the hub, as the mod brings them there: every machine in the user's Herdr gets the hub's SSH
// key, and the hub adds it to its own herdr-core (given the machine's host keys, read through Herdr) and keeps coord
// current there. The mod's own computer and the hub's machine are never added.

import { hc, machines } from "herdr";
import { sh, sameMachine } from "./machine.js";
import { coord, coordJson } from "./install.js";

// Adds $1 to ~/.ssh/authorized_keys unless it's there.
const AUTHORIZE = `d="$HOME/.ssh"; f="$d/authorized_keys"; mkdir -p "$d" && chmod 700 "$d"
grep -qxF "$1" "$f" 2>/dev/null || printf '%s\\n' "$1" >> "$f"; chmod 600 "$f"`;
const HOST_KEYS = `cat /etc/ssh/ssh_host_*_key.pub 2>/dev/null`;

// The machines under the hub, from the hub: [{ name, target }].
export const underHub = async (hub) => (await coordJson(hub, ["machine", "ls"])).machines ?? [];

// Every ready machine in the user's Herdr not yet under the hub brought there; coord made current on all.
// { [name]: { added, changed } | { error } }.
export async function bringUnder(hub) {
  const known = JSON.parse((await hc(["machine", "ls", "--json"])).stdout || "{}").machines ?? [];
  const there = new Set((await underHub(hub)).map((m) => m.name));
  const out = {};
  for (const m of machines()) {
    if (!m.name || sameMachine(m.name, hub) || there.has(m.name) || m.layout !== "ready") continue;
    out[m.name] = await bring(hub, m.name, known.find((k) => k.name === m.name)).catch((e) => ({ error: String(e?.message ?? e) }));
  }
  const r = await coordJson(hub, ["machine", "update"]);
  for (const [name, v] of Object.entries(r)) out[name] = { ...out[name], ...v };
  return out;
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
