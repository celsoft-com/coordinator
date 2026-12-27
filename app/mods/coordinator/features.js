// The Features' UI sides (CLAUDE.md, Features as plugins): each a `feature-*.js` module exporting what it adds,
// which the core draws without knowing any Feature; a Feature with data has its data side too, listed in
// shared/features.js. A new Feature is a module listed here; nothing else changes.
// What a Feature may add, so far:
// - `slotButtons(t, { name, repo, group, space })`: icon buttons in the Slot view's row of buttons (`space` its space in
//   this app's Herdr, or null).
// - `slotSection`: a class made once per Slot view (`new slotSection(host, cx)`, so it keeps its own fields and what's
//   being dragged), whose `render(t, { name, repo, group, data })` gives the elements of its section of the Slot view,
//   `data` its Feature's data on the slot (null with none yet); `host` is what the view does for it: `tell(cx, slot,
//   message)` its agent as the user, `fail(e)` shown in the view, and `sending()` while a message goes. Its sections
//   are drawn before the view's own (Plans, Landing), or after them when its class says `static at = "end"`.
// - `dialogs`: { name: Class } opened with openOverlay's `props.dialog`.
// - `groupCallouts(t, group, { act, busy })`: callouts of what a Feature shows about a group (derive.js groupOf's),
//   drawn in the group's dialog; `act(cx, what, work)` and `busy` are the host's own.
// - `slotMenu(t, { name, close })`: rows in the popup a slot's row in the panel opens on a right click (and its Slot
//   view's Move to group), above the groups to move it into; `close()` closes the popup.
// - `headerButtons(t)`: icon buttons in the panel's header, after Repos.
// - `notices(state)`: what to tell the user of the hub's State, [{ key, title, body?, level?, action? }]: the panel
//   posts each (notices.js) once its key is new, never for what was there when State first came.
// - `docButtons(t, { id, slot, issue, document, version })`: buttons beside a document a slot's Runbook waits for the
//   user to review (a Wait on it), in its row and its task popup: `id` the prefix of their ids, `version` its newest.
// - `wait`: the buttons of its own kind of Wait (its data side's `wait`, shared/features.js), which the Runbook Feature
//   draws in the task's row and its popup while it waits (and those of a Step of another kind waiting on it), never once
//   it's over: { for, buttons(t, { slot, step, popup }), fields?, overlay? }. `fields` is a class of what the user fills in, made once per popup of the task (`new fields({
//   slot, step })`, keeping its own fieldStates), whose `render(t, { slot, step })` is drawn there under what the task
//   asks; `popup`, given to the buttons drawn there alone, is { fields: that one or null, close() } (null in the row).
//   `buttons` gives [{ id, label, busy?, primary?, tooltip?, run(cx) }], each drawn with `busy` while the
//   promise its `run` answers is on, a refusal shown where it was clicked; `overlay(slot, step)` is what the notice and
//   the slot's waiting dot open, the task's own popup when it's missing.
// - `waiting(state)`: the slots with something of this Feature waiting for the user, { [slot]: [what] }, each what in
//   words or { what, overlay }: the panel draws each such slot's row as waiting on the user (Herdr's blocked dot),
//   whatever its agent is doing, a click on the dot opening the first one's overlay.

import { askOf } from "./shared/waits.js";
import close from "./feature-close.js";
import repoIssues from "./feature-repo-issues.js";
import issue from "./feature-issue.js";
import feedback from "./feature-feedback.js";
import planFeedback from "./feature-plan-feedback.js";
import properties from "./feature-properties.js";
import lead from "./feature-lead.js";
import wake from "./feature-wake.js";
import secrets from "./feature-secrets.js";
import scripts from "./feature-scripts.js";
import tenets from "./feature-tenets.js";
import runbook from "./feature-runbook.js";
import scriptRemoval from "./feature-script-removal.js";
import questions from "./feature-questions.js";
import templates from "./feature-templates.js";
import prUpdate from "./feature-pr-update.js";
import prReady from "./feature-pr-ready.js";
import missingRepo from "./feature-missing-repo.js";

// Read as they're drawn, never as this module loads: a Feature may load a view that draws Features (the issue popup
// opens the group dialog), so this module can load while that Feature's own module is still loading.
export const features = () => [close, repoIssues, issue, lead, feedback, planFeedback, secrets, tenets, templates, scripts, scriptRemoval, runbook, questions, properties, wake, prUpdate, prReady, missingRepo];

export const featureDialogs = () => Object.assign({}, ...features().map((f) => f.dialogs ?? {}));
export const slotButtons = (t, slot) => features().flatMap((f) => f.slotButtons?.(t, slot) ?? []);
// Each Feature's section of a Slot view, made for that view: { name, section, at } (`at` "start" or "end").
export const slotSections = (host, cx) => features().filter((f) => f.slotSection).map((f) => ({ name: f.name, section: new f.slotSection(host, cx), at: f.slotSection.at ?? "start" }));
export const slotMenu = (t, slot) => features().flatMap((f) => f.slotMenu?.(t, slot) ?? []);
export const headerButtons = (t) => features().flatMap((f) => f.headerButtons?.(t) ?? []);
export const featureNotices = (state) => features().flatMap((f) => f.notices?.(state) ?? []);
// What waits for the user, by slot, from every Feature: worked out once per State, since the panel draws it on every row.
const waitingKept = new WeakMap();
export function slotsWaiting(state) {
  if (!state) return {};
  if (!waitingKept.has(state)) {
    const out = {};
    for (const f of features()) for (const [slot, what] of Object.entries(f.waiting?.(state) ?? {})) out[slot] = [...(out[slot] ?? []), ...what.map((w) => (typeof w === "string" ? { what: w, overlay: null } : w))];
    waitingKept.set(state, out);
  }
  return waitingKept.get(state);
}
// What the Feature whose kind of Wait `step` asks the user by adds to it, or null.
export const waitUi = (step) => {
  const kind = askOf(step);
  return kind ? features().find((f) => f.wait?.for === kind.for)?.wait ?? null : null;
};
export const docButtons = (t, doc) => features().flatMap((f) => f.docButtons?.(t, doc) ?? []);
export const groupCallouts = (t, group, options) => features().flatMap((f) => f.groupCallouts?.(t, group, options) ?? []);
