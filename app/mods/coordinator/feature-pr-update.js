// PR updates, its UI side (its data side is shared/feature-pr-update.js): Update PR, the button of the task a landing PR
// behind its base puts in its slot's Runbook, which brings the PR up to date on GitHub's side.

import { hubState } from "./hub-state.js";
import { updatePr } from "./hub-issues.js";
import { post } from "./notices.js";
import { KIND } from "./shared/feature-pr-update.js";

function buttons(_t, { slot }) {
  const base = hubState()?.landings?.[slot]?.base;
  return [{
    id: "update",
    label: "Update PR",
    busy: "Updating…",
    primary: true,
    tooltip: `Brings this PR up to date with ${base} on GitHub. A clean update usually keeps its approval. If it conflicts, its agent rebases it and the PR needs review again.`,
    run: async () => {
      const r = await updatePr(slot);
      if (r?.conflict) post({ title: `${slot}'s PR conflicts with ${base}`, body: "Its agent has the rebase as a task; it will need review again.", level: "warning" });
    },
  }];
}

export default { name: "pr-update", wait: { for: KIND, buttons } };
