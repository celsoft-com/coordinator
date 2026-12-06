// Worktrees on the machines agents run on, as the mod shows and asks for them: those of the hub's repos with no space
// open (Repos lists them, to take on as slots or delete), and what a space's folder is (the panel's Take it on). The
// hub reads each machine's worktrees into its State (`worktrees`, by machine, so a machine switched off or a repo
// taken off the list takes its worktrees with it) and does every action there; the mod only asks.

import { spaces } from "herdr";
import { sameMachine } from "./machine.js";
import { placeOf, agentMachines } from "./slots.js";
import { groupError } from "./shared/shared.js";
import { coordJson } from "./install.js";
import { hubState } from "./hub-state.js";

// The hub asked to read every machine's worktrees again now; they come back in State.
export const readWorktrees = () => coordJson(["worktrees", "read"], { timeout: 120000 });

// The worktrees of the hub's repos (`repos`: org/repo) with no space open on them, on the machines agents run on now,
// as State has them: [{ machine, repo, path, branch }].
export function looseWorktrees(hub, repos, state = hubState()) {
  const kept = state?.worktrees ?? {};
  const listed = new Set(repos ?? []);
  const open = spaces().map((s) => [s.machine ?? null, (placeOf(s) ?? "").replace(/\/$/, "")]);
  return agentMachines(hub).flatMap((m) => (kept[m] ?? []).map((w) => ({ machine: m, ...w })))
    .filter((w) => listed.has(w.repo) && !open.some(([m, f]) => sameMachine(m, w.machine) && f === w.path));
}

// What can't be taken on into `group` (default: one named for its branch), said why; null when it can.
export function takeOnRefusal(w, group = w.branch) {
  if (!w.branch) return `${w.path} has no branch checked out (a detached HEAD): check one out there first.`;
  const wrong = groupError(group);
  return wrong ? (group === w.branch ? `Name its group: its branch ${w.branch} can't name one (${wrong})` : wrong) : null;
}

// A worktree taken on by the hub as its repo's slot in `group` (made when there's none), on the branch it's on (moved
// into the slot layout, its space opened with no agent until Resume). Its slot.
export async function takeOn(w, group = w.branch) {
  const refused = takeOnRefusal(w, group);
  if (refused) throw new Error(refused);
  return (await coordJson(["worktree", "take", w.path, "--on", w.machine ?? "", "--group", group], { timeout: 120000 })).slot;
}

// What deleting a worktree would lose, read by the hub: { gone } or { dirty, unpushed, main, path }.
export const worktreeState = (w) => coordJson(["worktree", "state", w.path, "--on", w.machine ?? ""]);

// The worktree deleted by the hub, over what the user was shown would be lost (`state`), and its branch with it
// unless `branch` is false.
export const deleteWorktree = (w, state, { branch = true } = {}) =>
  coordJson(["worktree", "delete", w.path, "--on", w.machine ?? "", "--shown", JSON.stringify(state), ...(branch ? [] : ["--keep-branch"])], { timeout: 600000 });

// What a space's folder is, read by the hub on its machine: { machine, repo, path, branch, main }, or null when it
// isn't in a git repo the hub reaches.
export async function whatIs(machine, folder) {
  const r = await coordJson(["worktree", "what", folder, "--on", machine ?? ""]);
  return r ? { machine, ...r } : null;
}
