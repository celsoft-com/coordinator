// The hub's work on machines for slots: each started, resumed, taken on and closed on its machine, its git there
// done by steps.js and its terminals by the hub's herdr-core. The hub opens a slot's space in the user's Herdr itself:
// the Herdr app places every live terminal labelled herdr.space=<id> (and herdr.tab=<id>) in that space and tab,
// making them when it doesn't know the id, on any machine it's connected to; and a space closes once its terminals
// end. So the mod never opens or closes an agent's space. Run by Node on the hub, never loaded by the mod.

import { randomBytes } from "node:crypto";
import { hc } from "./hc.js";
import { Refusal } from "./refusal.js";
import { parseSlot, slotOfTerminal, slotName, agentArgv } from "./shared.js";
import { stepsOn } from "./steps.js";
import { coordOn, isSelf, agentMachines } from "./machines.js";
import { hubSettings, setHubSettings } from "./hub-settings.js";
import { readSlot } from "./records.js";
import * as repoList from "./repo-list.js";
import * as issues from "./issues.js";
import * as start from "./start.js";

const SPACE = "herdr.space";
const TAB = "herdr.tab";
const fresh = (prefix) => `${prefix}${randomBytes(16).toString("hex")}`;

// Every terminal herdr-core lists, with its labels.
const listing = () => JSON.parse(hc()).terminals ?? [];

// A terminal's address as the hub's herdr-core names it on `machine` (the hub's own computer's are bare).
export const addressOn = (machine, local) => (isSelf(machine) ? local : `${machine}/${local}`);
const onMachine = (machine) => (t) => {
  const at = String(t.address ?? "");
  return isSelf(machine) ? !at.includes("/") : at.startsWith(`${machine}/`);
};

// The slot's terminals on its machine: those its agent's start labelled, and those started in its worktree.
export const slotTerminals = (slot, machine, all = listing()) =>
  all.filter(onMachine(machine)).filter((t) => {
    const s = slotOfTerminal(t);
    return s && slotName(s.repo, s.track) === slot;
  });

// The id of the slot's space there, as the Herdr app labelled its terminals (local to that machine), or null.
export const spaceOf = (slot, machine, all = listing()) => slotTerminals(slot, machine, all).map((t) => t.labels?.[SPACE]).find(Boolean) ?? null;

// Whether the slot's agent runs on `machine`: a terminal of its whose program reports a status.
export const agentRunning = (slot, machine, all = listing()) => slotTerminals(slot, machine, all).some((t) => t.status);

// A terminal started in `folder` on `machine`, in the slot's space there (a new one when `space` is null), as a tab
// of its own; the Herdr app shows it. Its address.
export function open(slot, machine, folder, argv, space = null) {
  const r = JSON.parse(hc("run", "--json", "--bg", "--keep", "--no-parent", ...(isSelf(machine) ? [] : ["--on", machine]), "--cwd", folder,
    "--label", `${SPACE}=${space ?? fresh("sp")}`, "--label", `${TAB}=${fresh("tb")}`, "--label", `coord.slot=${slot}`, "--label", "herdr.seen=0", "--", ...argv));
  return r.address ?? r.terminal ?? null;
}

// The slot's space on `machine` closed: every terminal in it ended (the app closes each pane, and the space with its
// last tab), and any of the slot's own terminals outside it. Says how many ended.
export function closeSpace(slot, machine) {
  const all = listing();
  const mine = slotTerminals(slot, machine, all);
  const spaces = new Set(mine.map((t) => t.labels?.[SPACE]).filter(Boolean));
  const ending = new Set([...mine, ...all.filter(onMachine(machine)).filter((t) => spaces.has(t.labels?.[SPACE]))].map((t) => t.address));
  for (const address of ending) hc("kill", address);
  return ending.size;
}

const devFolder = () => hubSettings().development ?? "~/Development";
const fullOf = (repo) => {
  const full = repoList.byName(repo);
  if (!full) throw new Refusal(`${repo} isn't on the hub's list of repos: add it in Repos.`, 2);
  return full;
};

// The slot's worktree on `on`, made when it isn't there; its repo cloned there first when it isn't yet. Its folder.
function worktree(full, track, on) {
  const steps = stepsOn(on);
  let w = steps.worktree({ repo: full, track, development: devFolder() });
  if (w.missing) {
    coordOn(on, ["github", "clone", full, "--dev", devFolder(), "--json"], 300);
    w = steps.worktree({ repo: full, track, development: devFolder() });
  }
  return w.folder;
}

// The machine agents start on: the one picked (kept as the hub's last pick), else the last picked, else the first.
export function machineFor(picked) {
  const all = agentMachines();
  if (picked) {
    if (!all.includes(picked)) throw new Refusal(`${picked} doesn't run agents: switch it on in Settings, Hub, Machines.`, 2);
    if (picked !== hubSettings().last_machine) setHubSettings({ last_machine: picked });
    return picked;
  }
  const last = hubSettings().last_machine;
  const on = all.includes(last) ? last : all[0];
  if (!on) throw new Refusal("No machine runs agents yet: switch one on in Settings, Hub, Machines.", 2);
  return on;
}

// What the hub's server keeps for a slot, given to its agent first ({ peek, take }: the kept messages, and taking
// them once the machine has its launch file).
async function prepare(slot, full, on, task, kept) {
  const waiting = (await kept.peek(slot)) ?? "";
  const first = [task && `Your first task, from the user:\n\n${task}`, waiting].filter(Boolean).join("\n\n");
  const r = start.prepare({ slot, full, on, first, task, hub: kept.hub });
  if (waiting) await kept.take(slot);
  return r;
}

// An agent in the slot of `repo` on `track`, on machine `on`: its space opened, or a tab added to it when it has
// no agent; nothing when it already has one. A slot started before carries its last conversation on. Says which.
export async function startSlot(repo, track, on, { task = "", kept }) {
  const slot = slotName(repo, track);
  const full = fullOf(repo);
  const before = Boolean(readSlot(slot)?.machine);
  const folder = worktree(full, track, on);
  const all = listing();
  if (agentRunning(slot, on, all)) return "running";
  const space = spaceOf(slot, on, all);
  await prepare(slot, full, on, task, kept);
  open(slot, on, folder, agentArgv(before || Boolean(space)), space);
  if (space) return "resumed";
  return before ? `resumed on ${on}` : `started on ${on}`;
}

// An agent in each of an issue's repos' slots (`repos`, else all of them) on its track, on machine `on` (else the
// preset); held while memory is short there unless `admitted` ({ admit }: the throttle's). Says what happened.
export async function startIssue(slug, { on: picked = null, task = "", repos = null, admitted = false, kept, admit }) {
  const issue = issues.show(slug);
  if (issue.blocked?.length) throw new Refusal(`${slug} waits on ${issue.blocked.join(", ")}: it starts once ${issue.blocked.length > 1 ? "they have" : "that has"} landed.`, 2);
  const names = repos?.length ? repos : issue.repos;
  if (!names.length) throw new Refusal("Pick the repos it touches first (Edit).", 2);
  const on = machineFor(picked);
  if (!admitted && (await admit({ slot: slug, issue: slug, repos: names, on })).held)
    return `held: memory is short on ${on}, so it starts there once it's clear.`;
  const said = [];
  for (const name of names) said.push(`${name}: ${await startSlot(name, slug, on, { task, kept })}`);
  return said.join(", ");
}

// The slot's agent brought back on its own machine, prepared afresh: a new tab in its space (or a new space).
export async function resume(slot, { kept }) {
  const s = parseSlot(slot);
  if (!s) throw new Refusal(`${slot} isn't a slot (repo@track).`, 2);
  const on = readSlot(slot)?.machine;
  if (!on) throw new Refusal(`${slot} hasn't started yet: start it from Issues.`, 2);
  const all = listing();
  if (agentRunning(slot, on, all)) return "running";
  const { folder } = await prepare(slot, fullOf(s.repo), on, "", kept);
  open(slot, on, folder, agentArgv(true), spaceOf(slot, on, all));
  return `resumed on ${on}`;
}

// A Claude started in a slot's space outside Coordinator (terminal `local` on machine `on`), taken on: the hub
// prepares the slot there as for any start, then the same conversation carries on as the slot's agent in a new tab
// of that space, and the old terminal ends (the new one waits for it).
export async function adopt(local, slot, on, { kept }) {
  const s = parseSlot(slot);
  if (!s) throw new Refusal(`${slot} isn't a slot (repo@track).`, 2);
  const address = addressOn(on, local);
  const old = listing().find((t) => t.address === address);
  if (!old) throw new Refusal(`There's no terminal ${local} on ${on}.`, 2);
  const { session, folder } = JSON.parse(coordOn(on, ["session", local, "--slot", slot], 60));
  const full = fullOf(s.repo);
  await prepare(slot, full, on, "", kept);
  open(slot, on, folder, agentArgv(true, session), old.labels?.[SPACE] || null);
  hc("kill", address);
  return { slot, machine: on, session, folder };
}

// What closing the slot would lose, read on its machine: { gone } or { dirty, unpushed, unlanded, main }.
export function lose(slot, on = null) {
  const machine = readSlot(slot)?.machine ?? on;
  if (!machine) throw new Refusal(`${slot} isn't on any machine.`, 2);
  return { machine, ...stepsOn(machine).slotState({ name: slot }) };
}

const COUNTS = ["dirty", "unpushed", "unlanded"];

// The slot closed: its space's terminals ended, then its worktree removed (forced over what the user was shown), its
// branch kept. Refused while its agent runs, or when the worktree now holds more than `shown` said.
export function close(slot, shown, on = null) {
  const state = lose(slot, on);
  if (agentRunning(slot, state.machine)) throw new Refusal(`${slot}'s agent is running: stop it first.`, 2);
  if (!state.gone && COUNTS.some((k) => (state[k] ?? 0) > (shown?.[k] ?? 0)))
    throw new Refusal(`${slot}'s worktree changed since you looked: it holds ${COUNTS.map((k) => `${state[k]} ${k}`).join(", ")} now. Look again before closing it.`, 3);
  const ended = closeSpace(slot, state.machine);
  if (!state.gone) stepsOn(state.machine).removeWorktree({ main: state.main, path: state.path, force: Boolean(state.dirty) });
  return { slot, machine: state.machine, ended, removed: !state.gone };
}
