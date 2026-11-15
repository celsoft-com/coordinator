// A checkout's .env.secrets, the one place that reads or writes it: its names and their states (filled, empty, or
// missing from it though its secrets.tmpl names them) go anywhere; a value is only ever written, never read back
// out. Every write is refused unless git ignores the file there. Run by Node, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Refusal } from "./refusal.js";

export const FILE = ".env.secrets";
const MANIFEST = "secrets.tmpl";
const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// A value written bare when `source` reads it back unchanged; else single-quoted.
const BARE = /^[A-Za-z0-9_./:@%+=,-]*$/;

const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").split("\n") : []);
const names = (file) => lines(file).map((l) => LINE.exec(l)).filter(Boolean).map((m) => [m[1], m[2].trim()]);
const quote = (v) => (BARE.test(v) ? v : `'${v.replaceAll("'", "'\\''")}'`);
const empty = (raw) => raw === "" || raw === "''" || raw === '""';

// Whether git ignores the file in that checkout, asked now.
export function ignored(dir) {
  try {
    execFileSync("git", ["check-ignore", "-q", FILE], { cwd: dir, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// { ignored, keys: [{ name, declared, state }] }: never a value.
export function view(dir) {
  const present = new Map(names(join(dir, FILE)));
  const declared = new Set(names(join(dir, MANIFEST)).map(([n]) => n));
  const state = (n) => (!present.has(n) ? "missing" : empty(present.get(n)) ? "empty" : "filled");
  const keys = [...declared].map((name) => ({ name, declared: true, state: state(name) }));
  for (const name of present.keys()) if (!declared.has(name)) keys.push({ name, declared: false, state: state(name) });
  return { ignored: ignored(dir), keys };
}

function refuseUnlessIgnored(dir) {
  if (!ignored(dir)) throw new Refusal(`git doesn't ignore ${FILE} in ${dir}, so nothing is written to it: add it to the repo's .gitignore first.`, 4);
}

function write(dir, text) {
  const file = join(dir, FILE);
  writeFileSync(`${file}.coord`, text, { mode: 0o600 });
  chmodSync(`${file}.coord`, 0o600);
  renameSync(`${file}.coord`, file);
}

// Each named value set: its last line replaced, or a line added; every other line kept as it was.
export function set(dir, values) {
  refuseUnlessIgnored(dir);
  for (const name of Object.keys(values)) if (!NAME.test(name)) throw new Refusal(`${name} isn't a name a shell takes (letters, digits and _).`, 2);
  const out = lines(join(dir, FILE));
  if (out.at(-1) === "") out.pop();
  for (const [name, value] of Object.entries(values)) {
    const at = out.findLastIndex((l) => LINE.exec(l)?.[1] === name);
    const line = `${name}=${quote(String(value))}`;
    if (at >= 0) out[at] = line;
    else out.push(line);
  }
  write(dir, `${out.join("\n")}\n`);
  return view(dir);
}

// A name added, empty, unless a line names it already; says whether it was added.
export function add(dir, name) {
  if (!NAME.test(name ?? "")) throw new Refusal(`${name} isn't a name a shell takes (letters, digits and _).`, 2);
  refuseUnlessIgnored(dir);
  if (names(join(dir, FILE)).some(([n]) => n === name)) return false;
  const text = existsSync(join(dir, FILE)) ? readFileSync(join(dir, FILE), "utf8") : "";
  write(dir, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${name}=\n`);
  return true;
}

// A worktree given the repo's secrets as the hub keeps them, when it has none and git ignores the file there.
export function give(worktree, text) {
  try {
    if (existsSync(join(worktree, FILE)) || !ignored(worktree)) return false;
    writeFileSync(join(worktree, FILE), text, { mode: 0o600 });
    chmodSync(join(worktree, FILE), 0o600);
    return true;
  } catch {
    return false;
  }
}

// A new worktree starts with the main checkout's file, when it has none and git ignores it there; never a reason
// for an agent's start to fail.
export function seed(worktree, checkout) {
  try {
    if (existsSync(join(worktree, FILE)) || !existsSync(join(checkout, FILE)) || !ignored(worktree)) return false;
    copyFileSync(join(checkout, FILE), join(worktree, FILE));
    chmodSync(join(worktree, FILE), 0o600);
    return true;
  } catch {
    return false;
  }
}
