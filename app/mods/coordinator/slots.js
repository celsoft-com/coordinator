// Slots on a hub: starting an agent in a repo's slot on a track, resuming one,
// and removing one. A slot's worktree is made the way
// Herdr's own worktree mod makes it (~/.herdr/worktrees/<repo>/<track>, the
// branch checked out if it exists, else new from the checkout's HEAD), and its
// space opened there, so Herdr nests it under the repo's.

import { run, spaces, agents, panes } from "herdr";
import { sh, sameMachine } from "./machine.js";
import { slotOf } from "./shared.js";
import { agentArgv, installCoord, coordJson } from "./install.js";
import { ready } from "./check.js";
import { listRepos, cloneRepo } from "./repos.js";
import { reposOf } from "./hub-repos.js";
import { admit } from "./hub-throttle.js";

// Where a space is now, as Herdr's own Spaces list says: its first terminal's live folder, else where it was made
// (a space opened with + starts at home, folder empty, and is where its terminal went). `ps`: panes(), when read once.
export function placeOf(space, ps = panes()) {
  const tabs = new Set((space.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder;
}
export const slotOfSpace = (space, ps) => slotOf(placeOf(space, ps));

// The slot's worktree for repo $1 on track $2, made when it isn't there; prints its path. A branch that exists
// is checked out; a new one starts from the latest default branch on origin (fetched now), else from HEAD.
const WORKTREE = `repo="$1"; branch="$2"; path="$HOME/.herdr/worktrees/$(basename "$repo")/$branch"
[ -d "$path" ] && { echo "$path"; exit 0; }
mkdir -p "$(dirname "$path")" || exit 1
if git -C "$repo" show-ref --verify --quiet "refs/heads/$branch"; then git -C "$repo" worktree add -q "$path" "$branch" >&2
else
  git -C "$repo" fetch -q origin >&2 2>/dev/null
  base=$(git -C "$repo" symbolic-ref -q --short refs/remotes/origin/HEAD || echo HEAD)
  git -C "$repo" worktree add -q --no-track -b "$branch" "$path" "$base" >&2
fi && echo "$path"`;

// An agent in the slot of repo (org/repo under base) on track: its space opened, or a tab added to it when
// it has no agent; nothing when it already has one. Says which it did.
export async function startSlot(machine, base, repo, track) {
  await installCoord(machine);
  const name = repo.split("/").pop();
  const r = await sh(machine, WORKTREE, [`${base}/${repo}`, track], { timeout: 60000 });
  if (r.code !== 0) throw new Error(`couldn't make ${name}@${track}'s worktree: ${r.stderr.trim()}`);
  const folder = r.stdout.trim();
  const space = spaces().find((s) => sameMachine(s.machine, machine) && placeOf(s)?.replace(/\/$/, "") === folder);
  if (space && agents().some((a) => a.space === space.id)) return "running";
  if (space) {
    run("tab.new", { space: space.id, folder, argv: agentArgv(true) });
    return "resumed";
  }
  run("space.new", { folder, machine: machine ?? "", argv: agentArgv() });
  return "started";
}

export async function resume(space, slot) {
  await installCoord(space.machine);
  run("tab.new", { space: space.id, folder: space.folder, argv: agentArgv(true) });
}

// A slot's record on its machine: stage, landing (an open PR's link while it's watched), properties, badges.
export const slotRecord = (machine, slot) => coordJson(machine, ["slot", slot]).catch(() => null);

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
  const r = await sh(machine, 'git -C "$1" worktree remove $3 "$2"', [state.main, placeOf(space), state.dirty ? "--force" : ""], { timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "git worktree remove failed.");
}

// An agent in each of an issue's repos' slots on its track; says what happened in each.
export async function startIssue(machine, development, issue, { admitted = false } = {}) {
  if (issue.blocked?.length) throw new Error(`${issue.slug} waits on ${issue.blocked.join(", ")}: it starts once ${issue.blocked.length > 1 ? "they have" : "that has"} landed.`);
  await ready(machine, development);
  // Held while memory is short on the hub: it starts once it's clear (the panel runs it then).
  if (!admitted && (await admit(machine, { slot: issue.slug, issue: issue.slug, repos: issue.repos })).held)
    return `held: memory is short on ${machine ?? "this computer"}, so it starts once it's clear.`;
  if (!issue.repos.length) throw new Error("Pick the repos it touches first (Edit).");
  // The hub's list says which repo each name is; it's cloned where the work is, when it isn't yet.
  const listed = await reposOf(machine);
  let { base, repos: cloned } = await listRepos(machine, development);
  const said = [];
  for (const name of issue.repos) {
    const repo = listed.find((r) => r.split("/").pop() === name);
    if (!repo) throw new Error(`${name} isn't on the hub's list of repos: add it in Repos.`);
    if (!cloned.includes(repo)) {
      await cloneRepo(machine, development, repo);
      ({ base, repos: cloned } = await listRepos(machine, development));
    }
    said.push(`${name}: ${await startSlot(machine, base, repo, issue.slug)}`);
  }
  return said.join(", ");
}
