// Runbook, its hub side (hub/features.js): what moves a slot's Runbook on. After any change to it, each Step due is
// begun: the Work Step begun is handed to the slot's agent (in the answer to its own change, else told to it as a
// message naming the Step, for which `watchAgents` starts a slot with no agent: work.js dueStart), and each Step
// Coordinator runs itself (Script, Action, a Lane handed to a slot) is launched, by the action `run` in a process of its own. A change the user makes to the
// Step its agent is on is told to it too, as is, once, what's added that waits behind what it's on. Begun as the user,
// so a change racing it is refused by the model, never begun (or launched) twice.
//
// A Wait Step waits on what `with.for` names: the user, who closes it; its issue's plan approved after it began
// ("plan"); another slot's Step finished ("step": `with.slot`, `with.step`); or a Feature's own kind
// (shared/waits.js), over as that kind says. A Step `run` marked waiting waits on
// what it names: a script's review ("review"), run again once the user decided; their click on one run of it ("once") or
// their word on its output (`{ output }`), which the Scripts Feature carries out; or a slot its Lane was handed to
// (`{ slot }`), closed once that slot's Runbook is done. A running Step names the process running it (`pid`), so one whose
// process is gone (killed, or its hub's server stopped under it) is seen, whatever hub's server runs then: run again when
// that's safe, else failed, saying it was cut off, and never run by two at once. All are watched with the agents
// (`watchAgents`), from State in memory; what's over is closed by `coord feature runbook` as the user, or run again, in a process of its own.
// What follows a change is several parts (a Step closed, the next begun, its agent told, a document put up), and the
// process making them may end between any two. So each is kept in State until it's done: a Step due that nothing began (or
// due by State alone, such as a value its `if` waited on), and one begun, or finished by another than its agent, that's
// still `owed` (shared/runbook.js) its agent's being told or its document put up. Whatever stood so for START_MS is seen
// to by the action `begin`. The message telling an agent takes off what it tells in its own Event, so it's told once.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hubLog } from "../worker/hub-log.js";
import { changeFeature } from "../worker/records.js";
import { workOn } from "../worker/issues.js";
import { recordPlan } from "./docs.js";
import { alive } from "../worker/lock.js";
import { CUT } from "../worker/server-link.js";
import { Refusal } from "../worker/refusal.js";
import { parseIssue, parseSlot, slotGroupOf } from "../shared/shared.js";
import { due, next, bound, itemAt, onRunbook, agentsStep } from "../shared/runbook.js";
import { waitOf, waitOver } from "../shared/waits.js";
import { leftOpen } from "../shared/derive.js";
import { scriptIn } from "../shared/feature-scripts.js";
import { libraryOf } from "../shared/feature-templates.js";
import { currentOf, owedOf, stepText, treeOf, finishedText, queuedText, issueFor, goalIssueOf, landingEnded, roleOf, factsOf } from "../shared/feature-runbook.js";
import { limitedOn, refused } from "../shared/feature-limit.js";
import { changesWatcher, tellChanges } from "./runbook-changes.js";
import { placeSlot, freeBranch, dueStart } from "./work.js";
import { scriptFor, runFor, endOf } from "./feature-scripts.js";
import { listed } from "./feature-led.js";

const runbookOf = (state, slot) => state.slots?.[slot]?.plugins?.runbook;
const RUN = fileURLToPath(new URL("./hub-run.js", import.meta.url));
// How long what's asked of a process is left to it before it's asked again.
const AGAIN_MS = 60_000;
const AS_USER = { ...process.env, COORD_AS_SLOT: "" };
// How long a process launched for a Step has to take it up, and one that made a Step due to begin it.
const START_MS = 30_000;
// The actions run again when they're cut off, since doing one twice does no harm (a message at worst said twice), and how
// many times at most.
const AGAIN = ["message", "settle", "finish", "clear", "wake"];
const TRIES = 3;
const CUT_OFF = "it was cut off as it ran: the hub lost the process running it, so it may have done some or all of its work";

// The Step at `address` of a slot's Runbook, launched: run by `run` in a process of its own.
let launch = (slot, address) => {
  const p = spawn(process.execPath, [RUN, "feature", "runbook", slot, "--action", "run"], { detached: true, stdio: ["pipe", "ignore", "ignore"], env: AS_USER });
  p.stdin.end(JSON.stringify({ address }));
  p.unref();
};
// For tests: what launches a Step instead.
export const setLaunch = (f) => (launch = f);

// The slot started for the Work Step due for its agent, in a process of its own.
let start = (slot) => spawn(process.execPath, [RUN, "slot", "wake", slot, "--step"], { detached: true, stdio: "ignore", env: { ...AS_USER, HC_TERMINAL_ID: "" } }).unref();
// For tests: what starts a slot instead.
export const setStart = (f) => (start = f);

// The slot's issue (`slots.<slot>.issue`) kept as the Goal it's on says (goalIssueOf), written only here as its
// Runbook changes; left as it is while it's on nothing, or on what no issue was added for.
export function followGoal(slot) {
  const state = hubLog().state();
  const id = goalIssueOf(state, slot);
  if (!id || state.slots?.[slot]?.issue === id) return;
  const { repo, slug } = parseIssue(id);
  if (state.issues?.[repo]?.[slug]) workOn(slot, id);
}

// The slot's due Steps begun, and its agent handed the Work Step it's on now, if that's new.
export async function handOver(slot, { send }) {
  if (!begin(slot)) return { handed: false };
  const now = hubLog().state();
  const { text, more } = word(runbookOf(now, slot), now, slot, true);
  await send(slot, text, more);
  return { handed: true };
}

// What the slot's agent is told now, from Coordinator: { finished, text, more }: each task finished since its Runbook was
// `before` by anything but itself, then where it stands, with the Work Step it hands over when one was begun (`handed`),
// and which Steps that tells it of (messages.js send).
function word(before, now, slot, handed) {
  const runbook = runbookOf(now, slot);
  const finished = finishedText(before, runbook, now, slot);
  const on = currentOf(runbook, now, slot);
  const over = (a) => ["done", "skipped"].includes(before?.states?.[a]?.state);
  const given = owedOf(runbook, now, slot).filter((x) => (x.state === "running" ? handed && x.address === on?.address : !over(x.address))).map((x) => x.address);
  return { finished, text: `${finished}${stepText(runbook, now, slot, { last: !finished })}`, more: { ...(handed && on ? { step: on.address } : {}), ...(given.length ? { given } : {}) } };
}

// Begins each Step due on the slot's Runbook, launching each Coordinator runs; whether a Work Step was begun. Read
// again after each pass, so what a pass makes due (a Wait failing as it begins, its fix Step) is begun too; then the
// slot's issue follows the Goal it's on now.
function begin(slot) {
  let handed = false;
  for (let begun = true; begun; ) {
    begun = false;
    const state = hubLog().state();
    const runbook = runbookOf(state, slot);
    if (!onRunbook(runbook)) return handed;
    const tree = treeOf(runbook, state, slot);
    for (const x of due(tree)) {
      try {
        changeFeature(slot, "runbook", { begin: x.address, owes: true, ...(agentsStep(x) || x.kind === "wait" ? {} : { pid: 0 }) });
      } catch (e) {
        if (!e.refused) throw e;
        continue;
      }
      begun = true;
      if (agentsStep(x)) handed = true;
      else if (x.kind === "wait" && x.with?.for === "document") review(slot, x.address);
      else if (x.kind !== "wait") launch(slot, x.address);
    }
  }
  followGoal(slot);
  return handed;
}

// A Wait on a document begun: the document its Step names put before the user for review on its issue (the one it was
// added for, else the slot's: issueFor; a plan recorded by the slot, approved from its page, the popup or the console);
// one that isn't there fails the Wait. Nothing once it's done, by whichever process.
const review = (slot, address) => hubLog().locked(() => {
  const state = hubLog().state();
  const x = owedOf(runbookOf(state, slot), state, slot).find((o) => o.address === address);
  if (!x) return;
  const issue = issueFor(state, slot, treeOf(runbookOf(state, slot), state, slot), x);
  const name = String(x.with?.document ?? "").trim();
  try {
    if (!issue) throw new Refusal(`${slot} works on no issue, so it has no document to review.`, 3);
    if (!name || /[{}]/.test(name)) throw new Refusal("The Wait names no document: give its name (with.document), such as an earlier Step's {id.result}.", 2);
    recordPlan({ slug: issue, target: name, name: x.with?.title ?? name, by: slot, review: true });
    changeFeature(slot, "runbook", { given: [address] });
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    changeFeature(slot, "runbook", { fail: address, why: e.message });
  }
});

// What the slot's Steps at `given` owed noted as done, unless it was already.
function told(slot, given) {
  const { states } = runbookOf(hubLog().state(), slot) ?? {};
  if (!given.every((a) => states?.[a]?.owed)) return;
  try {
    changeFeature(slot, "runbook", { given });
  } catch (e) {
    if (!e.refused) throw e;
  }
}

// How the slot's landing since `since` stands, for an Action Step waiting on it: "landed", null while it waits (in its
// Landing Queue, or a PR open), else why it won't land without the agent (withdrawn, a rebase, a PR closed, refused).
const STOPPED = { rebase: "its branch needs a rebase onto the default branch first", withdrawn: "it was taken out of its Landing Queue", lost: "its landing process was lost", closed: "its PR was closed without merging", refused: "the hub couldn't land it" };
export function landingOf(state, slot, since) {
  const l = state.slots?.[slot]?.landing;
  if (!l || !l.at || l.at < since || ["waiting", "pr"].includes(l.state)) return null;
  if (l.state === "landed") return "landed";
  return `${STOPPED[l.state] ?? `its landing is ${l.state}`}${l.note ? `: ${l.note}` : ""}`;
}

// Whether a running Step's wait is over, from State (`tree` the slot's Runbook, for the issue a Wait is for).
export function over(state, slot, x, tree) {
  if (x.waiting === "review") {
    const { item } = scriptIn(state, slot, x.with?.script);
    return !item?.proposed || Boolean(item.approved);
  }
  // Waiting for the user's click on its run, it goes on by itself only once there's no such script to run; waiting on
  // them for its output, never.
  if (x.waiting === "once") return !scriptIn(state, slot, x.with?.script).item?.approved;
  if (x.waiting?.output) return false;
  if (x.waiting?.slot) {
    const other = runbookOf(state, x.waiting.slot);
    return onRunbook(other) && next(treeOf(other, state, x.waiting.slot)).done;
  }
  if (x.waiting?.landing) return landingOf(state, slot, x.at) === "landed";
  if (waitOf(x)) return Boolean(waitOver(state, slot, x));
  const w = x.with ?? {};
  if (w.for === "document") {
    const [repo, slug] = (issueFor(state, slot, tree, x) ?? "").split("#");
    const p = (state.issues?.[repo]?.[slug]?.plans ?? []).find((q) => q.target === w.document);
    // Approved since the Wait began, or before it, of the document as it stands: its newest version, approved after
    // that was published (a republish in place sets its time anew).
    const v = state.docs?.[repo]?.[slug]?.[w.document]?.versions?.at(-1);
    const a = p?.approved;
    return Boolean(a?.at && (a.at >= x.at || (v && a.version === v.n && a.at >= v.at)));
  }
  if (w.for === "plan") {
    const [repo, slug] = (issueFor(state, slot, tree, x) ?? "").split("#");
    return (state.issues?.[repo]?.[slug]?.plans ?? []).some((p) => p.approved?.at && p.approved.at >= x.at);
  }
  if (w.for === "step") return ["done", "skipped"].includes(runbookOf(state, w.slot)?.states?.[w.step]?.state);
  return false;
}

// Whether the slot's Runbook has a running Wait on the document `name`.
export function waitingOn(state, slot, name) {
  const runbook = runbookOf(state, slot);
  if (!onRunbook(runbook)) return false;
  try {
    return next(treeOf(runbook, state, slot)).running.some((x) => x.kind === "wait" && x.with?.for === "document" && x.with.document === name);
  } catch {
    return false;
  }
}

// Whether a running Step is one no process runs any more: the one that took it up gone, or none taking it up in time.
// Never one that waits on something, nor one begun before its process was kept.
const cutOff = (x, now) => x.pid !== undefined && (!x.waiting || x.waiting === "run") && (x.pid ? !alive(x.pid) : now - Date.parse(x.at) > START_MS);

// Each slot's running Steps whose wait is over, or that were cut off (`now`, in ms), as [slot, address, how, with]:
// "run" again for a script reviewed or a Step cut off, else
// "close", with what a Feature's kind of Wait closes with ({ note, result? }).
export function waitsOver(state, now = Date.now()) {
  return Object.entries(state.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!onRunbook(runbook)) return [];
    try {
      const tree = treeOf(runbook, state, slot);
      const all = next(tree).running;
      const running = all.filter((x) => x.kind === "wait" || x.waiting);
      // One waiting to clear its agent runs again once its turn is over, or its agent gone.
      const agent = state.agents?.[slot];
      const clearing = running.filter((x) => x.waiting?.clear && (!agent || agent.status === "idle" || agent.status === "done"));
      // A landing that stopped short fails its Step, so its fix Step has the agent land again.
      const stopped = running.filter((x) => x.waiting?.landing).map((x) => [x, landingOf(state, slot, x.at)]).filter(([, l]) => l && l !== "landed");
      return [
        ...all.filter((x) => cutOff(x, now)).map((x) => [slot, x.address, x.kind === "wait" ? "close" : "run", { note: `Not finished: ${CUT_OFF}. See what it did before you ask for it again.` }]),
        ...running.filter((x) => over(state, slot, x, tree)).map((x) => [slot, x.address, ["review", "once"].includes(x.waiting) ? "run" : "close", ...(waitOf(x) ? [waitOver(state, slot, x)] : [])]),
        ...clearing.map((x) => [slot, x.address, "run"]),
        ...stopped.map(([x, why]) => [slot, x.address, "fail", why]),
      ];
    } catch {
      return [];
    }
  });
}

// Each slot whose Runbook was left part way: Steps due that nothing has begun, or still owed something (owedOf), as
// [slot, their addresses]. Never a slot Claude refuses, whose Steps wait until it answers again, nor one closed; the
// Error Watcher's own passes begin its Steps, so only what's owed there; a held Runbook has none due.
export function leftOff(state, now = Date.now()) {
  return Object.entries(state.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!onRunbook(runbook) || r.closed) return [];
    const agent = state.agents?.[slot];
    if (refused(agent) || limitedOn(state, agent?.machine ?? r.machine, now)) return [];
    try {
      const steps = [...(state.errorWatch?.slot === slot ? [] : due(treeOf(runbook, state, slot))), ...owedOf(runbook, state, slot)];
      return steps.length ? [[slot, steps.map((x) => x.address)]] : [];
    } catch {
      return [];
    }
  });
}

// Whether a slot's Runbook holds the Runbook `name` at its root, not finished yet.
function unfinished(state, slot, name) {
  const runbook = state.slots?.[slot]?.plugins?.runbook;
  if (!onRunbook(runbook)) return false;
  try {
    return treeOf(runbook, state, slot).items.some((x) => x.kind === "section" && x.template === name && !next({ items: [x] }).done);
  } catch {
    return false;
  }
}

// A change to a slot's Runbook made as the user, in a process of its own.
export const ask = (slot, change) =>
  spawn(process.execPath, [RUN, "feature", "runbook", slot, "--change", JSON.stringify(change)], { detached: true, stdio: "ignore", env: AS_USER }).unref();

// What a slot's Runbook was left part way with carried on (beginDue), in a process of its own.
const beginIn = (slot) => spawn(process.execPath, [RUN, "feature", "runbook", slot, "--action", "begin"], { detached: true, stdio: "ignore", env: AS_USER }).unref();

// What's watched with the agents: each wait that's over closed (or its Step run again), and each Step cut off run again, once,
// asked again only after AGAIN_MS; what each slot's Runbook was left part way with carried on (leftOff); each slot with no agent that keeps the message of a Work Step due for one started for
// it, as often, until it runs or its start fails (a hub restarted, memory cleared or a blocker landed meanwhile is seen
// here too); and a slot whose agent started while watching given the Runbook run when an agent starts, next, unless it
// has it unfinished. Slots as they were when watching began are left as they are. (An issue a slot takes on is no event
// watched here: hub/work.js `takeOn` adds its Runbooks as it happens.)
export function watcher(run = ask, begins = beginIn) {
  const asked = new Map();
  let since = new Map();
  let agents = null;
  return ({ state, now }) => {
    for (const [slot, address, how, said] of waitsOver(state, now)) {
      const key = `${slot} ${address}`;
      if (now - (asked.get(key) ?? -Infinity) < AGAIN_MS) continue;
      asked.set(key, now);
      if (how === "run") launch(slot, address);
      else if (how === "fail") run(slot, { fail: address, why: said });
      else run(slot, { close: address, ...said });
    }
    const stood = new Map();
    for (const [slot, steps] of leftOff(state, now)) {
      const key = `${slot} begin ${steps.join(" ")}`;
      stood.set(key, since.get(key) ?? now);
      if (now - stood.get(key) < START_MS || now - (asked.get(key) ?? -Infinity) < AGAIN_MS) continue;
      asked.set(key, now);
      begins(slot);
    }
    since = stood;
    for (const slot of Object.keys(state.pending ?? {})) {
      const key = `${slot} start`;
      if (now - (asked.get(key) ?? -Infinity) < AGAIN_MS || !dueStart(slot, state)?.how) continue;
      asked.set(key, now);
      start(slot);
    }
    const on = (event, slot) => bound(libraryOf(state, slot), event);
    // A new agent: every Runbook bound to agent, and to replaced when another agent was there before it, put next
    // unless the slot holds it unfinished.
    const before = agents;
    agents = new Map(Object.entries(state.agents ?? {}).map(([slot, a]) => [slot, a.address ?? null]));
    if (before)
      for (const [slot, address] of agents) {
        if (!address || before.get(slot) === address) continue;
        const names = [...on("agent", slot), ...(before.get(slot) ? on("replaced", slot) : [])];
        for (const name of names) if (!unfinished(state, slot, name)) run(slot, { use: name, next: true });
      }
  };
}

// Why an Action Step may not run its action now, or null: one only a Runbook runs that's gated (RUNBOOK_TYPES, landing) runs on a
// gated issue only after the user approved it, so no Runbook an agent shapes or makes lands its work without them:
// a Wait for the user before it in its Section that the user closed, or a Wait on a document anywhere before it in the
// slot's Runbooks, for the same issue, closed by the user's approval of that document as it stands now, given since the
// slot last landed. A Wait the agent skipped, a plan republished since its approval, one approved for a landing
// already made, or any approval given before the slot's landing was refused for a private name (its fix changes what
// was approved) never counts.
function gated(state, slot, tree, x, action) {
  const issue = issueFor(state, slot, tree, x);
  const [repo, slug] = (issue ?? "").split("#");
  if ((state.issues?.[repo]?.[slug]?.leash ?? "gated") !== "gated") return null;
  const landing = state.slots?.[slot]?.landing;
  const refused = landing?.private ? landing.at ?? "" : "";
  const byUser = (s) => s.kind === "wait" && s.state === "done" && !s.by && s.at > refused;
  const siblings = x.section ? itemAt(tree, x.section)?.items ?? [] : tree.items;
  const before = siblings.slice(0, siblings.findIndex((s) => s.address === x.address));
  if (before.some((s) => byUser(s) && s.with?.for === "user")) return null;
  const since = landing?.state === "landed" ? landing.at ?? "" : refused;
  const approvedNow = (name) => {
    const a = (state.issues?.[repo]?.[slug]?.plans ?? []).find((p) => p.target === name)?.approved;
    const v = state.docs?.[repo]?.[slug]?.[name]?.versions?.at(-1);
    return Boolean(a?.at && v && a.version === v.n && a.at >= v.at && a.at > since);
  };
  if (earlier(tree, x).some((s) => byUser(s) && s.with?.for === "document" && issueFor(state, slot, tree, s) === issue && approvedNow(s.with.document))) return null;
  if (refused) return `${action} was refused for a private name after the user approved it, and the fix changed what they approved: put a new Wait for the user before ${x.address} in its Runbook`;
  return `${action} runs on a gated issue only after the user approves it: put a Wait for the user before ${x.address} in its Runbook (Coordinator's land Runbook has one), or a Wait on the issue's plan before it that the user approves`;
}

// Every Step of a resolved Runbook before `x`, in the order the Runbook runs them.
function earlier(tree, x) {
  const out = [];
  const walk = (items) => {
    for (const s of items) {
      if (s.address === x.address) return true;
      if (s.items || s.lanes) {
        if (walk(s.items ?? s.lanes)) return true;
      } else out.push(s);
    }
    return false;
  };
  walk(tree.items);
  return out;
}

const RESULT = 8000;
const end = (text, lines) => String(text ?? "").trim().split("\n").slice(-lines).join("\n");

// Runs the Step at `address` (running) of the slot's Runbook, Coordinator's to run, and closes it, fails it (a fix
// Step put before it) or marks it waiting: { address, done | failed | waiting }. `once`: the hash of the script the user
// let this run have, for one that asks them each time.
async function run(slot, { address, once = null }, { change, bus }) {
  const state = hubLog().state();
  const runbook = runbookOf(state, slot);
  const x = onRunbook(runbook) ? itemAt(treeOf(runbook, state, slot), address) : null;
  if (x?.state !== "running") throw new Refusal(`${address} isn't a running Step of ${slot}'s Runbook.`, 2);
  if (x.pid && alive(x.pid)) throw new Refusal(`${address} is being run already.`, 2);
  // A Step's result, what a later one names as {id.result}: kept whole up to RESULT characters.
  const done = async (note, result = null) => (await change("runbook", { close: address, note, ...(result != null ? { result: String(result).trim().slice(0, RESULT) } : {}) }), { address, done: note });
  const failed = async (why) => (await change("runbook", { fail: address, why }), { address, failed: why });
  const waiting = async (on) => (await change("runbook", { waiting: address, on }), { address, waiting: on });

  // Taken up before by a process that's gone: run again only when that's safe, or its landing is recorded, so only what
  // follows it is left.
  const landed = x.with?.action === "land" && (state.slots[slot].landing?.at ?? "") >= x.at;
  if (x.pid && !landed && (!AGAIN.includes(x.with?.action) || (x.cut ?? 0) + 1 >= TRIES)) return failed(CUT_OFF);
  await change("runbook", { taken: address, pid: process.pid, was: x.pid ?? 0 });

  if (x.kind === "script") {
    const { repo, name, item } = scriptIn(state, slot, x.with?.script);
    if (item?.proposed && !item.approved) return waiting("review");
    let s;
    try {
      s = scriptFor(slot, x.with?.script);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      return failed(e.message);
    }
    if (!s.approved) return failed(`There's no managed script ${name} of ${repo} to run: the user declined or removed it.`);
    // One taking arguments the Step doesn't give is the agent's to run.
    if (s.approved.args && !x.with?.args?.length) {
      await change("runbook", { ask: address, text: `Run the managed script ${repo}/${name} with \`script\`, giving its arguments (${s.approved.args}): ${x.text}` });
      return { address, asked: `${repo}/${name}` };
    }
    if ((s.asks?.run || x.waiting === "once") && s.approved.hash !== once) return waiting("once");
    const r = await runFor(slot, s, (x.with?.args ?? []).map(String));
    if (r.held) return waiting({ output: r.held, ok: r.ok, status: r.status ?? null });
    const ends = endOf(x, r.script, r);
    return ends.fail ? failed(ends.why) : done(ends.note, ends.result);
  }
  if (x.kind === "action") {
    const { action, ...body } = x.with ?? {};
    // bus.js loads the Features, this one among them, so it's read as the Step runs.
    const { RUNBOOK_TYPES } = await import("./bus.js");
    const gate = RUNBOOK_TYPES[action]?.gated ? gated(state, slot, treeOf(runbook, state, slot), x, action) : null;
    if (gate) return failed(gate);
    // One that clears the agent's conversation: /clear typed once its turn ends (run again by the watcher then).
    if (RUNBOOK_TYPES[action]?.waits === "clear") {
      const agent = state.agents?.[slot];
      if (!agent) return done("No agent runs: nothing to clear.");
      const { clear } = await import("./watcher.js");
      return clear(agent.address) ? done("Its conversation is cleared.") : waiting({ clear: true });
    }
    // Run for the issue its Goal is for, whatever the slot's agent is on meanwhile.
    const r = x.pid && landed ? { code: 0, stdout: "" } : await bus(slot, action, body, issueFor(state, slot, treeOf(runbook, state, slot), x) ?? undefined);
    // The hub's server stopped under it: left as it is, for the watcher to run again once this process is gone.
    if (r.code === CUT && AGAIN.includes(action)) throw new Refusal(end(r.stderr, 1), 1);
    if (r.code) return failed(end(r.stderr || r.stdout, 20) || `${action} was refused`);
    const said = String(r.stdout ?? "").trim().split("\n")[0].slice(0, 200) || `${action} done.`;
    // Its slot closed by it (finish): nothing left to close.
    if (!hubLog().state().slots?.[slot]) return { address, done: said };
    // One that waits on the landing (land) closes once it's landed: now, or as the watcher sees it.
    if (RUNBOOK_TYPES[action]?.waits === "landing") {
      const l = landingOf(hubLog().state(), slot, x.at);
      if (l === null) return waiting({ landing: true });
      if (l !== "landed") return failed(l);
    }
    return done(said, r.stdout ?? "");
  }
  if (x.kind === "section" && x.to === "slot") {
    const issue = issueFor(state, slot, treeOf(runbook, state, slot), x);
    if (!issue) return failed(`${slot} works on no issue, so its Lane can't be handed to a slot on it`);
    const { repo } = parseSlot(slot);
    const other = placeSlot(repo, slotGroupOf(state, slot), freeBranch(state, repo, `${issue.split("#")[1]}-${x.id}`));
    await change("runbook", { use: x.template, for: issue }, other);
    return waiting({ slot: other });
  }
  throw new Refusal(`${address} is the agent's or the user's, not Coordinator's to run.`, 2);
}

// Whether the user decided a Wait of a Feature's own kind (but a quiet one) between two of a slot's Runbooks, whose
// answer its agent asked for, so one is started for it when none runs, whatever it's handed next.
function answered(before, after, state, slot) {
  const tree = treeOf(after, state, slot);
  return Object.entries(after.states ?? {}).some(([a, s]) => {
    if (s.state !== "done" || s.by || before?.states?.[a]?.state === "done") return false;
    const kind = waitOf(itemAt(tree, a));
    return Boolean(kind && !kind.quiet);
  });
}

// { address, to }: the unstarted Step at `address` of the slot's Runbook moved to the slot `to`'s, after the rest, as
// the user adds a task there (so its agent is told as of any), its text as edited, its author kept, and where it came
// from with its history (`moved`: the slot, its address, when and by whom it was added, its edits); taken out of this
// slot in the same go, so it's never in both or neither.
async function move(slot, { address, to }, { changes }) {
  const state = hubLog().state();
  if (!state.slots?.[to]) throw new Refusal(`${to} isn't a slot the hub has.`, 3);
  if (to === slot) throw new Refusal(`${address} is in ${slot} already.`, 2);
  const runbook = runbookOf(state, slot);
  const x = onRunbook(runbook) ? itemAt(treeOf(runbook, state, slot), address) : null;
  if (!x) throw new Refusal(`There's no ${address} in ${slot}'s Runbook.`, 3);
  if (x.kind === "section" || x.kind === "lanes") throw new Refusal(`${address} isn't a task: only a task moves to another slot.`, 2);
  if (x.state) throw new Refusal(`${address} has started, so it can't be moved to another slot.`, 2);
  const ops = runbook.sections?.[x.section] ?? [];
  const added = ops.find((o) => o.add?.id === x.id && o.into == null);
  const edits = ops.filter((o) => o.edit === x.id).map(({ edit: _e, ...e }) => e);
  const { id: _id, ...item } = x.item;
  const moved = { from: slot, address, added: added?.at ?? null, by: added?.by ?? null, edits };
  await changes([{ feature: "runbook", change: { add: item, moved }, at: to }, { feature: "runbook", change: { remove: address } }]);
  return { moved: address, to };
}

// What a process that's gone left of the slot's Runbook, carried on: each document still owed its review put up, its due
// Steps begun, and its agent told, from Coordinator, all it's owed, a slot with none started for an answer it asked for:
// { handed }. sending.js loads the Features, this one among them, so it's read as this runs.
async function beginDue(slot, _input, { tell }) {
  const { say } = await import("./sending.js");
  const owed = () => owedOf(runbookOf(hubLog().state(), slot), hubLog().state(), slot);
  for (const x of owed()) if (x.state === "running" && x.kind === "wait") review(slot, x.address);
  begin(slot);
  const now = hubLog().state();
  const runbook = runbookOf(now, slot);
  const left = owed();
  if (!left.length) return { handed: false };
  const before = { ...runbook, states: Object.fromEntries(Object.entries(runbook.states).filter(([a]) => !left.some((x) => x.address === a))) };
  const handed = left.some((x) => x.state === "running" && agentsStep(x));
  const { text, more } = word(before, now, slot, handed);
  await (answered(before, runbook, now, slot) ? tell : say)(slot, text, more);
  return { handed };
}

export default {
  name: "runbook",
  actions: { run: { writers: "user", run }, begin: { writers: "user", run: beginDue }, move: { writers: "user", run: move }, changes: { writers: "user", run: tellChanges } },
  watchAgents: () => {
    const watches = [watcher(), changesWatcher()];
    return (now) => watches.forEach((w) => w(now));
  },
  // Its agent told its current Step in what it was just answered: never told it again.
  answered: (slot, { state, by }) => {
    const on = by === slot ? currentOf(runbookOf(state, slot), state, slot)?.address : null;
    if (on) told(slot, [on]);
  },
  changed: async (slot, asked, before, after, { state, by, send, message, tell }) => {
    followGoal(slot);
    const handed = begin(slot);
    const now = hubLog().state();
    // An issue its landing for good left open, once its Goal ends, told to its lead, else the user; a lead's own is told
    // to it alone (stepText).
    const open = landingEnded(before, runbookOf(now, slot), now, slot) ? leftOpen(now, slot) : null;
    const role = roleOf(now, slot);
    if (open && role !== "lead") await tell(role === "alone" ? "user" : factsOf(now, slot).lead, `${slot} landed ${open} for good, but it's still open: no Step of its Runbook settled it. Close it if it's done.`);
    // With nothing its own to do, a lead is told how its followers stand (stepText), in its answer or below.
    const lists = () => currentOf(runbookOf(now, slot), now, slot) || listed(slot);
    if (by === slot) return void lists();
    // Every task finished by what Coordinator ran (a landing) or by the user is told to its agent, with where its
    // Runbook stands now, so it always knows.
    const { finished, text, more } = word(before, now, slot, handed);
    if (handed || finished) lists();
    if (handed) return send(slot, text, more);
    if (finished) return (answered(before, runbookOf(now, slot), now, slot) ? message : send)(slot, text, more);
    // What was added waiting its turn is told as it is, but a new agent's Runbook put next, which is the watcher's own.
    const queued = asked.next ? "" : queuedText(before, after, now, slot);
    if (queued) return send(slot, queued);
    const was = currentOf(before, state, slot);
    const is = currentOf(runbookOf(now, slot), now, slot);
    if (is && was?.address === is.address && was.text !== is.text) send(slot, `The user changed your current Step.\n${stepText(runbookOf(now, slot), now, slot)}`, { step: is.address });
  },
};
