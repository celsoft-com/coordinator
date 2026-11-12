// Slots on the hub: the repos there, starting an agent in a repo's slot on a
// track, resuming one, and removing one. A slot's worktree is made the way
// Herdr's own worktree mod makes it (~/.herdr/worktrees/<repo>/<track>, the
// branch checked out if it exists, else new from the checkout's HEAD), and its
// space opened there, so Herdr nests it under the repo's.

import { run, openOverlay, spaces, agents } from "herdr";
import { sh } from "./machine.js";
import { brief } from "./shared.js";
import { agentArgv, installCoord } from "./install.js";
import { ready } from "./check.js";

const EXPAND = `d="$1"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/\${d#"~/"}";; esac`;

// The repos folder's path, then each repo in it as org/repo.
const REPOS = `${EXPAND}
echo "$d/repos"
cd "$d/repos" 2>/dev/null || exit 0
for r in */*/; do [ -e "$r.git" ] && echo "\${r%/}"; done`;

// Clones $2 (org/repo) into the repos folder of development folder $1, made as needed: with gh when it's
// there (its login reaches private repos), else git over HTTPS.
const CLONE = `${EXPAND}
to="$d/repos/$2"
[ -e "$to/.git" ] && exit 0
mkdir -p "$(dirname "$to")" || exit 1
if command -v gh >/dev/null 2>&1; then gh repo clone "$2" "$to" -- -q
else GIT_TERMINAL_PROMPT=0 git clone -q "https://github.com/$2.git" "$to"; fi`;

// The slot's worktree for repo $1 on track $2, made when it isn't there; prints its path.
const WORKTREE = `repo="$1"; branch="$2"; path="$HOME/.herdr/worktrees/$(basename "$repo")/$branch"
[ -d "$path" ] && { echo "$path"; exit 0; }
mkdir -p "$(dirname "$path")" || exit 1
if git -C "$repo" show-ref --verify --quiet "refs/heads/$branch"; then git -C "$repo" worktree add -q "$path" "$branch" >&2
else git -C "$repo" worktree add -q -b "$branch" "$path" HEAD >&2; fi && echo "$path"`;

// { base, repos: ["org/repo", ...] } on a machine, from its development folder's repos/ (none yet: empty).
export async function listRepos(machine, development) {
  const r = await sh(machine, REPOS, [development]);
  if (r.code !== 0) throw new Error(`couldn't list repos in ${development}: ${r.stderr.trim()}`);
  const [base, ...repos] = r.stdout.split("\n").filter(Boolean);
  return { base, repos };
}

// "org/repo" from what was typed: org/repo, or a GitHub URL (https or ssh); else null.
export function repoName(text) {
  const t = (text ?? "").trim().replace(/\.git$/, "").replace(/\/$/, "");
  const m = t.match(/^(?:https?:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

// Clones org/repo onto a machine, into <development>/repos/<org>/<repo>.
export async function cloneRepo(machine, development, repo) {
  const r = await sh(machine, CLONE, [development, repo], { timeout: 300000 });
  if (r.code !== 0) throw new Error(`couldn't clone ${repo}: ${r.stderr.trim() || `exit ${r.code}`}${/auth|login|credential|username|403|404|not found/i.test(r.stderr) ? ". Check the name; if it's private, log gh in there (gh auth login)." : ""}`);
}

const same = (a, b) => (a ?? null) === (b ?? null);

// An agent in the slot of repo (org/repo under base) on track: its space opened, or a tab added to it when
// it has no agent; nothing when it already has one. Says which it did.
export async function startSlot(machine, base, repo, track) {
  await installCoord(machine);
  const name = repo.split("/").pop();
  const r = await sh(machine, WORKTREE, [`${base}/${repo}`, track], { timeout: 60000 });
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

// Coordinator's Remove slot dialog (remove-dialog.js).
export function remove(space) {
  openOverlay({ mod: "coordinator", kind: "dialog", width: 540, height: 360, props: { dialog: "remove", space: space.id } });
}

// What removing a slot's worktree ($1) would lose: uncommitted files, commits on no remote, and its repo's
// main checkout (which git removes it from). One "name<TAB>value" line each.
const SLOT_STATE = `cd "$1" 2>/dev/null || { echo "gone"; exit 0; }
printf 'dirty\\t%s\\n' "$(git --no-optional-locks status --porcelain | wc -l | tr -d ' ')"
printf 'unpushed\\t%s\\n' "$(git log --oneline HEAD --not --remotes 2>/dev/null | wc -l | tr -d ' ')"
printf 'main\\t%s\\n' "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"`;

// { gone } or { dirty, unpushed, main } for a slot's worktree.
export async function slotState(machine, folder) {
  const r = await sh(machine, SLOT_STATE, [folder]);
  if (r.code !== 0) throw new Error(`couldn't look at ${folder}: ${r.stderr.trim()}`);
  if (r.stdout.trim() === "gone") return { gone: true };
  const v = Object.fromEntries(r.stdout.split("\n").filter(Boolean).map((l) => l.split("\t")));
  return { dirty: Number(v.dirty), unpushed: Number(v.unpushed), main: v.main };
}

// Removes a slot as Herdr's worktree mod does: its space closed first, then its worktree (forced over
// uncommitted files, which the person was shown). Its branch stays.
export async function removeSlot(machine, space, state) {
  run("space.close", { id: space.id, confirmed: true });
  if (state.gone) return;
  const r = await sh(machine, 'git -C "$1" worktree remove $3 "$2"', [state.main, space.folder, state.dirty ? "--force" : ""], { timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "git worktree remove failed.");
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
