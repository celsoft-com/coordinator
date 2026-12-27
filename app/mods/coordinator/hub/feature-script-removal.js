// Script removal, its hub side (hub/features.js; its data side is shared/feature-script-removal.js): an agent's proposal
// to remove one of its repo's managed scripts (`script_remove`), put before the user as a task of its slot's Runbook, and
// their decline of one. Removing is the Scripts Feature's change, the user's alone. Run by Node on the hub, never loaded
// by the mod.

import { Refusal } from "../worker/refusal.js";
import { hubState } from "../worker/hub-log.js";
import { parseSlot } from "../shared/shared.js";
import { scriptIn } from "../shared/feature-scripts.js";
import { stepsIn } from "../shared/runbook.js";
import { treeOf } from "../shared/feature-runbook.js";
import { asksUser } from "../shared/waits.js";
import { KIND, usedBy } from "../shared/feature-script-removal.js";

// The slot's removals the user still has to decide.
const asked = (state, slot) => stepsIn(treeOf(state.slots[slot].plugins.runbook, state, slot).items).filter((x) => x.kind === "wait" && x.with?.for === KIND && asksUser(state, slot, x));

async function propose(slot, { name, reason }, { change }) {
  const { repo } = parseSlot(slot);
  const s = scriptIn(hubState(), slot, name);
  if (s.repo !== repo) throw new Refusal(`${s.id} is ${s.repo}'s script: only a slot of ${s.repo} proposes removing it. Message one, or its lead.`, 2);
  if (!s.item) throw new Refusal(`There's no managed script ${s.name} of ${repo}.`, 2);
  if (!s.item.approved) throw new Refusal(`${s.id} isn't approved, so there's nothing to remove: skip the task that asks for it, and its proposal goes.`, 2);
  if (typeof reason !== "string" || !reason.trim()) throw new Refusal("Say why it should go (reason): the user decides by it.", 2);
  const why = reason.trim();
  await change("runbook", { add: { kind: "wait", text: `Remove ${s.id}: ${why}`, with: { for: KIND, script: s.id, version: s.item.approved.at, reason: why } }, now: true });
  const state = hubState();
  const task = asked(state, slot).find((x) => x.with.script === s.id)?.address;
  const used = usedBy(state, repo, s.name);
  return {
    script: s.id,
    task,
    used_by: used.map((u) => `${u.what}: ${u.where}`),
    said: `It waits for the user as the task ${task} of your Runbook; only they remove it, and you're told what they decide.${used.length ? " What still uses it is shown to them. What's yours to change (`runbooks`, your own tasks) is best changed now, since a task naming it fails once it's gone." : ""}`,
  };
}

async function decline(slot, { address }, { change }) {
  const x = hubState().slots?.[slot]?.plugins?.runbook ? asked(hubState(), slot).find((s) => s.address === address) : null;
  if (!x) throw new Refusal(`${address} of ${slot} doesn't wait for that now.`, 2);
  await change("runbook", { close: address, note: `The user declined removing ${x.with.script}: it stays.` });
  return { slot, task: address, declined: true };
}

export default {
  name: "script-removal",
  actions: { propose: { writers: "own", run: propose }, decline: { writers: "user", run: decline } },
  bus: {
    type: "script_remove",
    action: "propose",
    about: "Proposes removing one of your own repo's approved managed scripts, saying why: it waits for the user as a task in your Runbook, beside the one you're on, showing them your reason and every Runbook, task and landing script that still uses it (you're answered those too). Only they remove it, exactly the version you asked about; if it changes first, ask again. Another repo's script is its own slots' to propose.",
    short: "propose removing one of your repo's scripts",
    body: {
      name: { type: "string", description: "the script's name" },
      reason: { type: "string", description: "why it should go, a sentence" },
    },
    required: ["name", "reason"],
  },
};
