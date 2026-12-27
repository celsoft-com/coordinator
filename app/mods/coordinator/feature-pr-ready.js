// Draft landing PRs, its UI side (its data side is shared/feature-pr-ready.js): Mark ready, the button of the task a draft
// landing PR puts in its slot's Runbook, which marks it ready for review on GitHub.

import { readyPr } from "./hub-issues.js";
import { KIND } from "./shared/feature-pr-ready.js";

const buttons = (_t, { slot }) => [{
  id: "ready",
  label: "Mark ready",
  busy: "Marking…",
  primary: true,
  tooltip: "Marks this PR ready for review on GitHub, which asks its reviewers.",
  run: () => readyPr(slot),
}];

export default { name: "pr-ready", wait: { for: KIND, buttons } };
