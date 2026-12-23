// Repo Runbooks, its data side (shared/features.js): a repo's own Runbooks kept in State, `{ runbooks }` by name in
// shared/runbook.js's form, made and changed by the repo's own agents (its `runbooks` bus type) and the user (the
// Runbooks popup), with no landing: Runbooks aren't sensitive (scripts and secrets are what the user approves). Its
// slots use them over every other scope, and a Runbook here bound to an event replaces the default for that event in
// its slots (shared/feature-templates.js libraryFor). Pure: loaded by Node and by the mod.

import { changeRunbooks, libraryFor, SCOPES } from "./feature-templates.js";
import { stepForm } from "./runbook.js";

const SCOPE_NAME = Object.fromEntries(Object.entries(SCOPES).map(([k, v]) => [v, k]));

export default {
  name: "repo-runbooks",
  on: "repos",
  fields: ["runbooks.**"],
  empty: () => ({ runbooks: {} }),
  change: (data, change, { at, by, repo, state, refuse, strict }) => {
    const lib = libraryFor(state, repo);
    const runbooks = changeRunbooks(data.runbooks, change, { at, by, refuse, strict, below: (name) => Boolean(lib.find(name, SCOPES.kept)) });
    return runbooks ? { ...data, runbooks } : data;
  },
  writers: "own",
  // What a change is answered with: the repo's Runbooks here, and every Runbook its slots can use, by the scope it
  // comes from.
  answer: (after, { state, key }) => {
    const lib = libraryFor(state, key);
    const names = [...new Set(lib.scopes.flatMap((s) => Object.keys(s ?? {})))].sort();
    return { repo: key, runbooks: after.runbooks, available: Object.fromEntries(names.map((n) => [n, SCOPE_NAME[lib.find(n).scope]])) };
  },
  bus: {
    type: "runbooks",
    short: "your repo's Runbooks: read, save, change, bind to events",
    // Read as the catalog is made, once every Feature has declared its kind of Wait.
    get about() {
      return `Your repo's own Runbooks, kept by the hub (no landing): its slots use them over the user's and Coordinator's, and one bound to an event replaces the default for that event in its slots. No fields: them, and every Runbook your slots can use with its scope. save (a name) with template (a Runbook: { items: [...], on?: [events], from?: a Runbook it inherits, overrides?: [...] }); remove (a name); apply (a name) with op (an Override: { add, after } | { remove } | { edit, step } | { move, after }), making your repo's own copy of one from below first; bind (a name) with on (events: start, handed, taken, agent, replaced). A change reaches a slot only once it's added there, or re-applied by the user. ${stepForm()}`;
    },
    body: { save: { type: "string", description: "a Runbook's name to save (optional)" }, template: { type: "object", description: "with save, the Runbook (optional)" }, remove: { type: "string", description: "a Runbook of your repo's to remove (optional)" }, apply: { type: "string", description: "a Runbook's name to change with op (optional)" }, op: { type: "object", description: "with apply, the Override (optional)" }, bind: { type: "string", description: "a Runbook's name to bind to events (optional)" }, on: { type: "array", description: "with bind, its events (optional)" } },
  },
};
