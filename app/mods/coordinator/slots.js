// Slots on the hub: the repos there, starting an agent in a repo's slot on a
// track, resuming one, and removing one. A slot's worktree is made the way
// Herdr's own worktree mod makes it (~/.herdr/worktrees/<repo>/<track>, the
// branch checked out if it exists, else new from the checkout's HEAD), and its
// space opened there, so Herdr nests it under the repo's.

import { exec, run, openOverlay, spaces, agents } from "herdr";
import { brief } from "./shared.js";
import { agentArgv, installCoord } from "./install.js";
import { ready } from "./check.js";

const EXPAND = `d="$1"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/\${d#"~/"}";; esac`;

// The repos folder's path, then each repo in it as org/repo.
const REPOS = `${EXPAND}
cd "$d/repos" 2>/dev/null || { echo "no repos folder in $d" >&2; exit 3; }
pwd
for r in */*/; do [ -e "$r.git" ] && echo "\${r%/}"; done`;

// The slot's worktree for repo $1 on track $2, made when it isn't there; prints its path.
const WORKTREE = `repo="$1"; branch="$2"; path="$HOME/.herdr/worktrees/$(basename "$repo")/$branch"
[ -d "$path" ] && { echo "$path"; exit 0; }
mkdir -p "$(dirname "$path")" || exit 1
if git -C "$repo" show-ref --verify --quiet "refs/heads/$branch"; then git -C "$repo" worktree add -q "$path" "$branch" >&2
else git -C "$repo" worktree add -q -b "$branch" "$path" HEAD >&2; fi && echo "$path"`;

// { base, repos: ["org/repo", ...] } on a machine, from its development folder.
export async function listRepos(machine, development) {
  const r = await exec("sh", ["-c", REPOS, "sh", development], { on: machine });
  if (r.code !== 0) throw new Error(`${r.stderr.trim()} (the development folder is in Settings)`);
  const [base, ...repos] = r.stdout.split("\n").filter(Boolean);
  return { base, repos };
}

const same = (a, b) => (a ?? null) === (b ?? null);

// An agent in the slot of repo (org/repo under base) on track: its space opened, or a tab added to it when
// it has no agent; nothing when it already has one. Says which it did.
export async function startSlot(machine, base, repo, track) {
  await installCoord(machine);
  const name = repo.split("/").pop();
  const r = await exec("sh", ["-c", WORKTREE, "sh", `${base}/${repo}`, track], { on: machine, timeout: 60000 });
  if (r.code !== 0) throw new Error(`couldn't make ${name}@${track}'s worktree: ${r.stderr.trim()}`);
  const folder = r.stdout.trim();
  const space = spaces().find((s) => same(s.machine, machine) && s.folder?.replace(/\/$/, "") === folder);
  if (space && agents().some((a) => a.space === space.id)) return "running";
  if (space) {
    run("tab.new", { space: space.id, folder, argv: agentArgv(brief(name, track), true) });
    return "resumed";
  }
  run("space.new", { folder, machine: machine ?? "", argv: agentArgv(brief(name, track)) });
  return "started";
}

export async function resume(space, slot) {
  await installCoord(space.machine);
  run("tab.new", { space: space.id, folder: space.folder, argv: agentArgv(brief(slot.repo, slot.track), true) });
}

// Herdr's own Remove worktree dialog: closes the space, deletes the checkout, keeps the branch.
export function remove(space) {
  openOverlay({ mod: "worktree", kind: "dialog", width: 520, props: { space: space.id, action: "remove" } });
}

// An agent in each of an issue's repos' slots on its track; says what happened in each.
export async function startIssue(machine, development, issue) {
  ready(machine);
  if (!issue.repos.length) throw new Error("Pick the repos it touches first (Edit).");
  const { base, repos } = await listRepos(machine, development);
  const said = [];
  for (const name of issue.repos) {
    const repo = repos.find((r) => r.split("/").pop() === name);
    if (!repo) throw new Error(`No repo ${name} in the development folder.`);
    said.push(`${name}: ${await startSlot(machine, base, repo, issue.slug)}`);
  }
  return said.join(", ");
}
