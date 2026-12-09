// A repo's scripts, run on a slot's machine: its landing scripts and its managed scripts (hub/feature-scripts.js). A
// path in the repo, run with Node when it's .mjs or .js and as a program otherwise, told what it runs for (COORD_SLOT,
// COORD_ISSUE, COORD_REPO, COORD_PHASE), and stopped after 30 minutes. The repo's secrets reach it only as input from
// the hub, put only into its own environment, and only while the file hashes to what the user approved; its output
// then has each value replaced by its name. Run by Node, never loaded by the mod.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { Refusal } from "./refusal.js";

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

// { ok, status, output (its last `lines` lines) } of a script at `path` (in `root`, the repo), run in `cwd` with `args`.
// `issue`: the issue the slot works on, or none. `secret`: { path, hash, values } from the hub, added to its
// environment only when it names this path and the file hashes to `hash`; `require`: refused ({ changed }) instead of
// running without them when it doesn't.
export function runScript({ path, root, cwd, slot, phase, issue = null, args = [], secret = null, require = false, lines = 40 }) {
  const full = join(root, path);
  if (!existsSync(full)) return { ok: false, output: `There's no ${path} in the repo.` };
  const hash = hashOf(readFileSync(full));
  const values = secret && secret.path === path && secret.hash === hash ? secret.values ?? {} : null;
  if (require && !values) return { changed: readForReview(full, path) };
  const [repo] = slot.split("@");
  const node = /\.(mjs|js)$/.test(path);
  const r = spawnSync(node ? process.execPath : full, node ? [full, ...args] : args, {
    cwd,
    encoding: "utf8",
    timeout: LIMIT_MS,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...(values ?? {}), COORD_SLOT: slot, COORD_ISSUE: issue ?? "", COORD_REPO: repo, COORD_PHASE: phase },
  });
  const output = mask(`${r.stdout ?? ""}${r.stderr ?? ""}`, values).trim().split("\n").slice(-lines).join("\n");
  if (r.error) return { ok: false, status: null, output: `${r.error.code === "ETIMEDOUT" ? "It ran past 30 minutes" : mask(r.error.message, values)}\n${output}`.trim() };
  return { ok: r.status === 0, status: r.status, output };
}
