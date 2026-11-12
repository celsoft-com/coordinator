// A repo's or a slot's .env.secrets on a hub, as the mod reads and sets it: names and states only, never a value.

import { coordJson } from "./install.js";

// { ignored, keys: [{ name, declared, state: "filled" | "empty" | "missing" }] }; target: a repo, or repo@track.
export const secretsOf = (machine, target) => coordJson(machine, ["secrets", target]);

// Sets values ({ NAME: value }), carried encoded so they never show as plain words in the hub's process list.
export const setSecrets = (machine, target, values) =>
  coordJson(machine, ["secrets", "set", target, btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(values))))]);
