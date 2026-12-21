// What a machine needs (checks.js), as the mod asks for and shows it: the hub runs the check on the machine and keeps
// what it found in State (`checks`, by machine name); only a hub that can't run coord yet (out of reach, or no Node) is
// checked by bootstrap.js, until the hub can check itself.

import { run } from "herdr";
import { machineLabel } from "./machine.js";
import { hubState } from "./hub-state.js";
import { hubOf } from "./store.js";
import { coordJson } from "./install.js";
import { bootCheck, bootChecked } from "./bootstrap.js";

// A machine as the hub names it in its checks: an agent machine by its name, the hub's own computer as its `self`.
const named = (machine) => machineLabel(machine);

// The latest check of a machine: { problems, github, at } as the hub keeps it, or what bootstrap found on a hub that
// can't run coord yet; null when never checked.
export const checksOf = (machine) => bootChecked(machine) ?? hubState()?.checks?.[named(machine)] ?? null;

// The GitHub account a hub is connected as, from its latest check (null: not connected, or not checked).
export const githubOf = (machine) => checksOf(machine)?.github ?? null;

// A shell on the machine, in a space of its own, to run what a check says.
export function openShell(machine) {
  run("space.new", { machine: machine ?? "" });
}

// The machine checked again: a hub first for whether it can run coord at all (bootstrap.js), then by the hub itself.
// Its problems.
export async function recheck(machine, development) {
  if (hubOf(machine)) {
    const boot = await bootCheck(machine, development);
    if (boot.length) return boot;
  }
  return (await coordJson(["machine", "check", named(machine)], { timeout: 180000 })).problems;
}

// Herdr's worktrees folder trusted in Claude's settings on the machine by the hub (the user's click is the answer).
export const trustWorktrees = (machine) => coordJson(["machine", "trust", named(machine)], { timeout: 120000 });

// Node installed on the machine by the hub, as its check says to (the user's click is the answer), then checked again
// there: { installed, why? }, its check coming back as State.
export const installNode = (machine) => coordJson(["machine", "install", named(machine)], { timeout: 600000 });
