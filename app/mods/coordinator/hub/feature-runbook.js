// Runbook, its hub side (hub/features.js): what moves a slot's Runbook on. After any change to it, each Work and Wait
// Step due is begun, and the Work Step begun is handed to the slot's agent: in the answer to its own change, else told
// to it as a message, which a slot with no agent keeps for its next one. A change the user makes to the Step its agent
// is on is told to it too. Begun as the user, so a change racing it is refused by the model, never begun twice.
//
// A Wait Step waits on what `with.for` names: the user, who closes it; its issue's plan approved after it began
// ("plan"); or another slot's Step finished ("step": `with.slot`, `with.step`). The last two are watched with the
// agents (`watchAgents`), from State in memory, and a wait that's over is closed by `coord feature runbook` as the
// user in a process of its own, so it moves on as any change does.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { hubLog } from "../worker/hub-log.js";
import { changeFeature } from "../worker/records.js";
import { due, next, resolve, bound } from "../shared/runbook.js";
import { libraryOf } from "../shared/feature-templates.js";
import { currentOf, stepText } from "../shared/feature-runbook.js";

const runbookOf = (state, slot) => state.slots?.[slot]?.plugins?.runbook;
const RUN = fileURLToPath(new URL("./hub-run.js", import.meta.url));
// How long a wait closed is left to close before it's asked again.
const AGAIN_MS = 60_000;

// Begins each Work and Wait Step due on the slot's Runbook; whether a Work Step was.
function begin(slot) {
  const state = hubLog().state();
  const runbook = runbookOf(state, slot);
  if (!runbook?.template) return false;
  let handed = false;
  for (const x of due(resolve(runbook, libraryOf(state))).filter((s) => s.kind === "work" || s.kind === "wait")) {
    try {
      changeFeature(slot, "runbook", { begin: x.address });
      handed ||= x.kind === "work";
    } catch (e) {
      if (!e.refused) throw e;
    }
  }
  return handed;
}

// Whether a running Wait Step's wait is over, from State.
export function over(state, slot, x) {
  const w = x.with ?? {};
  if (w.for === "plan") {
    const [repo, slug] = (state.slots?.[slot]?.issue ?? "").split("#");
    return (state.issues?.[repo]?.[slug]?.plans ?? []).some((p) => p.approved?.at && p.approved.at >= x.at);
  }
  if (w.for === "step") return ["done", "skipped"].includes(runbookOf(state, w.slot)?.states?.[w.step]?.state);
  return false;
}

// Each slot's running Wait Steps whose wait is over, as [slot, address].
export function waitsOver(state) {
  const lib = libraryOf(state);
  return Object.entries(state.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!runbook?.template) return [];
    try {
      return next(resolve(runbook, lib)).running.filter((x) => x.kind === "wait" && over(state, slot, x)).map((x) => [slot, x.address]);
    } catch {
      return [];
    }
  });
}

// A change to a slot's Runbook made as the user, in a process of its own.
const ask = (slot, change) =>
  spawn(process.execPath, [RUN, "feature", "runbook", slot, "--change", JSON.stringify(change)], { detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "" } }).unref();

// What's watched with the agents: each wait that's over closed once, asked again only after AGAIN_MS; and a slot whose
// issue changed while watching (an issue started in it) given a Runbook from the Template bound to start, unless it
// has one for that issue already. Slots as they were when watching began are left as they are.
export function watcher(run = ask) {
  const asked = new Map();
  let issues = null;
  return ({ state, now }) => {
    for (const [slot, address] of waitsOver(state)) {
      const key = `${slot} ${address}`;
      if (now - (asked.get(key) ?? -Infinity) < AGAIN_MS) continue;
      asked.set(key, now);
      run(slot, { close: address });
    }
    const start = bound(libraryOf(state), "start");
    const was = issues;
    issues = new Map(Object.entries(state.slots ?? {}).map(([slot, r]) => [slot, r.issue ?? null]));
    if (!was || !start) return;
    for (const [slot, issue] of issues)
      if (issue && was.get(slot) !== issue && state.slots[slot].plugins?.runbook?.for !== issue) run(slot, { use: start, for: issue });
  };
}

export default {
  name: "runbook",
  watchAgents: () => watcher(),
  changed: async (slot, _change, before, _after, { state, by, send }) => {
    const handed = begin(slot);
    if (by === slot) return;
    const now = hubLog().state();
    if (handed) return send(slot, stepText(runbookOf(now, slot), now));
    const was = currentOf(before, state);
    const is = currentOf(runbookOf(now, slot), now);
    if (is && was?.address === is.address && was.text !== is.text) send(slot, `The user changed your current Step.\n${stepText(runbookOf(now, slot), now)}`);
  },
};
