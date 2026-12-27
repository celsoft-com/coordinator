// What a slot's landing PR (State's `landings.<slot>`) puts in its Runbook, for the Features that do
// (feature-pr-update.js, feature-pr-ready.js): each just before the land Step waiting on that PR, in its Goal, or after
// the rest when no Step waits on it. Never in a slot closed while its PR is watched.

import { ask as askRunbook } from "./feature-runbook.js";
import { itemAt, next, onRunbook } from "../shared/runbook.js";
import { treeOf } from "../shared/feature-runbook.js";

// How long a change asked of a process is left to it before it's asked again.
const AGAIN_MS = 60_000;

let ask = askRunbook;
// For tests: what changes a slot's Runbook instead.
export const setAsk = (f) => (ask = f);

const open = (state, slot) => Boolean(state.slots?.[slot]) && !state.slots[slot].closed;

const treeIn = (state, slot) => {
  const runbook = state.slots?.[slot]?.plugins?.runbook;
  return onRunbook(runbook) ? treeOf(runbook, state, slot) : null;
};

function place(tree) {
  const go = tree && next(tree).running.find((x) => x.waiting?.landing);
  if (!go) return {};
  const siblings = go.section ? itemAt(tree, go.section).items : tree.items;
  return { section: go.section, after: siblings[siblings.findIndex((x) => x.address === go.address) - 1]?.address ?? null };
}

// Work for the slot's agent, its next Step.
export function giveStep(state, slot, text) {
  if (open(state, slot)) ask(slot, { add: { kind: "work", text }, ...place(treeIn(state, slot)) });
}

// A Feature's `watchAgents` putting Waits for the user in from State, so a hub restarted, or a PR so already, is seen
// too: `waitsOf(landing)` gives what a landing waits for now ([{ text, with }]), each put in unless the same one runs
// already. A slot whose Runbook can't be read never holds up the rest.
export function watcher(waitsOf) {
  const asked = new Map();
  return ({ state, now }) => {
    for (const [slot, l] of Object.entries(state.landings ?? {})) {
      const waits = open(state, slot) ? waitsOf(l) : [];
      if (!waits.length) continue;
      let tree;
      try {
        tree = treeIn(state, slot);
      } catch {
        continue;
      }
      const running = tree ? next(tree).running : [];
      for (const w of waits) {
        if (running.some((x) => x.with?.for === w.with.for && x.with.url === w.with.url && x.with.conflict === w.with.conflict)) continue;
        const key = JSON.stringify([slot, w.with]);
        if (now - (asked.get(key) ?? -Infinity) < AGAIN_MS) continue;
        asked.set(key, now);
        ask(slot, { add: { kind: "wait", ...w }, now: true, ...place(tree) });
      }
    }
  };
}
