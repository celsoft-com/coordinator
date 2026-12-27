// The hub's secrets, one list for every repo, as the mod reads and sets them: names and states only, never a value.

import { coordJson } from "./install.js";

// { keys: [{ name, declared: the repos naming it, state: "filled" | "empty" | "missing" | "differs", from?: the repos that
// had each of its different values }] }.
export const secretsOf = () => coordJson(["secrets"]);

// Sets values ({ NAME: value }) and removes names ({ NAME: null }), sent as input, so no value is ever on a command line.
export const setSecrets = (values) => coordJson(["secrets", "set"], { input: JSON.stringify(values) });

// Of a name's different values, keeps the one `repo` had.
export const keepSecret = (name, repo) => coordJson(["secrets", "keep", name, repo]);
