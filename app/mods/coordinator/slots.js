// Slots, as the mod asks the hub for them: an agent started in a repo's slot in a group, on the machine the user
// picks; one resumed or taken on; and one closed. The hub does all of it on the slot's machine (its worktree, its
// launch file) and opens or closes its space in the user's Herdr itself; the mod only asks, and reads Herdr's spaces
// to draw them.

import { panes, spaces, agents, terminals, focused, shared, setShared } from "herdr";
import { modSyncMachine } from "./shared/derive.js";
import { LABEL, slotOf } from "./shared/shared.js";
import { coordJson } from "./install.js";
import { hubState } from "./hub-state.js";
import { machineLabel } from "./machine.js";

// Where a space is now, as Herdr's own Spaces list says: its first terminal's live folder, else where it was made
// (a space opened with + starts at home, folder empty, and is where its terminal went). `ps`: panes(), when read once.
export function placeOf(space, ps = panes()) {
  const tabs = new Set((space.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || space.folder;
}
export const slotOfSpace = (space, ps) => slotOf(placeOf(space, ps));

// What this app's Herdr shows now, each read once: Herdr copies the whole list into the mod on every call, and a draw
// that reads it again for each row runs past the 50 ms Herdr gives it. Each space with its place and slot name
// (repo@group, or null), and each slot's { space, agent }.
export function herdrNow() {
  const ps = panes();
  const as = agents();
  const ss = spaces().map((s) => {
    const place = placeOf(s, ps);
    const slot = slotOf(place);
    return { s, place, slot: slot ? `${slot.repo}@${slot.group}` : null };
  });
  const slots = new Map();
  for (const { s, slot } of ss) if (slot && !slots.has(slot)) slots.set(slot, { space: s, agent: as.find((a) => a.space === s.id) ?? null });
  return { spaces: ss, agents: as, slots };
}

// The agent in a slot's space: the one above its shell, whatever runs in that (a Claude of the user's own too), else that
// Claude, else null.
export function agentInSpace(space) {
  const here = agents().filter((a) => a.space === space.id);
  if (here.length < 2) return here[0] ?? null;
  const shells = new Set(terminals().filter((t) => t.labels?.[LABEL.shell]).map((t) => t.address));
  return here.find((a) => !shells.has(a.address)) ?? here[0];
}

// The sidebar's selection, the slot the Slot view shows: the slot whose row was last clicked while it had no space in
// this app, as long as focus hasn't moved since (`PICKED`, in Herdr's shared notes so the Slot view's copy sees it),
// else the focused space's slot. { name, slot: { repo, group }, space } (space null for a slot with no space here), or
// null. `now`: herdrNow(), when read once.
export const PICKED = "coordinator.picked";
export function selected(now = herdrNow()) {
  const at = focused()?.space ?? null;
  const p = shared(PICKED);
  const name = p && p.from === at ? p.slot : now.spaces.find(({ s }) => s.id === at)?.slot ?? null;
  if (!name) return null;
  const i = name.lastIndexOf("@");
  return { name, slot: { repo: name.slice(0, i), group: name.slice(i + 1) }, space: now.slots.get(name)?.space ?? null };
}
// The pick dropped once focus has moved from where it was made, so focus coming back never revives it.
export function dropMovedPick() {
  const p = shared(PICKED);
  if (p && p.from !== (focused()?.space ?? null)) setShared(PICKED, null);
}
// A slot row clicked: picked when it has no space here (null clears it), written only when it changed.
export function pick(slot) {
  const next = slot ? { slot, from: focused()?.space ?? null } : null;
  if (JSON.stringify(shared(PICKED) ?? null) !== JSON.stringify(next)) setShared(PICKED, next);
}

// The hub's settings as its State has them, else as the hub last said (before this copy has State).
const settingsOf = (hub) => ({ ...(hub ?? {}), ...(hubState()?.hub ?? {}) });

// Mod sync's machine, as the hub has it, when one of `repos` (short or org/repo) is the repo it syncs from, whose
// work reaches this app's Herdr only from there; else null.
const syncMachine = (repos = []) => repos.map((r) => modSyncMachine(hubState() ?? {}, r)).find(Boolean) ?? null;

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
  const repo = repos.find((r) => modSyncMachine(hubState() ?? {}, r));
  return `Mod sync syncs ${repo.split("/").pop()} from ${machineLabel(sync)}: started on ${machineLabel(on)}, its work won't reach your Herdr.`;
}

const slotKey = (slot) => `${slot.repo}@${slot.group}`;

// A slot's agent brought back in its space, on its machine, prepared afresh by the hub.
export const resume = (_space, slot) => coordJson(["slot", "resume", slotKey(slot)], { timeout: 300000 });

// A Claude started in a slot's space outside Coordinator (`agent`, as Herdr lists it), taken on by the hub: the same
// conversation carries on as the slot's agent, above its shell, and the old terminal ends.
export const adopt = (space, slot, agent) =>
  coordJson(["adopt", agent.address.split("/").pop(), "--slot", slotKey(slot), "--on", space.machine ?? ""], { timeout: 300000 });

// What closing the slot `name` (repo@group) on `machine` would lose, read there by the hub: { gone } or { dirty,
// unpushed, unlanded, main }.
export const slotState = (name, machine) => coordJson(["slot", "lose", name, "--on", machine ?? ""]);

// The slot closed by the hub: its space's terminals ended, its worktree removed (over what `shown` told the user it
// would lose, and nothing more), its branch deleted once landed, and the slot taken out of State.
export const removeSlot = (name, machine, shown) =>
  coordJson(["slot", "close", name, "--on", machine ?? "", "--shown", JSON.stringify(shown)], { timeout: 600000 });

// An issue started in a slot of its repo (`slot`; else the one on it already; else a new one in `group` on `branch`),
// on machine `on` (picked by the user, kept as the hub's last pick; else the preset), started by the hub once it has
// checked the machine is ready; says what happened.
export async function startIssue(_development, issue, { on: picked = null, task = "", group = null, branch = null, slot = null } = {}) {
  const on = picked ?? presetMachine(hubState()?.hub);
  const { said } = await coordJson(["issue", "start", issue.id ?? issue.slug, ...(slot ? ["--slot", slot] : []), ...(group ? ["--group", group] : []), ...(branch ? ["--branch", branch] : []), ...(on ? ["--on", on] : []), ...(task ? ["--task"] : [])], { timeout: 600000, ...(task ? { input: task } : {}) });
  return said;
}
