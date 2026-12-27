// PR updates, its UI side (its data side is shared/feature-pr-update.js): the button of the task a landing PR puts in its
// slot's Runbook: Update PR while it's behind its base, which brings it up to date on GitHub's side, or Resolve
// conflicts, which has its agent merge the base in.

import { hubState } from "./hub-state.js";
import { updatePr } from "./hub-issues.js";
import { post } from "./notices.js";
import { repoSettingsOf } from "./shared/derive.js";
import { KIND } from "./shared/feature-pr-update.js";
import { parseSlot } from "./shared/shared.js";

function buttons(_t, { slot, step }) {
  const base = hubState()?.landings?.[slot]?.base;
  if (step.with.conflict)
    return [{
      id: "update",
      label: "Resolve conflicts",
      busy: "Asking its agent…",
      primary: true,
      tooltip: `Its agent merges ${base} into its branch and resolves the conflicts. Nothing is force-pushed, and the PR needs review again.`,
      run: () => updatePr(slot),
    }];
  const merges = hubState() && repoSettingsOf(hubState(), parseSlot(slot).repo).catch_up === "merge";
  return [{
    id: "update",
    label: "Update PR",
    busy: "Updating…",
    primary: true,
    tooltip: `Brings this PR up to date with ${base} on GitHub. A clean update usually keeps its approval. If it conflicts, its agent ${merges ? `merges ${base} in` : "rebases it"} and the PR needs review again.`,
    run: async () => {
      const r = await updatePr(slot);
      if (r?.conflict) post({ title: `${slot}'s PR conflicts with ${base}`, body: `Its agent has the ${r.catch_up} as a task; it will need review again.`, level: "warning" });
    },
  }];
}

export default { name: "pr-update", wait: { for: KIND, buttons } };
