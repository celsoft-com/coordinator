// What the panel does to a slot: resume its agent, or remove it once its work
// is done (its worktree and branch, then its space). Git refuses what would lose
// work: uncommitted or untracked files, or commits the default branch lacks.

import { exec, run } from "herdr";
import { brief } from "./shared.js";
import { agentArgv, installCoord } from "./install.js";

// Removes the worktree $1 and its branch $2. $3 = 1 when the slot landed, which a squash merge
// leaves unmerged as git sees it; otherwise the branch must be in the default branch already.
const REMOVE = `set -e
wt="$1"; br="$2"; landed="$3"
checkout="$(dirname "$(git -C "$wt" rev-parse --path-format=absolute --git-common-dir)")"
git -C "$checkout" fetch -q origin 2>/dev/null || true
base="$(git -C "$checkout" symbolic-ref -q --short refs/remotes/origin/HEAD || echo origin/main)"
if [ "$landed" != 1 ] && [ -n "$(git -C "$wt" rev-list "$base..$br")" ]; then echo "$br has commits $base lacks; land them or remove it by hand." >&2; exit 4; fi
git -C "$checkout" worktree remove "$wt"
git -C "$checkout" branch -D "$br" >/dev/null`;

export async function resume(space, slot) {
  await installCoord(space.machine);
  run("tab.new", { space: space.id, folder: space.folder, argv: agentArgv(brief(slot.repo, slot.track), true) });
}

export async function remove(space, slot, landed) {
  const r = await exec("sh", ["-c", REMOVE, "sh", space.folder, slot.track, landed ? "1" : "0"], { on: space.machine, timeout: 60000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "git refused to remove it");
  run("space.close", { id: space.id });
}
