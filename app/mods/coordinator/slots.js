// Slots, as the mod asks the hub for them: an agent started in a repo's slot on a track, on the machine the user
// picks; one resumed or taken on; and one closed. The hub does all of it on the slot's machine (its worktree, its
// launch file) and opens or closes its space in the user's Herdr itself; the mod only asks, and reads Herdr's spaces
// to draw them.

import { panes } from "herdr";
import { hub as chosenHub, settings } from "./store.js";
import { syncStatus } from "./sync.js";
import { slotOf } from "./shared/shared.js";
import { coordJson } from "./install.js";
import { hubState } from "./hub-state.js";

// Where a space is now, as Herdr's own Spaces list says: its first terminal's live folder, else where it was made
// (a space opened with + starts at home, folder empty, and is where its terminal went). `ps`: panes(), when read once.
export function placeOf(space, ps = panes()) {
  const tabs = new Set((space.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder;
}
export const slotOfSpace = (space, ps) => slotOf(placeOf(space, ps));

// The hub's settings as its State has them, else as the hub last said (before this copy has State).
const settingsOf = (hub) => ({ ...(hub ?? {}), ...(hubState()?.hub ?? {}) });

// The machine Mod sync syncs from, when one of `repos` (short or org/name) is the repo it syncs from, whose work reaches
// this app's Herdr only from there; else null.
export function syncMachine(repos = []) {
  const { machine, folder } = settings().sync;
  const s = syncStatus();
  if (!machine || !s?.repo || s.from !== `${machine}:${folder}`) return null;
  return repos.some((r) => r === s.repo || r === s.repo.split("/").pop()) ? machine : null;
}

// The machines agents run on (switched on in Settings, Hub, Machines), and the one a start of `repos` presets: Mod
// sync's machine for the repo it syncs from, else the last picked, else the first. The hub itself is never a choice.
export const agentMachines = (hub) => settingsOf(hub).machines ?? [];
export const presetMachine = (hub, repos = []) => {
  const all = agentMachines(hub);
  const sync = syncMachine(repos);
  if (sync && all.includes(sync)) return sync;
  const last = settingsOf(hub).last_machine;
  return all.includes(last) ? last : all[0] ?? null;
};

// What a start of `repos` on machine `on` is warned of, or null: the repo Mod sync syncs from started anywhere else.
export function offSync(repos, on) {
  const sync = syncMachine(repos);
  if (!sync || !on || on === sync) return null;
  return `Mod sync syncs from ${sync}: ${syncStatus().repo.split("/").pop()} started on ${on} won't reach your Herdr.`;
}

const hubOr = (hub) => hub ?? chosenHub()?.machine ?? null;
const slotKey = (slot) => `${slot.repo}@${slot.track}`;

// A slot's agent brought back in its space, on its machine, prepared afresh by the hub.
export const resume = (_space, slot, hub) => coordJson(hubOr(hub), ["slot", "resume", slotKey(slot)], { timeout: 300000 });

// A Claude started in a slot's space outside Coordinator (`agent`, as Herdr lists it), taken on by the hub: the same
// conversation carries on in a new tab of that space as the slot's agent, and its old tab closes.
export const adopt = (space, slot, agent, hub) =>
  coordJson(hubOr(hub), ["adopt", agent.address.split("/").pop(), "--slot", slotKey(slot), "--on", space.machine ?? ""], { timeout: 300000 });

// What closing the slot `name` (repo@track) on `machine` would lose, read there by the hub: { gone } or { dirty,
// unpushed, unlanded, main }.
export const slotState = (name, machine, hub) => coordJson(hubOr(hub), ["slot", "lose", name, "--on", machine ?? ""]);

// The slot closed by the hub: its space's terminals ended, its worktree removed (over what `shown` told the user it
// would lose, and nothing more), its branch kept.
export const removeSlot = (name, machine, shown, hub) =>
  coordJson(hubOr(hub), ["slot", "close", name, "--on", machine ?? "", "--shown", JSON.stringify(shown)], { timeout: 600000 });

// An agent in each of an issue's repos' slots on its track, on machine `on` (picked by the user, kept as the hub's
// last pick; else the preset), started by the hub once it has checked the machine is ready; says what happened in
// each. `admitted`: the throttle let it.
export async function startIssue(hubMachine, _development, issue, { admitted = false, on: picked = null, task = "" } = {}) {
  const on = picked ?? presetMachine(hubState()?.hub);
  const { said } = await coordJson(hubMachine, ["issue", "start", issue.slug, ...(on ? ["--on", on] : []), ...(issue.repos?.length ? ["--repos", issue.repos.join(",")] : []), ...(admitted ? ["--admitted"] : []), ...(task ? ["--task"] : [])], { timeout: 600000, ...(task ? { input: task } : {}) });
  return said;
}
