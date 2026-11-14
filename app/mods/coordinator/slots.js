// Slots, as the mod starts them: an agent in a repo's slot on a track, on the machine the user picks (the hub
// prepares it there), resuming one on its own machine, and removing one. A slot's worktree is made the way
// Herdr's own worktree mod makes it (~/.herdr/worktrees/<repo>/<track>, the branch checked out if it exists,
// else new from origin's default branch), and its space opened there, so Herdr nests it under the repo's.

import { run, spaces, agents, panes } from "herdr";
import { hubOf, hub as chosenHub } from "./store.js";
import { writeHubSettings } from "./hub.js";
import { sh, sameMachine } from "./machine.js";
import { slotOf } from "./shared.js";
import { agentArgv, installCoord, coordJson } from "./install.js";
import { ready } from "./check.js";
import { listRepos, cloneRepo } from "./repos.js";
import { reposOf } from "./hub-repos.js";
import { admit } from "./hub-throttle.js";
import { hubState } from "./hub-state.js";

// Where a space is now, as Herdr's own Spaces list says: its first terminal's live folder, else where it was made
// (a space opened with + starts at home, folder empty, and is where its terminal went). `ps`: panes(), when read once.
export function placeOf(space, ps = panes()) {
  const tabs = new Set((space.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder;
}
export const slotOfSpace = (space, ps) => slotOf(placeOf(space, ps));

// Whether the slot repo@track has its agent running on `machine`: a space of the slot's there, with an agent in it.
export function agentRunning(machine, repo, track) {
  const ps = panes();
  return spaces().some((s) => {
    if (!sameMachine(s.machine ?? null, machine)) return false;
    const slot = slotOfSpace(s, ps);
    return slot?.repo === repo && slot.track === track && agents().some((a) => a.space === s.id);
  });
}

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

// The hub's settings as its State has them, else as the hub last said (before this copy has State).
const settingsOf = (hub) => ({ ...(hub ?? {}), ...(hubState()?.hub ?? {}) });

// The machines agents run on (switched on in Settings, Hub, Machines), and the one a start presets: the last
// picked, else the first. The hub itself is never a choice.
export const agentMachines = (hub) => settingsOf(hub).machines ?? [];
export const presetMachine = (hub) => {
  const all = agentMachines(hub);
  const last = settingsOf(hub).last_machine;
  return all.includes(last) ? last : all[0] ?? null;
};

// The hub prepares the slot on its machine (start.js: its launch file, token, secrets, kept messages), then the
// slot's space is opened there: only Herdr's app makes spaces, so the hub never starts the agent itself.
// Answers the slot's worktree on its machine, as the machine names it.
// `task`: the user's first task for its agent, which starts with it.
async function prepare(hub, on, repo, track, task = "") {
  return coordJson(hub, ["slot", "prepare", `${repo.split("/").pop()}@${track}`, "--repo", repo, "--on", on, ...(task ? ["--task"] : [])], { timeout: 180000, ...(task ? { input: task } : {}) });
}

// An agent in the slot of repo (org/repo under base) on track, on machine `on`: its space opened, or a tab added
// to it when it has no agent; nothing when it already has one. A slot started before carries its last conversation
// on (a fresh one when there's none). Says which it did.
export async function startSlot(on, base, repo, track, hub, task = "") {
  await installCoord(on);
  const name = repo.split("/").pop();
  const before = Boolean(hubState()?.slots?.[`${name}@${track}`]?.machine);
  const r = await sh(on, WORKTREE, [`${base}/${repo}`, track], { timeout: 60000 });
  if (r.code !== 0) throw new Error(`couldn't make ${name}@${track}'s worktree on ${on}: ${r.stderr.trim()}`);
  const folder = r.stdout.trim();
  const space = spaces().find((s) => sameMachine(s.machine, on) && placeOf(s)?.replace(/\/$/, "") === folder);
  if (space && agents().some((a) => a.space === space.id)) return "running";
  await prepare(hub, on, repo, track, task);
  if (space) {
    run("tab.new", { space: space.id, folder, argv: agentArgv(true) });
    return "resumed";
  }
  run("space.new", { folder, machine: on ?? "", argv: agentArgv(before) });
  return before ? `resumed on ${on}` : `started on ${on}`;
}

// A slot's agent brought back in its space, on the space's machine, prepared afresh by the hub.
export async function resume(space, slot, hub = chosenHub()?.machine ?? null) {
  await installCoord(space.machine);
  const repo = (await reposOf(hub)).find((r) => r.split("/").pop() === slot.repo);
  if (!repo) throw new Error(`${slot.repo} isn't on the hub's list of repos: add it in Repos.`);
  // In the slot's worktree, as its machine names it: a space opened with + is at home.
  const { folder } = await prepare(hub, space.machine, repo, slot.track);
  run("tab.new", { space: space.id, folder, argv: agentArgv(true) });
}

// A Claude started in a slot's space outside Coordinator (`agent`, as Herdr lists it), taken on: the hub prepares
// the slot on its machine as for any start, then the same conversation carries on in a new tab as the slot's agent,
// with everything one started here gets (the bus, its profiles' skills and setup), and its old tab closes (the new
// one waits for it).
export async function adopt(space, slot, agent, hub = chosenHub()?.machine ?? null) {
  await installCoord(space.machine);
  const repo = (await reposOf(hub)).find((r) => r.split("/").pop() === slot.repo);
  if (!repo) throw new Error(`${slot.repo} isn't on the hub's list of repos: add it in Repos.`);
  const { session, folder } = await coordJson(hub, ["adopt", agent.address.split("/").pop(), "--slot", `${slot.repo}@${slot.track}`, "--repo", repo, "--on", space.machine], { timeout: 180000 });
  // In the slot's worktree on its machine, as the machine says: a space opened with + is at home.
  run("tab.new", { space: space.id, folder, argv: agentArgv(true, session) });
  run("tab.close", { id: agent.tab });
}

// What removing a slot's worktree ($1) would lose: uncommitted files, commits on no remote, commits not landed
// (not on origin's default branch, else on no remote), and its repo's main checkout (which git removes it from).
// One "name<TAB>value" line each.
const SLOT_STATE = `cd "$1" 2>/dev/null || { echo "gone"; exit 0; }
printf 'dirty\\t%s\\n' "$(git --no-optional-locks status --porcelain | wc -l | tr -d ' ')"
printf 'unpushed\\t%s\\n' "$(git log --oneline HEAD --not --remotes 2>/dev/null | wc -l | tr -d ' ')"
base="$(git rev-parse -q --verify refs/remotes/origin/HEAD >/dev/null && echo refs/remotes/origin/HEAD || echo --remotes)"
printf 'unlanded\\t%s\\n' "$(git log --oneline HEAD --not $base 2>/dev/null | wc -l | tr -d ' ')"
printf 'main\\t%s\\n' "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"`;

// { gone } or { dirty, unpushed, unlanded, main } for a slot's worktree.
export async function slotState(machine, folder) {
  const r = await sh(machine, SLOT_STATE, [folder]);
  if (r.code !== 0) throw new Error(`couldn't look at ${folder}: ${r.stderr.trim()}`);
  if (r.stdout.trim() === "gone") return { gone: true };
  const v = Object.fromEntries(r.stdout.split("\n").filter(Boolean).map((l) => l.split("\t")));
  return { dirty: Number(v.dirty), unpushed: Number(v.unpushed), unlanded: Number(v.unlanded), main: v.main };
}

// Removes a slot as Herdr's worktree mod does: its space closed first, then its worktree (forced over
// uncommitted files, which the person was shown). Its branch stays.
export async function removeSlot(machine, space, state) {
  run("space.close", { id: space.id, confirmed: true });
  if (state.gone) return;
  const r = await sh(machine, 'git -C "$1" worktree remove $3 "$2"', [state.main, placeOf(space), state.dirty ? "--force" : ""], { timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "git worktree remove failed.");
}

// An agent in each of an issue's repos' slots on its track, on machine `on` (picked by the user, kept as the hub's
// last pick; else the preset); says what happened in each. `hubMachine`: the hub, which keeps the list of repos
// and prepares each slot.
export async function startIssue(hubMachine, development, issue, { admitted = false, on: picked = null, task = "" } = {}) {
  if (issue.blocked?.length) throw new Error(`${issue.slug} waits on ${issue.blocked.join(", ")}: it starts once ${issue.blocked.length > 1 ? "they have" : "that has"} landed.`);
  const hub = hubOf(hubMachine);
  const on = picked ?? presetMachine(hub);
  if (!on) throw new Error("No machine runs agents yet: switch one on in Settings, Hub, Machines.");
  if (!agentMachines(hub).includes(on)) throw new Error(`${on} doesn't run agents: switch it on in Settings, Hub, Machines.`);
  if (picked && picked !== settingsOf(hub).last_machine) await writeHubSettings(hubMachine, { last_machine: picked });
  await ready(on, development);
  // Held while memory is short on the machine it's going to: it starts there once it's clear (the panel runs it then).
  if (!admitted && (await admit(hubMachine, { slot: issue.slug, issue: issue.slug, repos: issue.repos, on })).held)
    return `held: memory is short on ${on}, so it starts there once it's clear.`;
  if (!issue.repos.length) throw new Error("Pick the repos it touches first (Edit).");
  // The hub's list says which repo each name is; it's cloned on the machine, when it isn't there yet.
  const listed = await reposOf(hubMachine);
  let { base, repos: cloned } = await listRepos(on, development);
  const said = [];
  for (const name of issue.repos) {
    const repo = listed.find((r) => r.split("/").pop() === name);
    if (!repo) throw new Error(`${name} isn't on the hub's list of repos: add it in Repos.`);
    if (!cloned.includes(repo)) {
      await cloneRepo(on, development, repo);
      ({ base, repos: cloned } = await listRepos(on, development));
    }
    said.push(`${name}: ${await startSlot(on, base, repo, issue.slug, hubMachine, task)}`);
  }
  return said.join(", ");
}
