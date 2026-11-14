// A machine agents run on switched off: what it has of Coordinator's is read first, so what can't simply go is
// decided before anything changes. Refused while a slot there has its agent running; otherwise its started slots'
// worktrees and the hub's repos' other worktrees there are each shown with what removing them would lose, and the
// user removes them (branches kept in each repo there) or leaves them. Then the hub removes the machine, and its State
// takes everything tied to it out at once (state.js machine.removed): its slots are on no machine, for a start on
// another.

import { run, spaces, agents } from "herdr";
import { sameMachine } from "./machine.js";
import { slotOfSpace } from "./slots.js";
import { hubState } from "./hub-state.js";
import { worktreesOf, worktreeState, deleteWorktree } from "./worktrees.js";
import { release } from "./hub-machines.js";

const slotSpacesOn = (machine) => spaces().filter((s) => sameMachine(s.machine ?? null, machine) && slotOfSpace(s));
// The slots there whose agents are running.
const liveOn = (machine) => slotSpacesOn(machine).filter((s) => agents().some((a) => a.space === s.id)).map((s) => {
  const slot = slotOfSpace(s);
  return `${slot.repo}@${slot.track}`;
});

// { live: [slot], reachable, slots: [{ slot, path, state }], worktrees: [{ machine, repo, path, branch, state }] }:
// the slots whose agents run there, else each started slot's worktree there and the hub's repos' other worktrees there,
// with what removing each would lose (unreachable: none read).
export async function whatsOn(hub, machine) {
  const live = liveOn(machine);
  if (live.length) return { live, reachable: true, slots: [], worktrees: [] };
  const found = await worktreesOf(machine, hub?.development ?? "~/Development");
  if (!found) return { live, reachable: false, slots: [], worktrees: [] };
  const started = Object.entries(hubState()?.slots ?? {}).filter(([, r]) => r.machine === machine).map(([slot]) => slot);
  const slots = (await Promise.all(started.map(async (slot) => {
    const [repo, track] = slot.split("@");
    const path = `~/.herdr/worktrees/${repo}/${track}`;
    return { slot, path, branch: track, state: await worktreeState({ machine, path }) };
  }))).filter((s) => !s.state.gone);
  const taken = new Set(slots.map((s) => s.state.path));
  const repos = hubState()?.repos ?? [];
  const loose = found.filter((w) => repos.includes(w.repo) && !taken.has(w.path));
  const worktrees = await Promise.all(loose.map(async (w) => ({ ...w, state: await worktreeState(w) })));
  return { live, reachable: true, slots, worktrees: worktrees.filter((w) => !w.state.gone) };
}

// Whether there's anything to decide: worktrees to remove or leave.
export const hasWork = (found) => found.slots.length + found.worktrees.length > 0;

// The machine removed, as decided on what `found` (whatsOn) showed: its slots' spaces closed (their agents aren't
// running), their worktrees and the other worktrees removed when `remove` (branches kept), then the hub removes it.
export async function removeMachine(hub, machine, found, { remove = false, self = false } = {}) {
  const live = liveOn(machine);
  if (live.length) throw new Error(`${machine} still has agents running: ${live.join(", ")}. Stop them first.`);
  for (const s of slotSpacesOn(machine)) run("space.close", { id: s.id, confirmed: true });
  if (remove)
    for (const w of [...found.slots.map((s) => ({ machine, path: s.path, state: s.state })), ...found.worktrees])
      await deleteWorktree({ machine, path: w.path }, w.state, { branch: false });
  await release(hub.machine, machine, { self });
}
