// On the hub: each repo's Repo Secrets, one env file per repo kept only here (never in State, the log, git, the mod or
// another machine's disk). Names and states go anywhere; values come in only as the user's input and go out only into
// the process of a managed script the user approved (values()), as input to its step.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HUB } from "./folders.js";
import { lockedSync } from "./lock.js";
import { checkoutOf } from "./repo-settings.js";
import * as repoList from "./repo-list.js";
import { NAME, parse, format, writePrivate } from "./secrets.js";
import { Refusal } from "./refusal.js";

const dir = () => join(HUB(), "secrets");
const fileOf = (repo) => join(dir(), `${repo}.env`);
const read = (repo) => (existsSync(fileOf(repo)) ? parse(readFileSync(fileOf(repo), "utf8")) : new Map());

function known(repo) {
  if (!repo || !repoList.byName(repo)) throw new Refusal(`${repo} isn't one of the hub's repos.`, 2);
  return repo;
}

// The names the repo's secrets.tmpl declares (the hub's checkout of it), values there ignored.
function declared(repo) {
  try {
    const f = join(checkoutOf(repo).checkout, "secrets.tmpl");
    return existsSync(f) ? [...parse(readFileSync(f, "utf8")).keys()] : [];
  } catch {
    return [];
  }
}

// { repo, keys: [{ name, declared, state: "filled" | "empty" | "missing" }] }: never a value.
export function view(repo) {
  known(repo);
  const values = read(repo);
  const decl = new Set(declared(repo));
  const state = (n) => (!values.has(n) ? "missing" : values.get(n) === "" ? "empty" : "filled");
  const keys = [...decl].map((name) => ({ name, declared: true, state: state(name) }));
  for (const name of values.keys()) if (!decl.has(name)) keys.push({ name, declared: false, state: state(name) });
  return { repo, keys };
}

// The repo's file read, changed and written whole under its lock.
function edit(repo, work) {
  known(repo);
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  return lockedSync(`${fileOf(repo)}.lock`, () => {
    const values = read(repo);
    const r = work(values);
    writePrivate(fileOf(repo), format(values));
    return r;
  });
}

// Values set ({ NAME: value }) and names removed ({ NAME: null }).
export function change(repo, changes) {
  for (const [n, v] of Object.entries(changes ?? {})) {
    if (!NAME.test(n)) throw new Refusal(`${n} isn't a name a shell takes (letters, digits and _).`, 2);
    if (v !== null && typeof v !== "string") throw new Refusal(`${n}'s value must be text.`, 2);
  }
  edit(repo, (values) => {
    for (const [n, v] of Object.entries(changes)) {
      if (v === null) values.delete(n);
      else values.set(n, v);
    }
  });
  return view(repo);
}

// A name added, empty, unless the repo has it: { added, filled }.
export function add(repo, name) {
  if (!NAME.test(name ?? "")) throw new Refusal(`${name} isn't a name a shell takes (letters, digits and _).`, 2);
  return edit(repo, (values) => {
    if (values.has(name)) return { added: false, filled: values.get(name) !== "" };
    values.set(name, "");
    return { added: true, filled: false };
  });
}

// The repo's filled values, { NAME: value }, for an approved managed script's process alone.
export function values(repo) {
  known(repo);
  return Object.fromEntries([...read(repo)].filter(([, v]) => v !== ""));
}

// What a change did that agents care about, from the repo's view before and after: the names given a value where they
// had none (missing or empty became filled), and those whose value went. One filled value for another is neither.
export function difference(before, after) {
  const filled = (v) => new Set(v.keys.filter((k) => k.state === "filled").map((k) => k.name));
  const [was, now] = [filled(before), filled(after)];
  return { given: [...now].filter((n) => !was.has(n)), removed: [...was].filter((n) => !now.has(n)) };
}
