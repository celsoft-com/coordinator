// Runbook, its hub side (hub/features.js): what moves a slot's Runbook on. After any change to it, the Work Step now
// due is begun and handed to the slot's agent: in the answer to its own change, else told to it as a message, which a
// slot with no agent keeps for its next one. A change the user makes to the Step its agent is on is told to it too.
// Begun as the user, so a second change racing it is refused by the model, never begun twice.

import { hubLog } from "../worker/hub-log.js";
import { changeFeature } from "../worker/records.js";
import { due, resolve } from "../shared/runbook.js";
import { libraryOf } from "../shared/feature-templates.js";
import { currentOf, stepText } from "../shared/feature-runbook.js";

const runbookOf = (state, slot) => state.slots?.[slot]?.plugins?.runbook;

// Begins each Work Step due on the slot's Runbook; whether one was.
function begin(slot) {
  const state = hubLog().state();
  const runbook = runbookOf(state, slot);
  if (!runbook?.template) return false;
  let begun = false;
  for (const x of due(resolve(runbook, libraryOf(state))).filter((s) => s.kind === "work")) {
    try {
      changeFeature(slot, "runbook", { begin: x.address });
      begun = true;
    } catch (e) {
      if (!e.refused) throw e;
    }
  }
  return begun;
}

export default {
  name: "runbook",
  changed: async (slot, _change, before, _after, { state, by, send }) => {
    const begun = begin(slot);
    if (by === slot) return;
    const now = hubLog().state();
    if (begun) return send(slot, stepText(runbookOf(now, slot), now));
    const was = currentOf(before, state);
    const is = currentOf(runbookOf(now, slot), now);
    if (is && was?.address === is.address && was.text !== is.text) send(slot, `The user changed your current Step.\n${stepText(runbookOf(now, slot), now)}`);
  },
};
