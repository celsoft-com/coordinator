// Removing a machine agents run on, or a repo from the hub's list: what's tied to it outside the hub's State (its
// slots' worktrees and the hub's repos' other worktrees on the machines) is read by the hub first, so what can't
// simply go is decided before anything changes. Refused while one of its slots has its agent running; otherwise each
// worktree is shown with what removing it would lose, and the user removes them (branches kept) or leaves them. Then
// the hub removes it as decided (its slots' spaces closed, the worktrees shown removed, a machine's key taken off),
// and its State takes out everything naming it at once (schema.js).

import { coordJson } from "./install.js";

const short = (r) => r.split("/").pop();

// What a removal reaches ({ machine } or { repo: its short name }), read by the hub: { live: [slot], unreachable:
// [machine], slots: [{ slot, machine, path, state }], worktrees: [{ machine, repo, path, branch, state }] }.
export const whatsTied = (hub, scope) =>
  coordJson(hub.machine, "machine" in scope ? ["machine", "tied", scope.machine] : ["repos", "tied", scope.repo], { timeout: 300000 });

// Each worktree found, with what removing it would lose; then each machine whose worktrees couldn't be read.
export function worktreeLines(found) {
  const lost = (st) => [st.dirty ? `${st.dirty} uncommitted file${st.dirty > 1 ? "s" : ""}` : null, st.unpushed ? `${st.unpushed} commit${st.unpushed > 1 ? "s" : ""} on no remote` : null].filter(Boolean).join(", ") || "nothing unsaved";
  return [
    ...found.slots.map((s) => `${s.slot} on ${s.machine}: ${lost(s.state)}`),
    ...found.worktrees.map((w) => `${short(w.repo)} ${w.branch ?? w.path} on ${w.machine} (not a slot): ${lost(w.state)}`),
    ...found.unreachable.map((m) => `${m} is out of reach: what's there can't be read, and stays as it is.`),
  ];
}

// Whether there's anything to decide: worktrees to remove or leave, or machines whose worktrees can't be read.
export const hasWork = (found) => found.slots.length + found.worktrees.length + found.unreachable.length > 0;

const decided = (found, remove) => ["--decided", JSON.stringify(found), ...(remove ? ["--remove-worktrees"] : [])];

// A machine agents run on removed by the hub, as decided on what `found` (whatsTied) showed.
export const removeMachine = (hub, machine, found, { remove = false } = {}) =>
  coordJson(hub.machine, ["machine", "rm", machine, ...decided(found, remove)], { timeout: 600000 });

// A repo (org/repo) taken off the hub's list by the hub, as decided on what `found` showed.
export const removeRepo = (hub, repo, found, { remove = false } = {}) =>
  coordJson(hub.machine, ["repos", "rm", repo, ...decided(found, remove)], { timeout: 600000 });
