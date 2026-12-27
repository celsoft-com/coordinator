// The machines under the hub, as the mod brings them there: each the user switched on (the hub's settings, machines)
// gets the hub's SSH key (bootstrap.js: only the user's Herdr reaches it before that), and the hub adds it to its own
// herdr-core (given the machine's host keys), checks it and keeps coord current there. Switched off, the hub takes
// its key line off and forgets it (removal.js).

import { machines } from "herdr";
import { sameMachine } from "./machine.js";
import { coord, coordJson } from "./install.js";
import { hub } from "./store.js";
import { knownTargets, enroll } from "./bootstrap.js";
import { reportError } from "./errors.js";
import { isBug } from "./shared/errors.js";

// The machines under the hub, from the hub: [{ name, target }].
export const underHub = async () => (await coordJson(["machine", "ls"])).machines ?? [];

// Each machine switched on (wanted: names) and ready in the user's Herdr brought under the hub, or coord made
// current there when it is already. { [name]: { added, version, changed } | { error } }. Only a bug in our own code
// goes to the hub's log, never a line to a machine lost, a refusal or a failed command, as upkeep does.
export async function bringUnder(wanted) {
  const want = new Set(wanted ?? []);
  const ready = machines().filter((m) => m.name && want.has(m.name) && !sameMachine(m.name, hub()?.machine) && m.layout === "ready").map((m) => m.name);
  if (!ready.length) return {};
  const known = await knownTargets();
  const there = new Set((await underHub()).map((m) => m.name));
  const out = {};
  for (const name of ready) {
    out[name] = await (there.has(name) ? coordJson(["machine", "update", name]).then((r) => r[name]) : bring(name, known.find((k) => k.name === name)))
      .catch((e) => {
        if (isBug(e)) reportError("machines", e);
        return { error: String(e?.message ?? e) };
      });
  }
  return out;
}

async function bring(name, known) {
  if (!known?.target) throw new Error(`Herdr doesn't say how it reaches ${name}.`);
  if (known.via) throw new Error(`${name} is reached through a command, not SSH, so the hub can't reach it.`);
  const { key } = await coordJson(["hub", "key"]);
  const hostKeys = await enroll(name, key);
  const r = await coord(["machine", "add", name, known.target], { input: hostKeys, timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || `the hub couldn't add ${name}`);
  return JSON.parse(r.stdout);
}
