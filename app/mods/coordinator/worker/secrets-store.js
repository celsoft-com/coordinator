// On the hub: the secrets, one list for every repo, kept only here (never in State, the log, git, the mod or another
// machine's disk). Names and states go anywhere; values come in only as the user's input and go out only into the
// process of a managed script the user approved that names them (values()), as input to its step, and PRIVATE_NAMES to
// the check of a push. Each name is held as { value, asked } or, where the lists each repo had before held different
// values for it, { differing: [{ repos, value }], asked }, every value kept and none given out until the user picks.
// `asked`: the slots that asked for it, told as it's given a value or loses it.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HUB } from "./folders.js";
import { lockedSync } from "./lock.js";
import { checkoutOf } from "./repo-settings.js";
import * as repoList from "./repo-list.js";
import { NAME, parse, writePrivate } from "./secrets.js";
import { Refusal } from "./refusal.js";

const dir = () => join(HUB(), "secrets");
const file = () => join(dir(), "secrets.json");
const read = () => new Map(existsSync(file()) ? Object.entries(JSON.parse(readFileSync(file(), "utf8"))) : []);

const stateOf = (s) => (!s ? "missing" : s.differing ? "differs" : s.value === "" ? "empty" : "filled");
const checked = (name) => {
  if (!NAME.test(name ?? "")) throw new Refusal(`${name} isn't a name a shell takes (letters, digits and _).`, 2);
  return name;
};

// The names a repo's secrets.tmpl declares (the hub's checkout of it), values there ignored.
function declared(repo) {
  try {
    const f = join(checkoutOf(repo).checkout, "secrets.tmpl");
    return existsSync(f) ? [...parse(readFileSync(f, "utf8")).keys()] : [];
  } catch {
    return [];
  }
}

// { keys: [{ name, state: "filled" | "empty" | "missing" | "differs", declared (the repos naming it), from? (differs:
// the repos that had each value) }] }, by name: never a value.
export function view() {
  const list = read();
  const by = new Map([...list.keys()].map((name) => [name, []]));
  for (const repo of repoList.list().map((r) => r.split("/").pop()))
    for (const name of declared(repo)) by.set(name, [...(by.get(name) ?? []), repo]);
  return {
    keys: [...by].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, repos]) => {
      const s = list.get(name);
      return { name, state: stateOf(s), declared: repos, ...(s?.differing ? { from: s.differing.map((d) => d.repos) } : {}) };
    }),
  };
}

// The list read, changed and written whole under its lock, when `work` changed it: what `work` says.
function edit(work) {
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  return lockedSync(`${file()}.lock`, () => {
    const list = read();
    const before = JSON.stringify([...list]);
    const r = work(list);
    if (JSON.stringify([...list]) !== before) writePrivate(file(), `${JSON.stringify(Object.fromEntries(list), null, 2)}\n`);
    return r;
  });
}

// A change to the list, and what it did that agents care about: { given, removed }, each [{ name, asked }], the names
// that had no value and have one now, and those whose value went. One filled value for another is neither.
const changing = (names, work) =>
  edit((list) => {
    const was = names.map((name) => ({ name, state: stateOf(list.get(name)), asked: list.get(name)?.asked ?? [] }));
    work(list);
    const now = (n) => stateOf(list.get(n.name)) === "filled";
    const said = ({ name, asked }) => ({ name, asked });
    return { given: was.filter((n) => n.state !== "filled" && now(n)).map(said), removed: was.filter((n) => n.state === "filled" && !now(n)).map(said) };
  });

// Values set ({ NAME: value }) and names removed ({ NAME: null }); a name with different values is only ever picked.
export function change(changes) {
  for (const [n, v] of Object.entries(changes ?? {})) {
    checked(n);
    if (v !== null && typeof v !== "string") throw new Refusal(`${n}'s value must be text.`, 2);
  }
  return changing(Object.keys(changes), (list) => {
    for (const [n, v] of Object.entries(changes)) {
      if (list.get(n)?.differing) throw new Refusal(`${n} has different values from before there was one list: pick which to keep first.`, 3);
      if (v === null) list.delete(n);
      else list.set(n, { ...list.get(n), value: v });
    }
  });
}

// Of a name's different values, the one `repo` had kept, the others deleted.
export function keep(name, repo) {
  return changing([name], (list) => {
    const s = list.get(name);
    if (!s?.differing) throw new Refusal(`${name} has no different values to pick from.`, 2);
    const picked = s.differing.find((d) => d.repos.includes(repo));
    if (!picked) throw new Refusal(`${repo} had no value for ${name}: ${s.differing.flatMap((d) => d.repos).join(", ")} did.`, 2);
    list.set(name, { value: picked.value, ...(s.asked ? { asked: s.asked } : {}) });
  });
}

// A name a slot's work needs, added empty unless it's there, the slot kept among those that asked: { added, state }.
export function add(name, slot) {
  checked(name);
  return edit((list) => {
    const s = list.get(name) ?? { value: "" };
    const added = !list.has(name);
    list.set(name, { ...s, asked: [...new Set([...(s.asked ?? []), slot])] });
    return { added, state: stateOf(s) };
  });
}

// Every name the list holds.
export const names = () => [...read().keys()];

// The filled values of those names, { NAME: value }, for the process of a managed script that names them.
export function values(wanted) {
  const list = read();
  return Object.fromEntries(wanted.filter((n) => stateOf(list.get(n)) === "filled").map((n) => [n, list.get(n).value]));
}

// The list each repo had before there was one (<repo>.env), moved into it, whatever the repo is now, then deleted: one
// value under a name is one secret, different ones all kept until the user picks. Run by the hub's server as it
// starts; one cut off part way is finished by the next. Says { moved, differing (the names to pick) }.
export function moveIn() {
  const old = existsSync(dir()) ? readdirSync(dir()).filter((f) => f.endsWith(".env")).sort() : [];
  if (!old.length) return { moved: false, differing: [] };
  const differing = edit((list) => {
    for (const f of old) {
      const repo = f.slice(0, -".env".length);
      for (const [name, value] of parse(readFileSync(join(dir(), f), "utf8"))) {
        const s = list.get(name) ?? { value: "" };
        if (!list.has(name)) list.set(name, s);
        if (value === "") continue;
        const { value: held, from, differing, ...rest } = s;
        const all = differing ?? (held ? [{ repos: from ?? ["central"], value: held }] : []);
        const same = all.find((d) => d.value === value);
        const next = same ? all.map((d) => (d === same ? { ...d, repos: [...new Set([...d.repos, repo])] } : d)) : [...all, { repos: [repo], value }];
        list.set(name, next.length > 1 ? { ...rest, differing: next } : { ...rest, value, from: next[0].repos });
      }
    }
    for (const [name, { from, ...s }] of list) if (from) list.set(name, s);
    return [...list].filter(([, s]) => s.differing).map(([name]) => name);
  });
  for (const f of old) rmSync(join(dir(), f), { force: true });
  return { moved: true, differing };
}
