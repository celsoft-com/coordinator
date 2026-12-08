// On the hub: each repo's Repo Secrets, one env file per repo kept only here (never in State, the log, git or the
// mod), and the copies it gives each machine that runs a slot of the repo: sent as input only when the machine's
// fingerprint differs, taken back once no slot of the repo is on it. Names and states go anywhere; values only in.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseSlot } from "../shared/shared.js";
import { HUB } from "./issues.js";
import { hubState } from "./hub-log.js";
import { agentMachines, isSelf, selfName } from "./machines.js";
import { stepsOn } from "./steps.js";
import { lockedSync } from "./lock.js";
import { checkoutOf } from "./repo-settings.js";
import * as repoList from "./repo-list.js";
import { NAME, parse, format, fingerprint, writePrivate } from "./secrets.js";
import { Refusal } from "./refusal.js";

const dir = () => join(HUB, "secrets");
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

// Values set ({ NAME: value }) and names removed ({ NAME: null }), then given to the machines running its slots.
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
  return { ...view(repo), given: give(repo) };
}

// A name added, empty, unless the repo has it: { added, filled }.
export function add(repo, name) {
  if (!NAME.test(name ?? "")) throw new Refusal(`${name} isn't a name a shell takes (letters, digits and _).`, 2);
  const r = edit(repo, (values) => {
    if (values.has(name)) return { added: false, filled: values.get(name) !== "" };
    values.set(name, "");
    return { added: true, filled: false };
  });
  if (r.added) give(repo);
  return r;
}

// Which repos each machine should hold: those State has a slot of on it.
function wanted() {
  const out = {};
  for (const [slot, r] of Object.entries(hubState().slots ?? {})) {
    const s = parseSlot(slot);
    if (s && r?.machine) (out[r.machine] ??= new Set()).add(s.repo);
  }
  return out;
}

// One machine brought to what it should hold: each repo's file sent (input only) where its fingerprint there differs,
// each it holds but shouldn't taken off. { given: [repo], forgot: [repo] }.
export function sync(machine) {
  const want = wanted()[machine] ?? new Set();
  const steps = stepsOn(machine);
  const held = steps.secretsHeld({});
  const out = { given: [], forgot: [] };
  for (const repo of want) {
    if (!existsSync(fileOf(repo))) continue;
    const text = readFileSync(fileOf(repo), "utf8");
    if (held[repo] === fingerprint(text)) continue;
    steps.secretsReceive({ repo, text });
    out.given.push(repo);
  }
  for (const repo of Object.keys(held))
    if (!want.has(repo) || !existsSync(fileOf(repo))) {
      steps.secretsForget({ repo });
      out.forgot.push(repo);
    }
  return out;
}

// Every machine agents run on synced (`repo`: only those with a slot of it); { machine: { given, forgot } | { error } }.
export function give(repo = null) {
  const want = wanted();
  const out = {};
  for (const m of agentMachines()) {
    if (repo && !want[m]?.has(repo)) continue;
    try {
      out[m] = sync(m);
    } catch (e) {
      out[m] = { error: String(e?.message ?? e).trim().split("\n").pop() };
    }
  }
  return out;
}

// A machine's every copy taken off it, as it's switched off.
export function forgetOn(machine) {
  stepsOn(machine).secretsForget({});
}

// Once, as Repo Secrets came in: every .env.secrets left in the hub's repos' main checkouts and worktrees, here and on
// each machine agents run on, moved into the store, the newest file's non-empty value winning for each name and a value
// the store has already kept. Then each worktree's copy whose every value the store now holds is deleted; main
// checkouts' are left for the user. { done: false } once it has run.
const IMPORTED = () => join(dir(), ".imported");
export function importOld(development) {
  if (existsSync(IMPORTED())) return { done: false };
  const places = [null, ...agentMachines().filter((m) => !isSelf(m))];
  const found = [];
  const failed = [];
  for (const m of places) {
    try {
      for (const f of stepsOn(m).oldSecrets({ development })) if (repoList.byName(f.repo)) found.push({ ...f, machine: m ?? (selfName() || "the hub"), on: m });
    } catch (e) {
      failed.push({ machine: m, error: String(e?.message ?? e).trim().split("\n").pop() });
    }
  }
  if (failed.length) throw new Refusal(`Couldn't read the old .env.secrets on ${failed.map((f) => `${f.machine} (${f.error})`).join(", ")}; nothing was moved, and it's tried again at the hub's next start.`, 3);
  found.sort((a, b) => a.mtime - b.mtime);
  const repos = {};
  for (const f of found) {
    const r = (repos[f.repo] ??= { values: new Map(), seen: new Map() });
    for (const [n, v] of Object.entries(f.values)) {
      if (v === "") {
        if (!r.values.has(n)) r.values.set(n, "");
        continue;
      }
      r.values.set(n, v);
      (r.seen.get(n) ?? r.seen.set(n, new Set()).get(n)).add(v);
    }
  }
  const out = { repos: {}, left: [], dropped: 0 };
  for (const [repo, r] of Object.entries(repos)) {
    edit(repo, (values) => {
      for (const [n, v] of r.values) if (!values.has(n) || (values.get(n) === "" && v !== "")) values.set(n, v);
    });
    out.repos[repo] = { names: [...r.values.keys()], differed: [...r.seen].filter(([, s]) => s.size > 1).map(([n]) => n) };
  }
  const byPlace = new Map();
  for (const f of found) {
    const kept = read(f.repo);
    const lossless = Object.entries(f.values).every(([n, v]) => kept.has(n) && (v === "" || kept.get(n) === v));
    if (f.kind === "worktree" && lossless) (byPlace.get(f.on) ?? byPlace.set(f.on, []).get(f.on)).push(f.path);
    else out.left.push({ machine: f.machine, path: f.path });
  }
  for (const [m, paths] of byPlace) out.dropped += stepsOn(m).dropOldSecrets({ paths }).dropped;
  writePrivate(IMPORTED(), `${new Date().toISOString()}\n`);
  give();
  return { done: true, ...out };
}
