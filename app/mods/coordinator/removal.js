// Removing a machine agents run on, or a repo from the hub's list: what's tied to it outside the hub's State (its
// slots' worktrees and the hub's repos' other worktrees on the machines) is read first, so what can't simply go is
// decided before anything changes. Refused while one of its slots has its agent running; otherwise each worktree is
// shown with what removing it would lose, and the user removes them (branches kept in each repo there) or leaves
// them. Then the hub removes it, and its State takes out everything naming it at once (schema.js).

import { run, spaces, agents } from "herdr";
import { sameMachine } from "./machine.js";
import { slotOfSpace, agentMachines } from "./slots.js";
import { hubState } from "./hub-state.js";
import { worktreesOf, worktreeState, deleteWorktree } from "./worktrees.js";
import { release } from "./hub-machines.js";
import { removeRepo as unlist } from "./hub-repos.js";

const short = (r) => r.split("/").pop();

// What a removal reaches: a machine's ({ machine }) or a repo's ({ repo: its short name }).
const within = (scope) => ({
  space: (s) => {
    const slot = slotOfSpace(s);
    return Boolean(slot) && ("machine" in scope ? sameMachine(s.machine ?? null, scope.machine) : slot.repo === scope.repo);
  },
  slot: (key, r) => Boolean(r.machine) && ("machine" in scope ? r.machine === scope.machine : key.split("@")[0] === scope.repo),
  worktree: (w) => ("machine" in scope ? (hubState()?.repos ?? []).includes(w.repo) : short(w.repo) === scope.repo),
});

const slotSpaces = (scope) => spaces().filter(within(scope).space);
// Its slots whose agents are running.
const liveIn = (scope) => slotSpaces(scope).filter((s) => agents().some((a) => a.space === s.id)).map((s) => {
  const slot = slotOfSpace(s);
  return `${slot.repo}@${slot.track}`;
});

// { live: [slot], unreachable: [machine], slots: [{ slot, machine, path, state }], worktrees: [{ machine, repo, path,
// branch, state }] }: its slots whose agents run, else each of its started slots' worktrees and its other worktrees on
// the machines it reaches, with what removing each would lose (a machine out of reach: none read there).
export async function whatsTied(hub, scope) {
  const live = liveIn(scope);
  if (live.length) return { live, unreachable: [], slots: [], worktrees: [] };
  const machines = "machine" in scope ? [scope.machine] : agentMachines(hub);
  const read = await Promise.all(machines.map((m) => worktreesOf(m, hub?.development ?? "~/Development")));
  const unreachable = machines.filter((_, n) => !read[n]);
  const isIn = within(scope);
  const started = Object.entries(hubState()?.slots ?? {}).filter(([k, r]) => isIn.slot(k, r) && !unreachable.includes(r.machine));
  const slots = (await Promise.all(started.map(async ([slot, r]) => {
    const [repo, track] = slot.split("@");
    const path = `~/.herdr/worktrees/${repo}/${track}`;
    return { slot, machine: r.machine, path, state: await worktreeState({ machine: r.machine, path }) };
  }))).filter((s) => !s.state.gone);
  const taken = new Set(slots.map((s) => `${s.machine}|${s.state.path}`));
  const loose = read.flatMap((ws) => ws ?? []).filter((w) => isIn.worktree(w) && !taken.has(`${w.machine}|${w.path}`));
  const worktrees = (await Promise.all(loose.map(async (w) => ({ ...w, state: await worktreeState(w) })))).filter((w) => !w.state.gone);
  return { live, unreachable, slots, worktrees };
}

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

// Its slots' spaces closed (their agents aren't running), and its worktrees removed when `remove` (branches kept).
async function clear(scope, found, remove) {
  const live = liveIn(scope);
  if (live.length) throw new Error(`Agents are still running: ${live.join(", ")}. Stop them first.`);
  for (const s of slotSpaces(scope)) run("space.close", { id: s.id, confirmed: true });
  if (remove)
    for (const w of [...found.slots, ...found.worktrees])
      await deleteWorktree({ machine: w.machine, path: w.path }, w.state, { branch: false });
}

// A machine agents run on removed, as decided on what `found` (whatsTied) showed.
export async function removeMachine(hub, machine, found, { remove = false, self = false } = {}) {
  await clear({ machine }, found, remove);
  await release(hub.machine, machine, { self });
}

// A repo (org/repo) taken off the hub's list, as decided on what `found` showed.
export async function removeRepo(hub, repo, found, { remove = false } = {}) {
  await clear({ repo: short(repo) }, found, remove);
  await unlist(hub.machine, repo);
}
