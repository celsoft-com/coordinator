// Closing a slot or an issue, and offering the other: what the Close Prompt lists for either, and closing what the
// user ticked. Closing a slot is the hub removing it (its space's terminals ended, its worktree deleted, its branch with
// it once landed, the slot out of State); closing an issue is the hub's.

import { spaces, panes } from "herdr";
import { issueOf } from "./shared/derive.js";
import { slotOfSpace, removeSlot } from "./slots.js";
import { closeIssue } from "./hub-issues.js";

// An issue's Open Slots: each of its repos' slots the hub has started and not closed (on a machine in its State:
// working, stopped, or landed with its worktree still there), with its space in this app's Herdr when it's open here.
export function openSlotsOf(issue, ss = spaces(), ps = panes()) {
  const spaceOf = (name) => ss.find((space) => {
    const slot = slotOfSpace(space, ps);
    return slot && `${slot.repo}@${slot.group}` === name;
  }) ?? null;
  return issue.slots.filter((x) => x.machine && x.status !== "not started").map((x) => ({ name: x.slot, space: spaceOf(x.slot), machine: x.machine ?? null }));
}

// What the Close Prompt lists, from `from` ({ space } for a slot's, { slug } for an issue): `slots` ({ name, space,
// machine }) and `issue` ({ slug, title }, or null) to tick, `clicked` (what the user clicked: a slot's name, or
// "issue"), and `keeps` ({ slug, open }) when a slot's issue isn't offered because others are still open.
export function closeChoices(state, from, ss = spaces(), ps = panes()) {
  if (from.slug) {
    const issue = issueOf(state, from.slug);
    if (!issue) return { slots: [], issue: null, clicked: null, keeps: null };
    return { slots: openSlotsOf(issue, ss, ps), issue: { id: issue.id, slug: issue.slug, title: issue.title }, clicked: "issue", keeps: null };
  }
  const space = ss.find((s) => s.id === from.space);
  const slot = space ? slotOfSpace(space, ps) : null;
  if (!slot) return { slots: [], issue: null, clicked: null, keeps: null };
  const mine = { name: `${slot.repo}@${slot.group}`, space, machine: space.machine ?? null };
  // The issue it works on now (its record's).
  const slug = state.slots?.[mine.name]?.issue;
  const issue = slug ? issueOf(state, slug) : null;
  if (!issue || issue.state === "closed" || !issue.slots.some((x) => x.slot === mine.name)) return { slots: [mine], issue: null, clicked: mine.name, keeps: null };
  const others = openSlotsOf(issue, ss, ps).filter((o) => o.name !== mine.name).map((o) => o.name);
  return others.length
    ? { slots: [mine], issue: null, clicked: mine.name, keeps: { slug: issue.slug, open: others } }
    : { slots: [mine], issue: { id: issue.id, slug: issue.slug, title: issue.title }, clicked: mine.name, keeps: null };
}

// Closes what's ticked (`ticked`: slots' names, and "issue"), each slot with what its worktree was found to hold
// (`states`, by name), slots first, then the issue on the hub. Says what it closed.
export async function closeTicked(choices, ticked, states) {
  const closed = [];
  for (const s of choices.slots.filter((s) => ticked.has(s.name))) {
    await removeSlot(s.name, s.machine, states[s.name]);
    closed.push(s.name);
  }
  if (choices.issue && ticked.has("issue")) {
    await closeIssue(choices.issue.id ?? choices.issue.slug);
    closed.push(`issue ${choices.issue.slug}`);
  }
  return closed;
}
