// The hub's work on machines for slots: each started, resumed, taken on and closed on its machine, its git there
// done by steps.js and its terminals by the hub's herdr-core. The hub opens a slot's space in the user's Herdr itself:
// the Herdr app places every live terminal labelled herdr.space=<id> (and herdr.tab=<id>) in that space and tab,
// making them when it doesn't know the id, on any machine it's connected to; and a space closes once its terminals
// end. So the mod never opens or closes an agent's space. Run by Node on the hub, never loaded by the mod.

import { execFile, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { STATE } from "../worker/folders.js";
import { hc, HC } from "../worker/hc.js";
import { live } from "../worker/install-code.js";
import { Refusal } from "../worker/refusal.js";
import { LABEL, isAgentStart, parseIssue, parseSlot, agentSlotOf, slotName, slotGroupOf, agentArgv, sender, groupNameError, WORKTREE, DEFAULT_GROUP } from "../shared/shared.js";
import { stepsOn } from "../worker/steps.js";
import { coordOn, isSelf, agentMachines, hubKey, remove as forgetMachine, shellOn, restartCore, loginShellOn, update as updateMachine } from "../worker/machines.js";
import { CHECK, TRUSTED, valuesOf, problemsOf, checkOf } from "../shared/checks.js";
import { hubSettings, setHubSettings } from "../worker/hub-settings.js";
import { readSlot, writeSlot, setBadge, changeFeature } from "../worker/records.js";
import { hubLog } from "../worker/hub-log.js";
import { holding } from "../worker/lock.js";
import { report } from "../worker/errors.js";
import * as repoList from "../worker/repo-list.js";
import * as issues from "../worker/issues.js";
import * as groups from "../worker/groups.js";
import * as start from "../worker/start.js";
import { groupOf, issueOf, modSyncMachine, shownGroupOf, unslottedOf } from "../shared/derive.js";
import { followGoal, handOver } from "./feature-runbook.js";
import { pushSlot } from "./land.js";
import { currentOf, followersAtWork, queuedText, stepText, treeOf } from "../shared/feature-runbook.js";
import { next, onRunbook } from "../shared/runbook.js";
import { handoffText } from "../shared/feature-rest.js";
import { limitedOn } from "../shared/feature-limit.js";
import { SPACE, agentIn, atRest, busy, everyTerminal, listing, onMachine, openTab, slotTerminals } from "./slot-tab.js";

// A terminal's address as the hub's herdr-core names it on `machine` (the hub's own computer's are bare).
export const addressOn = (machine, local) => (isSelf(machine) ? local : `${machine}/${local}`);

// The id of the slot's space there, as the Herdr app labelled its terminals (local to that machine), or null.
export const spaceOf = (slot, machine, all = listing()) => slotTerminals(slot, machine, all).map((t) => t.labels?.[SPACE]).find(Boolean) ?? null;

// Whether the slot's agent runs on `machine`.
export const agentRunning = (slot, machine, all = listing()) => Boolean(agentIn(slotTerminals(slot, machine, all)));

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

// Who the user is as a message's sender.
const USER = { name: "the user" };
const devFolder = () => hubSettings().development ?? "~/Development";
const fullOf = (repo) => {
  const full = repoList.byName(repo);
  if (!full) throw new Refusal(`${repo} isn't on the hub's list of repos: add it in Repos.`, 2);
  return full;
};

// The slot's worktree on `on`, made when it isn't there on its branch (its record's, else its group's name); its repo
// cloned there first when it isn't yet. Its folder. `follow` and `check` are the step's own (steps.js worktree).
async function worktree(full, slot, on, { branch = null, follow = false, check = false } = {}) {
  const { group } = parseSlot(slot);
  const asked = { repo: full, group, branch: branch ?? (readSlot(slot)?.branch || group), development: devFolder(), follow, check };
  const steps = stepsOn(on);
  let w = await steps.worktree(asked);
  if (w.missing) {
    await coordOn(on, ["github", "clone", full, "--dev", devFolder(), "--json"], 300);
    w = await steps.worktree(asked);
  }
  return w.folder;
}

// The machine agents start on: the one picked (kept as the hub's last pick, the mod's preset), else the only one that
// runs agents; with several, the user says which, so none is picked for them.
export function machineFor(picked) {
  const all = agentMachines();
  if (picked) {
    if (!all.includes(picked)) throw new Refusal(`${picked} doesn't run agents: switch it on in Settings, Hub, Machines.`, 2);
    if (picked !== hubSettings().last_machine) setHubSettings({ last_machine: picked });
    return picked;
  }
  if (!all.length) throw new Refusal("No machine runs agents yet: switch one on in Settings, Hub, Machines.", 2);
  if (all.length > 1) throw new Refusal(`Say which machine to start it on: ${orList(all)}.`, 2);
  return all[0];
}
const orList = (all) => (all.length > 1 ? `${all.slice(0, -1).join(", ")} or ${all.at(-1)}` : all[0]);

// The repo Mod sync syncs from has its slots on Mod sync's machine, so their work reaches the user's Herdr. A slot of it
// started on `on`, another machine, gets a warning: said after what happened, and kept on the slot as a badge until
// it starts there. Says the warning, or "".
const OFF_SYNC = "mod-sync";
function offSync(slot, repo, on) {
  const m = modSyncMachine(hubLog().state(), repo);
  const had = (readSlot(slot)?.badges ?? []).some((b) => b.name === OFF_SYNC);
  if (!m || m === on) {
    if (had) setBadge(slot, { name: OFF_SYNC, label: "" });
    return "";
  }
  setBadge(slot, { name: OFF_SYNC, label: `belongs on ${m}`, tone: "warning" });
  return `. Warning: Mod sync syncs ${repo} from ${m}, so its slots belong there; on ${on}, its work won't reach the user's Herdr.`;
}

// What the hub's server keeps for a slot, given to its agent first ({ peek, take }: the kept messages, taken once its
// agent is up, by settle), after `handoff`, what a rested slot's fresh agent opens with, and the task, signed by who
// gave it (`from`, as a message is). Says which it was given, by when each was sent (`given`, null for none).
async function prepare(slot, full, on, { task = "", from = USER, kept, handoff = "" }) {
  const given = keptFor(slot);
  const waiting = (await kept.peek(slot)) ?? "";
  const first = [handoff, task && `Your first task, from ${sender(from)}:\n\n${task}`, waiting].filter(Boolean).join("\n\n");
  return { ...(await start.prepare({ slot, full, on, first, task, hub: kept.hub })), given: waiting ? given : null };
}
const keptFor = (slot) => hubLog().state().pending?.[slot] ?? [];

// How long a start watches its agent's terminal for Claude to come up (COORD_START_WAIT_MS: tests shorten it).
const startWait = () => Number(process.env.COORD_START_WAIT_MS ?? 60_000);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Why a terminal ended: the last lines it printed, else its exit code.
function whyEnded(address, t) {
  let text = "";
  try {
    text = JSON.parse(hc("read", address, "--json")).text ?? "";
  } catch {}
  const last = text.split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).join(" ");
  return last || (t ? `its terminal ended (exit ${t.exit_code ?? "unknown"})` : "its terminal is gone");
}

// The agent's terminal watched as it starts: "up" once its program reports a status (Claude running there),
// { failed: why } when it ends first, or "unknown" when neither happens in time.
async function watchStart(address) {
  const until = Date.now() + startWait();
  for (;;) {
    let t = null;
    try {
      t = JSON.parse(hc("get", address, "--json"));
    } catch {}
    if (t?.status) return "up";
    if (!t || t.state === "finished") return { failed: whyEnded(address, t) };
    if (Date.now() >= until) return "unknown";
    await pause(500);
  }
}

// A start that failed: kept on the slot's record (its status failed) and refused with why, the messages kept for its
// next start.
function failStart(slot, on, why) {
  writeSlot(slot, { failed: { at: new Date().toISOString(), machine: on, why } });
  throw new Refusal(`${slot} didn't start on ${on}: ${why}`, 3);
}

// The slot's agent's terminal opened in its tab, above its shell (slot-tab.js openTab, `more` its `near` and `leaving`),
// its address; one herdr-core refuses is a failed start.
function openAgent(slot, on, folder, argv, more = {}) {
  try {
    return openTab(slot, on, folder, { argv, lower: !isWatchers(slot), ...more }).agent;
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    return failStart(slot, on, e.message);
  }
}
// The Error Watcher's slot has its Watcher below its agent, never a shell.
const isWatchers = (slot) => hubLog().state().errorWatch?.slot === slot;

// A start seen through: the kept messages it was given taken once its agent is up, any that came meanwhile held for it;
// a terminal that ends first is a failed start.
async function settle(slot, on, address, kept, given) {
  const r = await watchStart(address);
  if (r.failed) failStart(slot, on, r.failed);
  if (given || keptFor(slot).length) await kept.take(slot, { ats: given ?? [], address });
}

// An agent in the slot of `repo` in `group`, on machine `on`: put in the slot's tab above its shell, its space opened
// when there's none; nothing when it already has one. A slot started before carries its last conversation on, unless `anew`
// (the Error Watcher's agent, given each error with nothing before it) or the slot rested (hub/feature-rest.js): its
// agent then opens with its handoff and its current Step, which are cleared once it's up. Says which. `replaces`: a
// terminal there (its own address) the new agent's start ends once it can run. A start clears the slot's `lost` badge.
// `from`: who gave the task, as a message names its sender. One start of a slot at a time, so it never gets two
// agents: another waits for it, or with `wait` false says starting.
export async function startSlot(repo, group, on, { wait = true, ...more }) {
  const slot = slotName(repo, group);
  mkdirSync(STATE(), { recursive: true });
  return (await holding(join(STATE(), `start-${slot}.lock`), () => startAlone(slot, repo, group, on, more), { wait })) ?? "starting";
}

async function startAlone(slot, repo, group, on, { task = "", from = USER, kept, anew = false, replaces = null }) {
  const full = fullOf(repo);
  // Started again after it was closed while its PR was watched: it stays.
  if (readSlot(slot)?.closed) writeSlot(slot, { closed: null });
  const before = Boolean(readSlot(slot)?.machine);
  const folder = await worktree(full, slot, on);
  const all = listing();
  if (agentRunning(slot, on, all)) return "running";
  const space = spaceOf(slot, on, all);
  const state = hubLog().state();
  const rested = state.slots?.[slot]?.plugins?.rest?.rested ? state.slots[slot].plugins.rest : null;
  const handoff = rested ? handoffText(rested.handoff, stepText(state.slots[slot].plugins?.runbook, state, slot)) : "";
  const { given } = await prepare(slot, full, on, { task, from, kept, handoff });
  // What herdr-core left where an agent was lost, ended once this one can run.
  const left = replaces ?? slotTerminals(slot, on, all).find((t) => t.labels?.[LABEL.agent] && !isAgentStart(t.argv) && atRest(t))?.address.split("/").pop() ?? null;
  const address = openAgent(slot, on, folder, agentArgv(!anew && !rested && (before || Boolean(space)), null, left));
  if ((readSlot(slot)?.badges ?? []).some((b) => b.name === LOST)) setBadge(slot, { name: LOST, label: "" });
  await readWorktrees(on);
  await settle(slot, on, address, kept, given);
  if (rested) changeFeature(slot, "rest", { given: true });
  if (space) return "resumed";
  return before ? `resumed on ${on}` : `started on ${on}`;
}

// A new slot of `repo` on `branch`, placed as every slot is (groups.js place: its address and worktree named for its
// branch, whatever group it works in), then moved into the group `ref` names unless that's the default group. Its
// address; nothing started.
export function placeSlot(repo, ref, branch) {
  const id = groups.idOf(ref);
  if (!id) throw new Refusal(`No group ${ref}. \`coord group ls\` lists them.`, 3);
  const slot = groups.place(repo, branch);
  if (id !== DEFAULT_GROUP) groups.moveSlot(slot, id);
  return slot;
}

// The user's + on a group: a new slot of `repo` on `branch` in the group `ref` names (placeSlot), its agent started on
// machine `on` (machineFor). A start refused before the slot reached its machine takes the slot back out, so a retry
// places it at the same address rather than beside it. { slot, said }.
export async function newSlot(repo, ref, branch, picked, { kept }) {
  const on = machineFor(picked);
  const slot = placeSlot(repo, ref, branch);
  let said;
  try {
    said = await startSlot(repo, parseSlot(slot).group, on, { kept });
  } catch (e) {
    if (!readSlot(slot)?.machine) groups.dropSlot(slot);
    throw e;
  }
  return { slot, said: `${slot}: ${said}${offSync(slot, repo, on)}` };
}

// The slot's shell, for the user's click on it: the one it has, else one opened in its worktree on its machine, below its
// agent when that runs. Starts no agent, and makes no worktree. { slot, machine, shell }, `shell` its address.
export async function shell(slot) {
  const on = readSlot(slot)?.machine;
  if (!on) throw new Refusal(`${slot} hasn't started yet, so it has no terminal: start it from its issue.`, 2);
  if (!agentMachines().includes(on)) throw new Refusal(`${on} doesn't run agents now, so ${slot} has no terminal there: switch it on in Settings, Hub, Machines.`, 2);
  const { path, gone } = await stepsOn(on).slotState({ name: slot });
  if (gone) throw new Refusal(`${slot} has no terminal: its worktree is gone from ${on}: Resume makes it again.`, 3);
  const { lower, agent } = openTab(slot, on, path, { lower: !isWatchers(slot) });
  if (!lower && !agent) throw new Refusal("The Error Watcher isn't running: the hub opens it again within a minute.", 3);
  return { slot, machine: on, shell: lower };
}

// The Error Watcher (hub/watcher.js) in its slot's tab on the hub's computer, running `argv`, below the slot's agent
// when one runs; its worktree made, the slot recorded there, and a Watcher that ended removed, its tab taken over. Its
// address, or null when one runs already.
export async function openWatcher({ repo, slot, machine }, argv) {
  const folder = await worktree(fullOf(repo), slot, machine);
  const watchers = everyTerminal().filter(onMachine(machine)).filter((t) => t.labels?.[LABEL.watcher]);
  const ended = watchers.filter((t) => t.state === "finished");
  if (ended.length < watchers.length) return null;
  if (!readSlot(slot)?.machine) writeSlot(slot, { machine });
  const { lower } = openTab(slot, machine, folder, { watcher: argv, ended });
  for (const t of ended) hc("rm", t.address);
  await readWorktrees(machine);
  return lower;
}

// An issue started in a slot of its repo, working on it from now: slot `slot` (named by whoever starts it, or slotFor's
// pick), else a new one in group `group` (the default group when none) on branch `branch` (else the issue's name, or a
// numbered one while another slot is on that, freeBranch), made as a group's + makes one (placeSlot), working on it
// beside any other group's. Brought up (bringUp) on the slot's own machine when it has one, else on
// machine `on`, else Mod sync's for the repo it syncs from, else the one machine that runs agents (machineFor). Says
// what happened.
export async function startIssue(ref, { slot: had = null, group = null, branch = null, on: picked = null, task = "", from = USER, admitted = false, kept, admit, keep = null, event = "start" }) {
  const issue = issues.show(ref);
  notBlocked(issue);
  if (issue.state === "closed") throw new Refusal(`${issue.id} is closed: reopen it first.`, 2);
  // A group named that isn't there yet is made, named so.
  const into = group && !groups.idOf(group) ? groups.create({ name: group }).id : group;
  const slot = had ?? placeSlot(issue.repo, into ?? DEFAULT_GROUP, branch ?? freeBranch(hubLog().state(), issue.repo, issue.slug));
  // A new slot's answer names the group it went into, since its address is its branch's and never says so.
  const placed = had ? "" : `, a new slot in the group ${groups.show(into ?? DEFAULT_GROUP).name}`;
  // Its Step handed over as a plain message: this start is the one that takes it.
  await workOnIssue(slot, issue.id, { ...kept, send: kept.send && ((to, message, { given } = {}) => kept.send(to, message, { given })) }, event);
  setKeep(slot, keep);
  const sync = picked ? null : modSyncMachine(hubLog().state(), issue.repo);
  const at = readSlot(slot)?.machine ?? (sync && agentMachines().includes(sync) ? sync : machineFor(picked));
  return bringUp(slot, at, { issue: issue.id, task, from, admitted, placed, kept, admit });
}

// A start of an issue waiting on another, refused.
function notBlocked({ id, blocked = [] }) {
  if (blocked.length) throw new Refusal(`${id} waits on ${blocked.join(", ")}: it starts once ${blocked.length > 1 ? "they have" : "that has"} landed.`, 2);
}

// A slot's agent brought up on machine `on` for `issue` (null for none), its Runbooks carried on as they stand: only a
// start of an issue adds Goals (startIssue). Held while memory is short or a usage limit lasts there unless `admitted`,
// the task then kept for its agent as a message from who gave it. Says what happened (`placed` after it), warning of Mod sync's repo started
// elsewhere.
async function bringUp(slot, on, { issue = null, task = "", from = USER, admitted = false, placed = "", kept, admit }) {
  const { repo, group } = parseSlot(slot);
  await ready(on);
  const word = admitted ? null : await admit({ slot, ...(issue ? { issue } : {}), on });
  if (word?.held) {
    if (task) await kept.send(slot, task, { from });
    return `${slot}: held: ${word.why}, so it starts there once it's clear${placed}.`;
  }
  const how = await startSlot(repo, group, on, { task, from, kept });
  return `${slot}: ${how}${placed}${how === "running" ? "" : offSync(slot, repo, on)}`;
}

// A slot taking on an issue: the Runbooks bound to `event` (start, the default for issues; rescue for a stuck main
// checkout's) added to it for that issue, unless it holds them unfinished for it, its issue then the one of the Goal
// it's on (followGoal), and its due Steps begun, the Work Step it's on now handed over with `send(to, message)` (kept
// for its agent when none runs), or its agent told once that the issue waits its turn, unless it's the one starting it
// (`by`). The issue's id.
export async function workOnIssue(slot, ref, { send = null, by = null } = {}, event = "start") {
  const id = issues.idOf(ref, parseSlot(slot)?.repo);
  if (parseIssue(id)?.repo !== parseSlot(slot)?.repo) throw new Refusal(`${id} is ${parseIssue(id)?.repo}'s issue; ${slot} works in ${parseSlot(slot)?.repo}.`, 4);
  const { before, after } = changeFeature(slot, "runbook", { event, for: id }, null);
  followGoal(slot);
  if (!send || (await handOver(slot, { send })).handed || by === slot) return id;
  const queued = queuedText(before, after, hubLog().state(), slot);
  if (queued) await send(slot, queued);
  return id;
}

// The slot a start of `issue` (issueOf's) with no slot named takes, asked by `by` (a slot, or null for the user): one
// already on it, not landed for it nor done with it (of `group` alone when one is named, as the panel shows it, since
// slots in any groups work on one issue at once), else the group's free Kept Follower; null for a new one. Never the
// asker's own when it leads its group: a lead's start hands the issue on.
export function slotFor(issue, { group = null, by = null } = {}, state = hubLog().state()) {
  const shown = group ? shownGroupOf(state, groups.idOf(group) ?? group) : null;
  const leads = by && state.groups?.[shownGroupOf(state, slotGroupOf(state, by))]?.lead === by;
  const on = issue.slots.find((x) => !["landed", "ended"].includes(x.status) && !(leads && x.slot === by) && (!shown || shownGroupOf(state, x.group) === shown));
  return on?.slot ?? (issue.state === "closed" ? null : keptFollower(issue.repo, group, state));
}

// A branch for a new slot of `repo` named for `name`: that name, else, while another slot of the repo is on it (one
// working on the same issue in another group), the numbered id its slot is placed at, since a branch is checked out in
// one worktree at a time.
export function freeBranch(state, repo, name) {
  const taken = Object.entries(state.slots ?? {}).some(([k, r]) => parseSlot(k)?.repo === repo && r?.branch === name);
  return taken ? groups.placeId(state, repo, name) : name;
}

// The group's free Kept Follower of `repo` (the group `ref` names, the default group when none): one its lead keeps for
// the repo's next issue, with no open issue it hasn't landed for; null for none.
function keptFollower(repo, ref, state = hubLog().state()) {
  const id = groups.idOf(ref ?? DEFAULT_GROUP);
  const g = id ? groupOf(state, shownGroupOf(state, id)) : null;
  return g?.slots.find((x) => x.repo === repo && x.slot !== g.lead && state.slots?.[x.slot]?.keep && !issueFor(x.slot, state))?.slot ?? null;
}

// A slot made a Kept Follower (true) or one-off again (false); null leaves it as it is.
export function setKeep(slot, keep) {
  if (keep !== null && Boolean(readSlot(slot)?.keep) !== keep) writeSlot(slot, { keep: keep || null });
}

// The open issue a slot is for: the one it works on now (its record's), while it's open and the slot hasn't landed for
// it; null for none.
export function issueFor(slot, state = hubLog().state()) {
  const own = parseSlot(slot) ? state.slots?.[slot]?.issue : null;
  const i = own ? issueOf(state, own) : null;
  return i && i.state !== "closed" && i.slots.find((x) => x.slot === slot)?.status !== "landed" ? i : null;
}

// Whether the slot's Runbooks hold tasks not finished.
function hasTasks(slot, state = hubLog().state()) {
  const runbook = state.slots?.[slot]?.plugins?.runbook;
  return onRunbook(runbook) && !next(treeOf(runbook, state, slot)).done;
}

// Whether the hub starts `slot` by itself when it has no agent: it's for an open issue it hasn't landed for (issueFor),
// or, whatever became of that, its Runbooks have tasks left, or it leads followers with work or is the lead to hear of an
// open issue no slot is on.
export const startable = (slot, state = hubLog().state()) => Boolean(issueFor(slot, state)) || hasTasks(slot, state) || followersAtWork(state, slot).length > 0 || unslottedOf(state, slot).length > 0;

// What the hub does for a message kept for `slot`, one it starts by itself (startable), with no agent running: { how:
// "resume", on } for a slot started before (on its own machine), { how: "start", on } for one not started yet (the
// repo Mod sync syncs from on Mod sync's machine, else on its lead's machine, else the only machine that runs agents),
// { why } when it waits for something else (with several machines, the user says which), or null when nothing
// starts it.
export function wakeFor(slot, state = hubLog().state()) {
  const s = parseSlot(slot);
  if (!s || state.agents?.[slot]) return null;
  if (!startable(slot, state)) return null;
  const issue = issueFor(slot, state);
  const at = (how, on) => ({ how, on, ...(issue ? { issue: issue.id } : {}) });
  const away = Object.entries(state.throttle?.machines ?? {}).find(([, m]) => (m.away ?? []).some((a) => a.slot === slot));
  if (away) return { why: `${limitedOn(state, away[0]) ? "Claude's usage limit holds" : "memory is short"} on its machine, so it comes back once that clears` };
  if (Object.values(state.throttle?.machines ?? {}).some((m) => (m.ready ?? []).some((a) => a.slot === slot)))
    return { why: "its machine is clear, and the hub is bringing it back" };
  const machine = state.slots?.[slot]?.machine;
  if (machine) return agentMachines().includes(machine) ? at("resume", machine) : { why: `${machine} doesn't run agents now: start it from its Slot view on another machine` };
  // Never started, with nothing to start it on.
  if (!issue && !hasTasks(slot, state)) return null;
  if (issue?.blocked.length) return { why: `${issue.id} waits on ${issue.blocked.join(", ")}, so it starts once that has landed` };
  const sync = modSyncMachine(state, s.repo);
  if (sync && agentMachines().includes(sync)) return at("start", sync);
  const groupLead = state.groups?.[shownGroupOf(state, slotGroupOf(state, slot))]?.lead ?? null;
  const lead = groupLead && groupLead !== slot ? state.slots?.[groupLead]?.machine : null;
  if (lead && agentMachines().includes(lead)) return at("start", lead);
  if (agentMachines().length > 1) return { why: `it hasn't started and more than one machine runs agents (${orList(agentMachines())}): start it with start, naming one, or from Issues` };
  if (!agentMachines().length) return { why: "no machine runs agents yet: switch one on in Settings, Hub, Machines" };
  return at("start", agentMachines()[0]);
}

// What the hub does (wakeFor) for a slot whose agent has a Work Step due while none runs: one it's on now, whose message
// is kept for its next agent. Null when none is, its Runbook is held, its last start failed since that message (the user
// was told, and starts it), it's closed while its PR is watched, or it's the Error Watcher's, which hands on its own.
export function dueStart(slot, state = hubLog().state()) {
  const r = state.slots?.[slot];
  const runbook = r?.plugins?.runbook;
  if (!r || state.agents?.[slot] || r.closed || state.errorWatch?.slot === slot || !onRunbook(runbook) || runbook.held) return null;
  const ats = new Set(state.pending?.[slot] ?? []);
  const handed = state.messages.findLast((m) => m.step && m.to === slot && ats.has(m.at));
  if (!handed || r.failed?.at > handed.at || currentOf(runbook, state, slot)?.address !== handed.step) return null;
  return wakeFor(slot, state);
}

// The slot woken for a message kept for it (wakeFor), or with `step` for its due Work Step (dueStart; nothing done while
// it's being started): started or resumed once the throttle lets it, its agent given the kept messages first. A failure
// is kept on its record. Says what happened, or null when nothing was to be done.
export async function wake(slot, { kept, admit, step = false }) {
  const w = step ? dueStart(slot) : wakeFor(slot);
  if (!w?.how) return null;
  const began = new Date().toISOString();
  try {
    // One not started yet that never held a Runbook is given its issue's.
    if (w.how === "start" && w.issue && !onRunbook(readSlot(slot)?.plugins?.runbook)) return await startIssue(w.issue, { slot, on: w.on, kept, admit });
    const word = await admit({ slot, ...(w.issue ? { issue: w.issue } : {}), on: w.on });
    if (word.held) return `held: ${word.why}, so it starts there once it's clear`;
    return await startOn(slot, w.on, { kept, wait: !step });
  } catch (e) {
    const r = hubLog().state().slots?.[slot];
    if (r && !(r.failed?.at >= began)) writeSlot(slot, { failed: { at: new Date().toISOString(), machine: w.on, why: e.message } });
    throw e;
  }
}

// The slot's agent started on machine `on` for what its Runbooks hold already, nothing added to them. Says what happened.
async function startOn(slot, on, more) {
  if (!readSlot(slot)?.machine) await ready(on);
  const { repo, group } = parseSlot(slot);
  const said = await startSlot(repo, group, on, more);
  return ["running", "starting"].includes(said) ? said : `${said}${offSync(slot, repo, on)}`;
}

// What the hub does for the throttle's ready entry for `slot` (closed or paused for memory, or a start held): { how:
// "resume" } for a slot on its machine, { how: "start", start } for a held start, or null when there's nothing to
// bring back (it has nothing to do, startable, or the issue it was held for closed).
export function bringFor(slot, state = hubLog().state()) {
  const r = Object.values(state.throttle?.machines ?? {}).flatMap((m) => m.ready ?? []).find((x) => x.slot === slot);
  if (!r) return null;
  const s = parseSlot(slot);
  if (r.why === "held") {
    // One on a machine already comes back there for what it holds.
    if (state.slots?.[slot]?.machine) return startable(slot, state) ? { how: "resume" } : null;
    // One held with no issue (a slot moved while it worked on none) starts while it's still in its group.
    if (!r.start?.issue) return s && r.start?.on ? { how: "start", start: r.start } : null;
    const issue = issueOf(state, r.start.issue);
    return issue && issue.state !== "closed" ? { how: "start", start: r.start } : null;
  }
  return s && startable(slot, state) && state.slots?.[slot]?.machine ? { how: "resume" } : null;
}

// The throttle's ready entry for `slot` brought back (bringFor): resumed or started. Says what happened, or null when
// there was nothing to bring back.
export async function bring(slot, { kept, admit }) {
  const b = bringFor(slot);
  if (!b) return null;
  if (b.how === "resume") return resume(slot, { kept });
  if (b.start.issue && !onRunbook(readSlot(slot)?.plugins?.runbook)) return startIssue(b.start.issue, { slot, on: b.start.on ?? null, admitted: true, kept, admit });
  // One that held Runbooks already, or held with no issue (moved while it worked on none): started on its own.
  return `${slot}: ${await startOn(slot, b.start.on, { kept })}`;
}

// The slot's agent brought back on its own machine as Start brings it (startSlot): its worktree made again when it's
// gone, above its shell, its conversation carried on.
export async function resume(slot, { kept }) {
  const s = parseSlot(slot);
  if (!s) throw new Refusal(`${slot} isn't a slot (repo@group).`, 2);
  const on = readSlot(slot)?.machine;
  if (!on) throw new Refusal(`${slot} hasn't started yet: start it from Issues.`, 2);
  const said = await startSlot(s.repo, s.group, on, { kept });
  return said === "running" ? said : `resumed on ${on}${offSync(slot, s.repo, on)}`;
}

// A Lost Agent's slot (server.js lostAgents: herdr-core lost its program and left the machine's shell in its terminal,
// `shell`) brought back on its own machine as Resume brings it, when the hub starts it by itself (startable), told first
// why (`say`, a message from the coordinator kept for its start), held by the throttle like any start when memory is
// short there (`admit`), the shell ended once the new agent can run unless something else runs in it. Any other slot is
// left as it is (null). One that can't come back is flagged instead: the `lost` badge saying why, which its next start clears.
// Says what happened: { slot, said } or { slot, lost: why }.
export const LOST = "lost";
export const LOST_TOLD = "Your agent was lost mid-session (its machine restarted, or its Claude was killed), and the hub resumed this conversation: check where your work stood, then carry on.";
export async function recover(slot, shell, { kept, admit, say }) {
  const s = parseSlot(slot);
  if (!s || !startable(slot)) return null;
  const issue = issueFor(slot);
  const on = readSlot(slot)?.machine;
  const flag = (why) => {
    setBadge(slot, { name: LOST, label: why, tone: "warning" });
    return { slot, lost: why };
  };
  if (!on || !agentMachines().includes(on)) return flag(`${on ?? "its machine"} doesn't run agents now: start it from Issues`);
  const all = listing();
  if (agentRunning(slot, on, all)) return { slot, said: "running" };
  const word = await admit({ slot, ...(issue ? { issue: issue.id } : {}), on });
  if (word.held) return { slot, said: `held: ${word.why}` };
  const t = all.find((x) => x.address === shell);
  const idle = t && atRest(t);
  await say(slot, LOST_TOLD);
  try {
    return { slot, said: await startSlot(s.repo, s.group, on, { kept, replaces: idle ? String(shell).split("/").pop() : null }) };
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    return flag(`couldn't resume: ${e.message}`);
  }
}

// A Claude started in a slot's space outside Coordinator (terminal `local` on machine `on`), taken on: the hub
// prepares the slot there as for any start, then the same conversation carries on as the slot's agent in the tab it's
// in, above the slot's shell (a new one when it ran in that), whose start ends the old terminal once it can run (a start
// that can't leaves it running). `leaving`: other terminals about to end.
export async function adopt(local, slot, on, { kept, leaving = [] }) {
  const s = parseSlot(slot);
  if (!s) throw new Refusal(`${slot} isn't a slot (repo@group).`, 2);
  const address = addressOn(on, local);
  const old = listing().find((t) => t.address === address);
  if (!old) throw new Refusal(`There's no terminal ${local} on ${on}.`, 2);
  const { session, folder } = JSON.parse(await coordOn(on, ["session", local, "--slot", slot], 60));
  const full = fullOf(s.repo);
  const { given } = await prepare(slot, full, on, { kept });
  const carried = openAgent(slot, on, folder, agentArgv(true, session, local), { near: old, leaving: [address, ...leaving] });
  await settle(slot, on, carried, kept, given);
  return { slot, machine: on, session, folder };
}

// What closing the slot would lose, read on its machine (machineOf): { gone } or { dirty, unpushed, unlanded, main };
// on no machine, nothing: { machine: null, gone: true }.
export async function lose(slot, on = null) {
  const machine = machineOf(slot, on);
  if (!machine) return { machine: null, gone: true };
  return { machine, ...(await stepsOn(machine).slotState({ name: slot })) };
}

const COUNTS = ["dirty", "unpushed", "unlanded"];
const holds = (state) => COUNTS.map((k) => `${state[k] ?? 0} ${k}`).join(", ");

// The slot closed completely: its space's terminals ended, its agent's included, its worktree removed (forced over what
// the user was shown), its branch deleted when nothing on it is unlanded (else kept; with `pushed`, deleted too when
// nothing on it is unpushed, the remote branch holding its work named in `remote`), and the slot taken out of State
// (groups.js dropSlot). One on no machine (machineOf finds none) is only taken out; one kept for a watched landing PR
// says so (`waiting`). Refused when the worktree now holds more than `shown` said, and for the Error Watcher's slot.
export async function close(slot, shown, on = null, { pushed = false } = {}) {
  if (hubLog().state().errorWatch?.slot === slot) throw new Refusal(`${slot} is the Error Watcher's: it isn't closed.`, 4);
  const machine = machineOf(slot, on);
  let ended = 0;
  let removed = false;
  let branch = null;
  let remote = null;
  if (machine) {
    const state = await lose(slot, machine);
    if (!state.gone && COUNTS.some((k) => (state[k] ?? 0) > (shown?.[k] ?? 0)))
      throw new Refusal(`${slot}'s worktree holds more than you were shown: ${holds(state)}, and closing loses what isn't pushed. Look again before closing it.`, 3);
    ended = closeSpace(slot, machine);
    remote = !state.gone && state.unlanded ? state.remote ?? null : null;
    branch = !state.gone && (!state.unlanded || (pushed && remote && !state.unpushed)) ? state.branch ?? null : null;
    if (!state.gone) await stepsOn(machine).removeWorktree({ main: state.main, path: state.path, force: Boolean(state.dirty), branch });
    removed = !state.gone;
    await readWorktrees(machine);
  }
  // A landing PR still watched keeps the slot, on no machine, until it settles (land.js settle drops it then).
  const waiting = hubLog().state().landings?.[slot]?.url ?? null;
  if (waiting) writeSlot(slot, { machine: null, closed: new Date().toISOString() });
  else groups.dropSlot(slot);
  return { slot, machine, ended, removed, branch: branch ? "deleted" : "kept", ...(remote ? { remote } : {}), ...(waiting ? { waiting } : {}) };
}

// The machine a slot is on: its record's, else `on` (where the user saw its space), else the machine whose worktrees
// the hub read hold its worktree (WORKTREE), for a slot State has on no machine.
function machineOf(slot, on = null) {
  const machine = readSlot(slot)?.machine ?? on;
  if (machine) return machine;
  const p = parseSlot(slot);
  const at = p && `/${WORKTREE(p.repo, p.group)}`;
  return Object.entries(hubLog().state().worktrees ?? {}).find(([, ws]) => at && ws.some((w) => w.path.endsWith(at)))?.[0] ?? null;
}

// A follower closed by its group's lead, as close does, only with nothing on it unpushed: refused for a slot that
// isn't `lead`'s follower, and for a worktree holding uncommitted files or commits on no remote branch, which only the
// user's Close loses. Work pushed but not landed stays on its remote branch (named in the answer's `remote`), its
// worktree and local branch removed. Its landing is taken out of the Landing Queue first (`landings`, land.js
// withdraw), refused while it's landing now.
export async function closeFollower(slot, lead, landings) {
  const state = hubLog().state();
  const p = parseSlot(slot ?? "");
  const listed = p && (state.groups?.[p.group]?.repos ?? []).includes(p.repo);
  const leads = listed ? state.groups?.[slotGroupOf(state, slot)]?.lead ?? null : null;
  if (!lead || slot === lead || leads !== lead) throw new Refusal(`${slot} isn't a follower of yours: a lead closes only its own group's followers.`, 4);
  const machine = machineOf(slot);
  let held = { gone: true };
  if (machine) {
    held = await lose(slot, machine);
    if (!held.gone && (held.dirty || held.unpushed))
      throw new Refusal(`${slot}'s worktree holds work on no remote branch (${held.dirty ?? 0} uncommitted files, ${held.unpushed ?? 0} commits not pushed): have it commit and push (push) or land, or tell the user, whose Close alone loses it.`, 3);
  }
  const withdrawn = landings.withdraw(p.repo, slot);
  const closed = await close(slot, { unlanded: held.gone ? 0 : held.unlanded }, machine, { pushed: true });
  return { ...closed, ...(withdrawn ? { withdrawn } : {}) };
}

// The slot moved to machine `to`: its space's terminals ended on its machine, its branch pushed so its commits go
// with it, its worktree made on `to` from origin's branch, the old one removed (its branch kept there), and a fresh
// agent started on `to` opening with the task (its Claude conversation stays behind), whatever its issue waits on now,
// since it was at work already. What would refuse it does before anything ends: more uncommitted files than
// `shown.dirty`, a branch that can't be pushed, or one `to` can't take. Only what its agent did since then can still
// stop it, leaving the slot on its machine with its worktree, for Resume. Says what happened.
export async function move(slot, to, { shown = {}, task = "", kept, admit }) {
  const s = parseSlot(slot);
  if (!s) throw new Refusal(`${slot} isn't a slot (repo@group).`, 2);
  const from = readSlot(slot)?.machine;
  if (!from) throw new Refusal(`${slot} isn't on any machine: start it on ${to} with start instead.`, 2);
  if (from === to) throw new Refusal(`${slot} is on ${to} already.`, 2);
  machineFor(to);
  const full = fullOf(s.repo);
  const uncommitted = (state) => {
    if (!state.gone && (state.dirty ?? 0) > (shown.dirty ?? 0))
      throw new Refusal(`${slot}'s worktree on ${from} has ${state.dirty} uncommitted files, and moving loses them: have its agent commit them, or send again with dirty ${state.dirty} once the user agrees to lose them.`, 3);
  };
  const held = await lose(slot);
  uncommitted(held);
  await ready(to);
  if (!held.gone) {
    const { branch } = await pushSlot(slot);
    await worktree(full, slot, to, { branch, follow: true, check: true });
  }
  closeSpace(slot, from);
  // Read again with its agent ended, which may have changed it since.
  const state = await lose(slot);
  uncommitted(state);
  if (!state.gone) {
    // Its worktree on `to` on the branch it's on now (its agent may have switched).
    const { branch } = await pushSlot(slot);
    if (branch && branch !== readSlot(slot)?.branch) writeSlot(slot, { branch });
    await worktree(full, slot, to, { follow: true });
    await stepsOn(from).removeWorktree({ main: state.main, path: state.path, force: Boolean(state.dirty) });
    await readWorktrees(from);
  }
  // On no machine, so its start on `to` is a fresh agent's, not its old conversation carried on.
  writeSlot(slot, { machine: null });
  const told = [`Moved from ${from} to ${to}.`, task].filter(Boolean).join("\n\n");
  const said = await bringUp(slot, to, { issue: issueFor(slot)?.id ?? null, task: told, kept, admit });
  return `moved from ${from} to ${to}: ${said}`;
}

// Worktrees ---------------------------------------------------------------------------------------------------------

const short = (full) => full.split("/").pop();
// Whether the hub reaches a machine: one agents run on, or its own computer.
const reaches = (machine) => Boolean(machine) && (agentMachines().includes(machine) || isSelf(machine));

// The worktrees of the hub's repos on each machine agents run on (or `only` that one), read there and kept in State
// when they changed; a machine that can't be read keeps what it had. { [machine]: how many | { error } }.
export async function readWorktrees(only = null) {
  const out = {};
  const listed = new Set(repoList.list());
  for (const m of only ? [only] : agentMachines()) {
    try {
      const worktrees = (await stepsOn(m).worktrees({ development: devFolder() })).filter((w) => listed.has(w.repo));
      if (JSON.stringify(hubLog().state().worktrees?.[m] ?? null) !== JSON.stringify(worktrees)) hubLog().append({ type: "worktrees.read", machine: m, worktrees });
      out[m] = worktrees.length;
    } catch (e) {
      out[m] = { error: e.message };
    }
  }
  return out;
}

// What a folder on a machine is ({ repo, path, branch, main }), or null when it isn't in a git repo or the hub
// doesn't reach that machine.
export const whatIs = async (machine, folder) => (reaches(machine) ? stepsOn(machine).whatIs({ folder }) : null);

// The machine's steps, when the hub reaches it.
function stepsThere(machine) {
  if (!reaches(machine)) throw new Refusal(`${machine || "That computer"} doesn't run agents, so the hub doesn't reach it: switch it on in Settings, Hub, Machines.`, 2);
  return stepsOn(machine);
}

// What deleting a worktree would lose: { gone } or { path, dirty, unpushed, main }.
export const worktreeState = async (machine, path) => stepsThere(machine).worktreeState({ path });

// The terminals on `machine` working in a folder (started there, or in a space one of them is in).
function terminalsIn(machine, path, all = listing()) {
  const here = all.filter(onMachine(machine));
  const inside = (t) => [t.cwd, t.foreground?.cwd].some((c) => c && (c === path || c.startsWith(`${path}/`)));
  const spaces = new Set(here.filter(inside).map((t) => t.labels?.[SPACE]).filter(Boolean));
  return here.filter((t) => inside(t) || spaces.has(t.labels?.[SPACE]));
}

// Why a worktree can't be taken on into `group`, or null when it can.
function takeOnRefusal(w, group) {
  if (!w.branch) return `${w.path} has no branch checked out (a detached HEAD): check one out there first.`;
  return groups.idOf(group) ? null : groupNameError(group);
}

// A worktree on `machine` taken on as a slot of its repo on the branch it's on, placed as every slot is (groups.js
// place: its address and folder named for its branch), working in `group` (made when there's none; the default group
// when none is named): any shell in its space ended, moved into the slot layout, the slot recorded on that machine,
// and its space opened there with a shell, no agent until Resume. Refused while a program runs in it; a space
// herdr-core refuses is a failed start, the slot kept for Resume. Its slot.
export async function take(machine, path, group = null) {
  const w = await whatIs(machine, path);
  if (!w) throw new Refusal(`${path} isn't in a git repo on ${machine}: only a worktree of one of the hub's repos can be a slot.`, 2);
  if (w.main) throw new Refusal(`${w.path} is ${short(w.repo)}'s main checkout: a slot has a worktree of its own. Start an agent on ${short(w.repo)} from Repos instead.`, 2);
  if (!repoList.list().includes(w.repo)) throw new Refusal(`${w.repo} isn't on the hub's list of repos: add it in Repos first.`, 2);
  group ||= DEFAULT_GROUP;
  const refused = takeOnRefusal(w, group);
  if (refused) throw new Refusal(refused, 2);
  const name = short(w.repo);
  const inIt = terminalsIn(machine, w.path);
  if (inIt.some((t) => t.status))
    throw new Refusal("A program is running in it: end it first. Its worktree moves into the slot's place, and a Claude there couldn't carry its conversation over.", 3);
  const into = groups.idOf(group) ?? groups.create({ name: group }).id;
  const id = groups.placeId(hubLog().state(), name, w.branch);
  for (const t of inIt) hc("kill", t.address);
  const { folder } = await stepsThere(machine).moveWorktree({ path: w.path, repo: name, group: id });
  const slot = groups.place(name, w.branch, id);
  if (into !== DEFAULT_GROUP) groups.moveSlot(slot, into);
  writeSlot(slot, { machine, ...(readSlot(slot)?.failed ? { failed: null } : {}) });
  await readWorktrees(machine);
  try {
    openTab(slot, machine, folder);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    failStart(slot, machine, e.message);
  }
  return { slot, machine, folder };
}

// A worktree with no space open deleted, forced over what the user was shown would be lost and refused when it holds
// more now, its branch deleted with it unless `keepBranch`.
export async function deleteWorktree(machine, path, shown, { keepBranch = false } = {}) {
  const state = await worktreeState(machine, path);
  if (state.gone) return { removed: false };
  if (terminalsIn(machine, state.path).length) throw new Refusal(`${path} is open in a space: close it first.`, 3);
  if ((state.dirty ?? 0) > (shown?.dirty ?? 0) || (state.unpushed ?? 0) > (shown?.unpushed ?? 0))
    throw new Refusal(`${path} changed since you looked: it holds ${state.dirty} uncommitted, ${state.unpushed} unpushed now. Look again before deleting it.`, 3);
  const branch = keepBranch ? null : (await whatIs(machine, state.path))?.branch ?? null;
  await stepsOn(machine).removeWorktree({ main: state.main, path: state.path, force: true, branch });
  await readWorktrees(machine);
  return { removed: true };
}

// Removing a machine or a repo ---------------------------------------------------------------------------------------

// What a removal reaches: a machine's ({ machine }) or a repo's ({ repo: its short name }).
const within = (scope) => ({
  slot: (key, r) => Boolean(r.machine) && ("machine" in scope ? r.machine === scope.machine : key.split("@")[0] === scope.repo),
  worktree: (w) => ("machine" in scope ? repoList.list().includes(w.repo) : short(w.repo) === scope.repo),
});
const startedIn = (scope) => Object.entries(hubLog().state().slots ?? {}).filter(([k, r]) => within(scope).slot(k, r));

// { live: [slot], unreachable: [machine], slots: [{ slot, machine, path, state }], worktrees: [{ machine, repo, path,
// branch, state }] }: its slots whose agents run, else each of its started slots' worktrees and its other worktrees on
// the machines it reaches, with what removing each would lose (a machine out of reach: none read there).
export async function tied(scope) {
  const all = listing();
  const live = startedIn(scope).filter(([k, r]) => busy(slotTerminals(k, r.machine, all))).map(([k]) => k);
  if (live.length) return { live, unreachable: [], slots: [], worktrees: [] };
  const machines = "machine" in scope ? [scope.machine] : agentMachines();
  const read = Object.fromEntries(await Promise.all(machines.map(async (m) => {
    try {
      return [m, await stepsOn(m).worktrees({ development: devFolder() })];
    } catch {
      return [m, null];
    }
  })));
  const unreachable = machines.filter((m) => !read[m]);
  const slots = [];
  for (const [slot, r] of startedIn(scope).filter(([, r]) => !unreachable.includes(r.machine))) {
    const [repo, group] = slot.split("@");
    const path = `~/${WORKTREE(repo, group)}`;
    const state = await worktreeState(r.machine, path);
    if (!state.gone) slots.push({ slot, machine: r.machine, path, state });
  }
  const taken = new Set(slots.map((s) => `${s.machine}|${s.state.path}`));
  const worktrees = [];
  for (const w of machines.flatMap((m) => (read[m] ?? []).map((w) => ({ machine: m, ...w }))).filter((w) => within(scope).worktree(w) && !taken.has(`${w.machine}|${w.path}`))) {
    const state = await worktreeState(w.machine, w.path);
    if (!state.gone) worktrees.push({ ...w, state });
  }
  return { live, unreachable, slots, worktrees };
}

// Its slots' spaces closed and, when `remove`, the worktrees the user was shown (`shown`, as tied said) removed,
// branches kept: refused while an agent runs, or when one holds more than it showed, before anything changes.
async function clear(scope, shown, remove) {
  const all = listing();
  const live = startedIn(scope).filter(([k, r]) => busy(slotTerminals(k, r.machine, all))).map(([k]) => k);
  if (live.length) throw new Refusal(`Agents are still running: ${live.join(", ")}. Stop them first.`, 3);
  const going = [];
  for (const w of remove ? [...(shown?.slots ?? []), ...(shown?.worktrees ?? [])] : []) {
    const now = await worktreeState(w.machine, w.path);
    if (!now.gone) going.push({ w, now });
  }
  const more = going.find(({ w, now }) => now.dirty > (w.state?.dirty ?? 0) || now.unpushed > (w.state?.unpushed ?? 0));
  if (more) throw new Refusal(`${more.w.path} on ${more.w.machine} changed since you looked. Look again before removing it.`, 3);
  for (const [slot, r] of startedIn(scope)) closeSpace(slot, r.machine);
  for (const { w, now } of going) await stepsOn(w.machine).removeWorktree({ main: now.main, path: now.path, force: true });
}

// A machine agents run on removed, as decided on what `shown` (tied) said: its slots' spaces closed, its worktrees
// removed when `remove`, the hub's key taken off it (never the hub's own
// computer), and then forgotten by the hub.
export async function removeMachine(machine, shown, { remove = false } = {}) {
  await clear({ machine }, shown, remove);
  if (!isSelf(machine)) {
    try {
      await stepsOn(machine).unauthorize({ key: hubKey() });
    } catch {}
  }
  return forgetMachine(machine);
}

// A repo (org/repo) taken off the hub's list, as decided on what `shown` said.
export async function removeRepo(full, shown, { remove = false } = {}) {
  await clear({ repo: short(full) }, shown, remove);
  return repoList.remove(full);
}

// Setup checks -------------------------------------------------------------------------------------------------------

// The check run with the PATH the user's own login shell sets there (COORD_SHELL: another shell, for tests), so tools
// are found as they'd find them.
const CHECK_HERE = `s="\${COORD_SHELL:-\${SHELL:-/bin/sh}}"; p=$("$s" -lic 'printenv PATH' 2>/dev/null </dev/null | tail -n 1)
[ -n "$p" ] && PATH="$p:$PATH"; export PATH
${CHECK}`;

// A machine checked (one agents run on, or the hub's own computer): what it lacks kept in State (`checks`, by
// machine), and answered: { problems, github, at }. One out of reach is said so.
export async function check(machine, said = (problems) => problems) {
  let problems;
  try {
    if (!reaches(machine)) throw new Error(`${machine || "that computer"} doesn't run agents`);
    problems = problemsOf(valuesOf(await shellOn(machine, CHECK_HERE, [devFolder(), TRUSTED])));
  } catch (e) {
    problems = [{ id: "reach", level: "error", say: `Coordinator couldn't run a check there (${e.message.split("\n").pop()}).`, fix: "Make sure the machine is connected in Herdr's Settings, Machines, then check again." }];
  }
  const kept = checkOf(said(problems), Date.now());
  hubLog().append({ type: "checks.read", machine, check: kept });
  return kept;
}

// Node installed on the machine as its check says to (Homebrew on a Mac, nvm on Linux), on the user's click: the
// check's own command run in the user's login shell there, from the hub's SSH login, then the machine checked again
// and, with Node there, coord brought onto it. One that fails (a password asked for, say) is said on Node's problem,
// which then asks the user to run it themselves. { installed, why?, check, coord? }.
const INSTALL_SECONDS = 420;
const withoutAction = ({ action, ...p }) => p;
export async function installNode(machine) {
  const node = (await check(machine)).problems.find((p) => p.id === "node");
  if (!node) return { installed: true, check: hubLog().state().checks?.[machine] };
  if (node.action !== "install") throw new Refusal(`Node can't be installed on ${machine} from here: ${node.fix}`, 3);
  let why = null;
  try {
    await loginShellOn(machine, node.cmd, INSTALL_SECONDS);
  } catch (e) {
    why = e.message.split("\n").pop() || "it failed";
  }
  const after = await check(machine, (problems) => (why ? problems.map((p) => (p.id === "node" ? { ...withoutAction(p), say: `${p.say} Installing it from here failed (${why}), as it may need your password: run the command yourself in a shell there.` } : p)) : problems));
  if (after.problems.some((p) => p.id === "node")) return { installed: false, why: why ?? "Node still isn't found there after installing it.", check: after };
  return { installed: true, check: after, ...(isSelf(machine) ? {} : { coord: await updateMachine(machine) }) };
}

// Herdr's worktrees folder trusted in Claude's settings on the machine (the user's click is the answer), then checked
// again.
export async function trust(machine) {
  await stepsThere(machine).trust();
  return check(machine);
}

// The machine checked, refused with what it lacks when that stops agents working there.
export async function ready(machine) {
  let errors = (await check(machine)).problems.filter((p) => p.level === "error");
  if (errors.some((p) => p.id === "login") && !isSelf(machine)) {
    const carry = await restartLogin(machine);
    if (carry.length) spawn(process.execPath, [live("hub/hub-run.js"), "machine", "relogin", machine, "--carry", carry.join(",")], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "" } }).unref();
    errors = (await check(machine)).problems.filter((p) => p.level === "error");
  }
  if (errors.length) throw new Refusal(`${machine} isn't ready: ${errors.map((p) => p.say).join(" ")}`, 3);
}

// A machine whose herdr-core runs in a macOS login that has ended (a core started in a desktop login outlives its
// logout, and nothing it starts can look up its user or reach the keychain): its core restarted from the hub's SSH
// login and the login read again there. The terminals it had, each still in the old login: their addresses.
export async function restartLogin(machine) {
  if (isSelf(machine)) throw new Refusal(`${machine} is the hub's own computer: Herdr gives its herdr-core your new login when you log in there.`, 2);
  const before = listing().filter(onMachine(machine)).map((t) => t.address);
  await restartCore(machine);
  if (!JSON.parse(await coordOn(machine, ["stats"], 60)).login)
    throw new Refusal(`herdr-core on ${machine} was restarted from the hub's SSH login, but what it starts still can't look up your user there.`, 3);
  return before;
}

// The terminal at `address` once it isn't working: herdr-core's own wait, for as long as its turn takes. False once
// it has ended.
async function idle(address) {
  for (;;) {
    const t = listing().find((x) => x.address === address);
    if (!t) return false;
    if (t.status?.state !== "working") return true;
    await new Promise((resolve) => execFile(HC(), ["wait", address, "--timeout", "600"], () => resolve()));
  }
}

// The machine's login restarted (restartLogin, unless `carry` names the terminals it already left behind), then each
// slot's agent among those terminals carried onto the new login as Take it on carries one (adopt: its conversation on
// in its tab, the old terminal ended), each once it isn't working. { machine, agents, missed, shells }:
// what became of each agent, those of them not carried on, and the other terminals left in the old login.
export async function relogin(machine, { kept, carry = null }) {
  const old = carry ?? (await restartLogin(machine));
  const all = listing().filter((t) => old.includes(t.address));
  const agents = all.filter((t) => t.status && agentSlotOf(t));
  // A slot's shell nothing runs in is only a prompt in the old login: ended once a new one is in its place.
  const shells = all.filter((t) => t.labels?.[LABEL.shell] && atRest(t));
  const leaving = shells.map((t) => t.address);
  const done = await Promise.all(agents.map(async (t) => {
    const s = agentSlotOf(t);
    const slot = slotName(s.repo, s.group);
    try {
      if (!(await idle(t.address))) return { said: `${slot}: ended before it could be restarted` };
      await adopt(t.address.slice(t.address.indexOf("/") + 1), slot, machine, { kept, leaving });
      return { said: `${slot}: restarted, its conversation carried on`, carried: true };
    } catch (e) {
      return { said: `${slot}: not restarted (${e.message})` };
    }
  }));
  const stuck = [];
  for (const t of shells) {
    try {
      openTab(t.labels[LABEL.shell], machine, t.cwd, { leaving });
      hc("kill", t.address);
    } catch (e) {
      report(`${t.labels[LABEL.shell]}'s shell`, e);
      stuck.push(t);
    }
  }
  return { machine, agents: done.map((d) => d.said), missed: done.filter((d) => !d.carried).map((d) => d.said), shells: all.filter((t) => !agents.includes(t) && (!shells.includes(t) || stuck.includes(t))).map((t) => t.address) };
}
