// A repo's landing scripts, run on its hub: a path in the repo, run with Node when it's .mjs or .js and as a
// program otherwise, from the folder given, told what's landing (COORD_SLOT, COORD_ISSUE, COORD_REPO, COORD_PHASE),
// and stopped after 30 minutes. Run by Node, never loaded by the mod.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const LIMIT_MS = 30 * 60_000;

// { ok, output (its last 40 lines) } of a script at `path` (in `root`, the repo), run in `cwd`.
// `issue`: the issue the slot lands for (its record's, from the hub), or none.
export function runScript({ path, root, cwd, slot, phase, issue = null }) {
  const full = join(root, path);
  if (!existsSync(full)) return { ok: false, output: `There's no ${path} in the repo.` };
  const [repo] = slot.split("@");
  const node = /\.(mjs|js)$/.test(path);
  const r = spawnSync(node ? process.execPath : full, node ? [full] : [], {
    cwd,
    encoding: "utf8",
    timeout: LIMIT_MS,
    env: { ...process.env, COORD_SLOT: slot, COORD_ISSUE: issue ?? "", COORD_REPO: repo, COORD_PHASE: phase },
  });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-40).join("\n");
  if (r.error) return { ok: false, output: `${r.error.code === "ETIMEDOUT" ? "It ran past 30 minutes" : r.error.message}\n${output}`.trim() };
  return { ok: r.status === 0, output };
}
