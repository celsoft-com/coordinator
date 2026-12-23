// PR updates, its hub side (hub/features.js): what a slot's landing PR (State's `landings.<slot>`) puts in its Runbook,
// each just before the land Step waiting on that PR, in its Goal, or after the rest when no Step waits on it. A PR
// behind its base puts its Wait for the user there (shared/feature-pr-update.js), watched with the agents from State, so
// a hub restarted, or a PR behind already, is seen too; one that conflicts gives the agent its rebase as a Work Step,
// given once as the conflict is found (land.js). Neither is put in a slot closed while its PR is watched.

import { ask as askRunbook } from "./feature-runbook.js";
import { itemAt, next, onRunbook } from "../shared/runbook.js";
import { treeOf } from "../shared/feature-runbook.js";
import { KIND } from "../shared/feature-pr-update.js";

// How long a change asked of a process is left to it before it's asked again.
const AGAIN_MS = 60_000;

let ask = askRunbook;
// For tests: what changes a slot's Runbook instead.
export const setAsk = (f) => (ask = f);

const treeIn = (state, slot) => {
  const runbook = state.slots?.[slot]?.plugins?.runbook;
  return onRunbook(runbook) ? treeOf(runbook, state, slot) : null;
};

// Where a change puts what the slot's landing PR asks: just before the running Step waiting on the landing, else after
// the rest.
function place(tree) {
  const go = tree && next(tree).running.find((x) => x.waiting?.landing);
  if (!go) return {};
  const siblings = go.section ? itemAt(tree, go.section).items : tree.items;
  return { section: go.section, after: siblings[siblings.findIndex((x) => x.address === go.address) - 1]?.address ?? null };
}

// The slot's landing PR conflicts with its base: its rebase, its agent's next Step. `more`: what its profiles add.
export function giveRebase(state, slot, { url, base }, more = "") {
  if (!state.slots?.[slot] || state.slots[slot].closed) return;
  const text = `The PR ${url} conflicts with ${base}: fetch origin, rebase onto origin/${base}, check your work again, then send \`push\`, which updates the same PR. Its landing goes on waiting for the PR to merge, so don't land again; it will need review again.${more}`;
  ask(slot, { add: { kind: "work", text }, ...place(treeIn(state, slot)) });
}

// Puts each PR's Wait in as it falls behind, unless one for it runs already; a slot whose Runbook can't be read never
// holds up the rest.
export function watcher() {
  const asked = new Map();
  return ({ state, now }) => {
    for (const [slot, l] of Object.entries(state.landings ?? {})) {
      if (!l.behind || !state.slots?.[slot] || state.slots[slot].closed) continue;
      let tree;
      try {
        tree = treeIn(state, slot);
      } catch {
        continue;
      }
      if (tree && next(tree).running.some((x) => x.with?.for === KIND && x.with.url === l.url)) continue;
      if (now - (asked.get(slot) ?? -Infinity) < AGAIN_MS) continue;
      asked.set(slot, now);
      ask(slot, { add: { kind: "wait", text: `The PR is behind ${l.base}. GitHub needs it up to date before it can merge.`, with: { for: KIND, url: l.url } }, now: true, ...place(tree) });
    }
  };
}

export default { name: "pr-update", watchAgents: () => watcher() };
