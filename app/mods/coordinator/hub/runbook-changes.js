// A Runbook changed after a slot copied it: the slot's agent is told, once, and decides whether to re-apply it, since
// nothing in a slot changes by itself. What changed is read from State, a slot's copies against the Runbooks as they are
// now (shared/runbook.js outdated), so it's the same whoever changed one and however: Coordinator's as a new version
// ships them, the user's, a repo's. Each item told is noted on the slot's Runbook (`told`, its mark by its Runbook's
// address and its id) in the message's own Event. A slot with no agent, or whose agent can't read now, is told once it can, of everything since. An
// agent that changed its repo's Runbook itself isn't told of that (feature-repo-runbooks.js). Run by Node on the hub.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { hubLog } from "../worker/hub-log.js";
import { changeFeature } from "../worker/records.js";
import { onRunbook, outdated } from "../shared/runbook.js";
import { treeOf } from "../shared/feature-runbook.js";
import { libraryOf } from "../shared/feature-templates.js";
import { limitedOn, refused } from "../shared/feature-limit.js";
import { UNREACHABLE } from "../shared/shared.js";

// How long a Runbook stays as it is before its slots are told, so edits made close together are told once.
const SETTLE_MS = 60_000;
// How long telling a slot is left to its process before it's asked again.
const AGAIN_MS = 60_000;
const RUN = fileURLToPath(new URL("./hub-run.js", import.meta.url));

const markOf = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 12);

// Outdated's without each item whose mark `known` (marks by address and id) has already, each with the `marks` left.
const without = (list, known) =>
  list.flatMap((o) => {
    const marks = Object.fromEntries(Object.entries(o.now).map(([id, x]) => [id, markOf(x)]).filter(([id, mark]) => known?.[o.address]?.[id] !== mark));
    const left = (ids) => ids.filter((id) => id in marks);
    return Object.keys(marks).length ? [{ ...o, added: left(o.added), changed: left(o.changed), removed: left(o.removed), moved: "*" in marks, marks }] : [];
  });
const marks = (list) => Object.fromEntries(list.map((o) => [o.address, o.marks]));

// What changed in a slot's Runbooks that its agent hasn't been told.
function untold(state, slot) {
  const runbook = state.slots?.[slot]?.plugins?.runbook;
  if (!onRunbook(runbook)) return [];
  return without(outdated(runbook, libraryOf(state, slot), treeOf(runbook, state, slot)), runbook.told);
}

function changesText(list) {
  const parts = (o) => [...["added", "changed", "removed"].filter((k) => o[k].length).map((k) => `${k} ${o[k].join(", ")}`), ...(o.moved ? ["its order changed"] : [])].join("; ");
  const one = list[0];
  return [
    `${list.length > 1 ? "Runbooks" : "A Runbook"} you use changed since your slot copied ${list.length > 1 ? "them" : "it"}:`,
    ...list.map((o) => `- ${o.name} (${o.address}): ${parts(o)}`),
    `Nothing in your slot changed. If it matters to what's left of your work, take it with \`step\` change { reapply: "${one.address}" }: what has started and what the user made there stay, and your own changes to the rest are dropped, each named in the answer. Else leave it. \`runbooks\` with name ${one.name} shows it as it is now.`,
  ].join("\n");
}

// A slot's agent told what changed in its Runbooks, if it still hasn't been: { told: the addresses }. Never starts one.
// sending.js loads the Features, this one's among them, so it's read as this runs.
export async function tellChanges(slot) {
  const { say } = await import("./sending.js");
  const list = untold(hubLog().state(), slot);
  if (list.length) await say(slot, changesText(list), { seen: marks(list) });
  return { told: list.map((o) => o.address) };
}

// The agent of `slot` made the change that took State from `before` to `state`: what it brought is noted as known to it.
export function knownTo(slot, before, state) {
  const own = without(untold(state, slot), marks(untold(before, slot)));
  if (own.length) changeFeature(slot, "runbook", { seen: marks(own) });
}

// The slot's agent told in a process of its own.
const tellIn = (slot) => {
  const p = spawn(process.execPath, [RUN, "feature", "runbook", slot, "--action", "changes"], { detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "" } });
  p.unref();
};

// Each slot whose Runbooks changed told once they've stayed so for SETTLE_MS and its agent can read it.
export function changesWatcher(tell = tellIn) {
  let since = new Map();
  const asked = new Map();
  return ({ state, now }) => {
    const stood = new Map();
    for (const [slot, r] of Object.entries(state.slots ?? {})) {
      if (r.closed) continue;
      let list;
      try {
        list = untold(state, slot);
      } catch (e) {
        if (!e.refused) throw e;
        continue;
      }
      if (!list.length) continue;
      const key = `${slot} ${JSON.stringify(marks(list))}`;
      stood.set(key, since.get(key) ?? now);
      const agent = state.agents?.[slot];
      if (!agent || ["blocked", UNREACHABLE].includes(agent.status) || refused(agent) || limitedOn(state, agent.machine ?? r.machine, now)) continue;
      if (now - stood.get(key) < SETTLE_MS || now - (asked.get(key) ?? -Infinity) < AGAIN_MS) continue;
      asked.set(key, now);
      tell(slot);
    }
    since = stood;
    for (const key of asked.keys()) if (!stood.has(key)) asked.delete(key);
  };
}
