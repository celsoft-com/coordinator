// A repo's or a slot's .env.secrets on a hub, as the mod reads and sets it: names and states only, never a value.

import { coordJson } from "./install.js";

// { ignored, keys: [{ name, declared, state: "filled" | "empty" | "missing" }] }; target: a repo, or repo@group.
export const secretsOf = (target) => coordJson(["secrets", target]);

// Sets values ({ NAME: value }), sent as input, so they never show in any process list.
export const setSecrets = (target, values) => coordJson(["secrets", "set", target], { input: JSON.stringify(values) });
