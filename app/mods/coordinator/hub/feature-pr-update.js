// PR updates, its hub side (hub/features.js): a slot's landing PR behind its base puts its Wait for the user in the
// slot's Runbook (shared/feature-pr-update.js, landing-tasks.js). One that conflicts is its agent's to catch up, as the
// repo's `catch_up` says: by a rebase, given as the conflict is found (land.js), or by merging its base in, given once
// the user presses Resolve conflicts, which its own Wait asks.

import { giveStep, watcher } from "./landing-tasks.js";
import { KIND } from "../shared/feature-pr-update.js";

// The slot's landing PR conflicts with its base: its agent's next Step. `how`: the repo's `catch_up`; `more`: what the
// slot's profiles add.
export function giveCatchUp(state, slot, { url, base }, how, more = "") {
  const does = how === "merge"
    ? `merge origin/${base} into your branch, resolving the conflicts (this repo's pushes are never forced, so don't rebase)`
    : `rebase onto origin/${base}`;
  giveStep(state, slot, `The PR ${url} conflicts with ${base}: fetch origin, ${does}, check your work again, then send \`push\`, which updates the same PR. Its landing goes on waiting for the PR to merge, so don't land again; it will need review again.${more}`);
}

const waitsOf = (l) => [
  ...(l.behind ? [{ text: `The PR is behind ${l.base}. GitHub needs it up to date before it can merge.`, with: { for: KIND, url: l.url } }] : []),
  ...(l.resolve ? [{ text: `The PR conflicts with ${l.base}. It can't merge until that's resolved.`, with: { for: KIND, url: l.url, conflict: true } }] : []),
];

export default { name: "pr-update", watchAgents: () => watcher(waitsOf) };
