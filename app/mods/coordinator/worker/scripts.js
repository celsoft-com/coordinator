// Scripts run on a slot's machine: a repo's landing scripts and the managed scripts (hub/feature-scripts.js), each
// told what it runs for (COORD_SLOT, COORD_ISSUE, COORD_REPO, COORD_PHASE) and stopped after 30 minutes. A landing
// script is a path in the repo, run with Node when it's .mjs or .js and as a program otherwise, given the repo's
// secrets only while the file hashes to what the user approved. A managed script is the exact content the user
// approved, written into a private folder of its own for the run and removed after, never a file of a checkout. The
// secrets reach either only as input from the hub, put only into its own environment, and its output has each value
// replaced by its name. Run by Node, never loaded by the mod.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { STATE } from "./folders.js";
import { Refusal } from "./refusal.js";
import { kindOf } from "../shared/feature-scripts.js";

const LIMIT_MS = 30 * 60_000;
// What a script's content may weigh to be reviewed.
export const CONTENT_MAX = 256 * 1024;

// The file `path` names in `root`, refused when it leaves it.
export function inRepo(root, path) {
  const full = resolve(root, path ?? "");
  const rel = relative(root, full);
  if (!path || rel.startsWith("..") || rel === "" || resolve(root, rel) !== full) throw new Refusal(`${path} isn't a file's path in the repo.`, 2);
  return full;
}

export const hashOf = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Every value in `text` replaced by its name, the longest first, so one holding another is never half-shown.
export function mask(text, values) {
  let out = text;
  for (const [name, v] of Object.entries(values ?? {}).filter(([, v]) => v).sort((a, b) => b[1].length - a[1].length)) out = out.split(v).join(`[${name}]`);
  return out;
}

// The file's content and its hash, for the user's review: refused when it's missing, too big, or not text.
export function readForReview(full, path) {
  if (!existsSync(full)) throw new Refusal(`There's no ${path} in the repo.`, 2);
  const bytes = readFileSync(full);
  if (bytes.length > CONTENT_MAX) throw new Refusal(`${path} is over ${CONTENT_MAX / 1024} KB: a managed script is one the user can read through.`, 2);
  const content = bytes.toString("utf8");
  if (!Buffer.from(content, "utf8").equals(bytes)) throw new Refusal(`${path} isn't text.`, 2);
  return { content, hash: hashOf(bytes) };
}

// { ok, status, output (its last `lines` lines, else whole) } of a process, its output masked with `values`.
function spawned(cmd, args, { cwd, env, values, lines = Infinity }) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: LIMIT_MS, maxBuffer: 64 * 1024 * 1024, env });
  const output = mask(`${r.stdout ?? ""}${r.stderr ?? ""}`, values).trim().split("\n").slice(-lines).join("\n");
  if (r.error) return { ok: false, status: null, output: `${r.error.code === "ETIMEDOUT" ? "It ran past 30 minutes" : mask(r.error.message, values)}\n${output}`.trim() };
  return { ok: r.status === 0, status: r.status, output };
}

const told = ({ slot, issue, phase }) => ({ COORD_SLOT: slot, COORD_ISSUE: issue ?? "", COORD_REPO: slot.split("@")[0], COORD_PHASE: phase });

// A landing script at `path` (in `root`, the repo), run in `cwd` with `args`. `issue`: the issue the slot works on, or
// none. `secret`: { path, hash, values } from the hub, added to its environment only when it names this path and the
// file hashes to `hash`.
export function runScript({ path, root, cwd, slot, phase, issue = null, args = [], secret = null, lines = 40 }) {
  const full = join(root, path);
  if (!existsSync(full)) return { ok: false, output: `There's no ${path} in the repo.` };
  const values = secret && secret.path === path && secret.hash === hashOf(readFileSync(full)) ? secret.values ?? {} : null;
  const node = /\.(mjs|js)$/.test(path);
  return spawned(node ? process.execPath : full, node ? [full, ...args] : args, { cwd, env: { ...process.env, ...(values ?? {}), ...told({ slot, issue, phase }) }, values, lines });
}

// Where a managed script's output too long to answer in a message is kept whole on the slot's machine, for its agent
// to read with its own tools; each kept a week.
export const outputDir = () => join(STATE(), "script-output");
const KEPT_MS = 7 * 24 * 60 * 60_000;

// `run`'s output kept whole in a file of its own (600, in a 700 folder), older ones pruned: { ...run, output: null, file }.
function kept(run, slot, path) {
  const dir = outputDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const f of readdirSync(dir)) if (Date.now() - statSync(join(dir, f)).mtimeMs > KEPT_MS) rmSync(join(dir, f), { force: true });
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${slot.replace(/[^\w.-]+/g, "_")}-${basename(path).replace(/[^\w.-]+/g, "_")}.txt`);
  writeFileSync(file, `${run.output}\n`, { mode: 0o600 });
  return { ...run, output: null, characters: run.output.length, file };
}

// A managed script run as the exact `content` the user approved (refused unless it hashes to `hash`), with `values` (the
// calling slot's repo's secrets) in its environment alone, in a private folder made for the run and removed after,
// `unset`: the names it uses that the calling repo lacks, kept out of its environment even when this machine's has
// them. The file is named as at `path`: a Node script with this Node, a uv script with `uv run --script` (no uv
// config read), a shell script by its #! line, else sh. Its output is answered whole; with `keep` (a number of
// characters), output longer than that is kept whole in a file instead (`kept`), answered as `file`.
export function runContent({ path, content, hash, values = {}, unset = [], args = [], slot, issue = null, keep = null }) {
  if (hashOf(Buffer.from(content ?? "", "utf8")) !== hash) throw new Refusal("The script's content isn't what was approved.", 3);
  const { kind, why } = kindOf(path, content);
  if (!kind) throw new Refusal(why, 3);
  const dir = mkdtempSync(join(tmpdir(), "coord-script-"));
  try {
    const file = join(dir, basename(path));
    writeFileSync(file, content, { mode: 0o700 });
    const [cmd, first] = kind === "node" ? [process.execPath, [file]] : kind === "uv" ? ["uv", ["run", "--no-config", "--script", file]] : content.startsWith("#!") ? [file, []] : ["sh", [file]];
    const env = { ...process.env, ...values, ...told({ slot, issue, phase: "script" }) };
    for (const n of unset) delete env[n];
    const run = spawned(cmd, [...first, ...args], { cwd: dir, env, values });
    return keep !== null && run.output.length > keep ? kept(run, slot, path) : run;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
