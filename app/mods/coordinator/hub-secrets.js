// A repo's Repo Secrets on the hub, as the mod reads and sets them: names and states only, never a value.

import { coordJson } from "./install.js";

// { repo, keys: [{ name, declared, state: "filled" | "empty" | "missing" }] }.
export const secretsOf = (repo) => coordJson(["secrets", repo]);

// Sets values ({ NAME: value }) and removes names ({ NAME: null }), sent as input, so no value is ever on a command
// line; the hub gives them to the machines running the repo's slots.
export const setSecrets = (repo, values) => coordJson(["secrets", "set", repo], { input: JSON.stringify(values) });
