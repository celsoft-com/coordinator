// Repo Secrets on a machine: the env file format (written by the hub's store, read here), the copies the hub gives
// this machine (one per repo, kept only while it runs a slot of the repo), and a script run with them. A value
// arrives only as input and leaves only into a script's environment; names and states go anywhere.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Refusal } from "./refusal.js";

export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const REPO = /^[A-Za-z0-9._-]+$/;
// A value written bare when a shell reads it back unchanged; else single-quoted.
const BARE = /^[A-Za-z0-9_./:@%+=,-]*$/;
const quote = (v) => (BARE.test(v) ? v : `'${v.replaceAll("'", "'\\''")}'`);

// This machine's copies, one file per repo.
export const heldDir = () => join(homedir(), ".local/state/coordinator/secrets");

// Each NAME=value in an env file, as sh reads it: bare, 'single' or "double" quoted (several may join), an `export`
// before it, a `#` comment after it.
export function parse(text) {
  const out = new Map();
  let i = 0;
  const line = /[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)=/y;
  while (i < text.length) {
    line.lastIndex = i;
    const m = line.exec(text);
    if (!m) {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl + 1;
      continue;
    }
    i = line.lastIndex;
    let v = "";
    while (i < text.length && text[i] !== "\n") {
      const c = text[i];
      if (c === "'") {
        const end = text.indexOf("'", i + 1);
        v += text.slice(i + 1, end < 0 ? text.length : end);
        i = end < 0 ? text.length : end + 1;
      } else if (c === '"') {
        i++;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === "\\" && '"\\$`'.includes(text[i + 1])) i++;
          v += text[i++];
        }
        i++;
      } else if (c === "\\" && i + 1 < text.length) {
        v += text[i + 1];
        i += 2;
      } else if (c === " " || c === "\t") {
        break;
      } else {
        v += c;
        i++;
      }
    }
    const nl = text.indexOf("\n", i);
    i = nl < 0 ? text.length : nl + 1;
    out.set(m[1], v);
  }
  return out;
}

export const format = (values) => [...values].map(([n, v]) => `${n}=${quote(String(v))}\n`).join("");
export const fingerprint = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

// A file only its owner reads, in a folder only its owner opens, replaced whole.
export function writePrivate(file, text) {
  const dir = join(file, "..");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  writeFileSync(`${file}.coord`, text, { mode: 0o600 });
  chmodSync(`${file}.coord`, 0o600);
  renameSync(`${file}.coord`, file);
}

function repoOk(repo) {
  if (!REPO.test(repo ?? "")) throw new Refusal(`${repo} isn't a repo's name.`, 2);
  return repo;
}

// { repo: fingerprint } of the copies held here.
export function held() {
  const dir = heldDir();
  if (!existsSync(dir)) return {};
  return Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith(".env")).map((f) => [f.slice(0, -4), fingerprint(readFileSync(join(dir, f), "utf8"))]));
}

// The hub's copy of a repo's secrets (input only) kept here.
export function receive(repo, text) {
  writePrivate(join(heldDir(), `${repoOk(repo)}.env`), text);
  return { repo, fp: fingerprint(text) };
}

// A repo's copy (or every one) taken off this machine.
export function forget(repo) {
  if (repo === null) rmSync(heldDir(), { recursive: true, force: true });
  else rmSync(join(heldDir(), `${repoOk(repo)}.env`), { force: true });
  return { forgot: repo ?? "all" };
}

// The repo a folder is in, by its git origin's name, as the hub names repos.
function repoAt(cwd) {
  let url;
  try {
    url = execFileSync("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new Refusal("coord-secrets runs in a repo's checkout or worktree: this folder isn't one with an origin.", 2);
  }
  return url.replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).pop();
}

// This machine's copy of the secrets of the repo `cwd` is in.
export function fileFor(cwd) {
  const repo = repoAt(cwd);
  const file = join(heldDir(), `${repo}.env`);
  if (!existsSync(file)) throw new Refusal(`This machine holds no secrets of ${repo}: the hub gives them to each machine running a slot of it, once the user sets them in Coordinator (the repo's Configure, or a slot's Slot view, Secrets).`, 3);
  return file;
}

// Each name here and whether it has a value; never a value.
export const namesFor = (cwd) => [...parse(readFileSync(fileFor(cwd), "utf8"))].map(([name, v]) => ({ name, state: v === "" ? "empty" : "filled" }));

// `argv` run with the repo's secrets added to its environment; its exit status.
export function run(cwd, argv) {
  if (!argv.length) throw new Refusal("Name the command to run: coord-secrets run <command> [args...].", 2);
  const values = Object.fromEntries(parse(readFileSync(fileFor(cwd), "utf8")));
  const r = spawnSync(argv[0], argv.slice(1), { cwd, stdio: "inherit", env: { ...process.env, ...values } });
  if (r.error) throw new Refusal(`Couldn't run ${argv[0]}: ${r.error.code === "ENOENT" ? "it isn't on PATH" : r.error.message}.`, 127);
  return r.status ?? 1;
}
