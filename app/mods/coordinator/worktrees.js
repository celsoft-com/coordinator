// Worktrees on the machines agents run on, as the mod finds and takes them on: those of the hub's repos with no
// space open (Repos lists them, to take on as slots or delete), and what a space's folder is (the panel's Take it on).
// A worktree is a fact of its machine, read there through Herdr, never kept on the hub.

import { run, spaces } from "herdr";
import { sh, sameMachine } from "./machine.js";
import { placeOf } from "./slots.js";
import { trackError } from "./shared.js";
import { createIssue, editIssue } from "./hub-issues.js";

// Every linked worktree of the repos in $1/repos (each org/repo): "org/repo<TAB>path<TAB>branch" (branch empty when
// detached). A repo's main checkout is never one.
const LIST = `d="$1"; case "$d" in "~"*) d="$HOME\${d#"~"}";; esac
cd "$d/repos" 2>/dev/null || exit 0
for r in */*/; do
  [ -e "$r.git" ] || continue
  git -C "$r" worktree list --porcelain 2>/dev/null | awk -v repo="\${r%/}" '
    /^worktree / { if (n >= 2) print repo "\\t" path "\\t" branch; n++; path = substr($0, 10); branch = "" }
    /^branch refs\\/heads\\// { branch = substr($0, 19) }
    END { if (n >= 2) print repo "\\t" path "\\t" branch }'
done`;

// The worktrees of the hub's repos (`repos`: org/repo) on each machine with no space open on them:
// [{ machine, repo, path, branch }].
export async function looseWorktrees(machines, development, repos) {
  const listed = new Set(repos);
  const found = await Promise.all(machines.map(async (machine) => {
    const r = await sh(machine, LIST, [development], { timeout: 30000 }).catch(() => null);
    if (!r || r.code !== 0) return [];
    return r.stdout.split("\n").filter(Boolean).map((l) => {
      const [repo, path, branch] = l.split("\t");
      return { machine, repo, path, branch: branch || null };
    });
  }));
  const open = spaces().map((s) => [s.machine ?? null, (placeOf(s) ?? "").replace(/\/$/, "")]);
  return found.flat().filter((w) => listed.has(w.repo) && !open.some(([m, f]) => sameMachine(m, w.machine) && f === w.path));
}

// What can't be taken on, said why; null when it can.
export function takeOnRefusal(w) {
  if (!w.branch) return `${w.path} has no branch checked out (a detached HEAD): check one out there first.`;
  const wrong = trackError(w.branch);
  return wrong ? `Its branch ${w.branch} can't be a track: ${wrong}` : null;
}

// Moves the worktree into the slot layout ($HOME/.herdr/worktrees/<repo>/<branch>), unless it's there already:
// prints where it is now.
const MOVE = `src="$1"; dest="$HOME/.herdr/worktrees/$2/$3"
[ "$src" = "$dest" ] && { echo "$dest"; exit 0; }
[ -e "$dest" ] && { echo "$dest is there already." >&2; exit 3; }
mkdir -p "$(dirname "$dest")" && git -C "$src" worktree move "$src" "$dest" && echo "$dest"`;

// A worktree taken on as its repo's slot on its branch's track: moved into the slot layout, its issue made for the
// track (or the repo brought onto it), and its space opened there with no agent until Resume. `issues`: the hub's
// State's issues.
export async function takeOn(hub, w, issues = {}) {
  const refused = takeOnRefusal(w);
  if (refused) throw new Error(refused);
  const name = w.repo.split("/").pop();
  const r = await sh(w.machine, MOVE, [w.path, name, w.branch], { timeout: 60000 });
  if (r.code !== 0) throw new Error(`couldn't move ${w.path} into place: ${r.stderr.trim()}`);
  const kept = issues[w.branch];
  if (!kept) await createIssue(hub, w.branch, { title: w.branch, repos: [name] });
  else if (!(kept.repos ?? []).includes(name)) await editIssue(hub, w.branch, { repos: [...(kept.repos ?? []), name] });
  run("space.new", { folder: r.stdout.trim(), machine: w.machine ?? "" });
  return `${name}@${w.branch}`;
}

// What deleting a worktree would lose: uncommitted files and commits on no remote. { dirty, unpushed, main }.
const STATE = `cd "$1" 2>/dev/null || { echo "gone"; exit 0; }
printf 'dirty\\t%s\\n' "$(git --no-optional-locks status --porcelain | wc -l | tr -d ' ')"
printf 'unpushed\\t%s\\n' "$(git log --oneline HEAD --not --remotes 2>/dev/null | wc -l | tr -d ' ')"
printf 'main\\t%s\\n' "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"`;
export async function worktreeState(w) {
  const r = await sh(w.machine, STATE, [w.path]);
  if (r.code !== 0) throw new Error(`couldn't look at ${w.path}: ${r.stderr.trim()}`);
  if (r.stdout.trim() === "gone") return { gone: true };
  const v = Object.fromEntries(r.stdout.split("\n").filter(Boolean).map((l) => l.split("\t")));
  return { dirty: Number(v.dirty), unpushed: Number(v.unpushed), main: v.main };
}

// The worktree and its branch deleted, forced over what the user was shown would be lost.
export async function deleteWorktree(w, state) {
  if (state.gone) return;
  const r = await sh(w.machine, 'git -C "$1" worktree remove --force "$2" && { [ -z "$3" ] || git -C "$1" branch -D "$3"; }', [state.main, w.path, w.branch ?? ""], { timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "git worktree remove failed.");
}

// What a space's folder is, read with git on its machine: { repo (the checkout's org/repo folder), path, branch,
// main (true for a repo's main checkout) }, or null when it isn't in a git repo under the development folder.
const WHAT = `cd "$1" 2>/dev/null || exit 0
top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
common=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
printf '%s\\t%s\\t%s\\t%s\\n' "$(basename "$(dirname "$common")")/$(basename "$common")" "$top" "$(git symbolic-ref -q --short HEAD)" "$([ "$top" = "$common" ] && echo main)"`;
export async function whatIs(machine, folder) {
  const r = await sh(machine, WHAT, [folder]);
  const line = r.code === 0 ? r.stdout.trim() : "";
  if (!line) return null;
  const [repo, path, branch, main] = line.split("\t");
  return { machine, repo, path, branch: branch || null, main: main === "main" };
}
