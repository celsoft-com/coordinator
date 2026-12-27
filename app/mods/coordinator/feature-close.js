// The Close Prompt, a Feature (features.js): opened by closing a slot (the Slot view's Close, its button here) or an
// issue (its popup, its dialog): a checkbox for each thing it can close, the one clicked ticked and the rest not, so
// nothing more closes unless ticked. A slot's issue is offered when it's the issue's last Open Slot; an issue's Open
// Slots are offered, each saying what work it hasn't landed. Closing a slot is the hub removing it (its space's
// terminals ended, its worktree deleted, its branch with it once landed, the slot out of State); closing an issue is
// the hub's.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, spaces, panes } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { issueOf, slotRecordOf } from "./shared/derive.js";
import { machineLabel } from "./machine.js";
import { slotState, placeOf, slotOfSpace, removeSlot } from "./slots.js";
import { closeIssue } from "./hub-issues.js";
import { words, button } from "./ui-controls.js";
import { tilde, dialogFrame, dialogHeader, intro, checkRow, note, iconAction } from "./ui.js";
import { reportError } from "./errors.js";

// An issue's Open Slots: each of its repos' slots the hub has started and not closed (on a machine in its State:
// working, stopped, or landed with its worktree still there), with its space in this app's Herdr when it's open here.
export function openSlotsOf(issue, ss = spaces(), ps = panes()) {
  return issue.slots.filter((x) => x.machine && x.status !== "not started").map((x) => ({ name: x.slot, space: spaceOf(x.slot, ss, ps), machine: x.machine ?? null }));
}

// A slot's space in this app's Herdr, or null.
const spaceOf = (name, ss, ps) => ss.find((space) => {
  const slot = slotOfSpace(space, ps);
  return slot && `${slot.repo}@${slot.group}` === name;
}) ?? null;

// What the Close Prompt lists, from `from` ({ slot } for a slot's, by name, { slug } for an issue): `slots` ({ name, space,
// machine }) and `issue` ({ slug, title }, or null) to tick, `clicked` (what the user clicked: a slot's name, or
// "issue"), and `keeps` ({ slug, open }) when a slot's issue isn't offered because others are still open.
export function closeChoices(state, from, ss = spaces(), ps = panes()) {
  if (from.slug) {
    const issue = issueOf(state, from.slug);
    if (!issue) return { slots: [], issue: null, clicked: null, keeps: null };
    return { slots: openSlotsOf(issue, ss, ps), issue: { id: issue.id, slug: issue.slug, title: issue.title }, clicked: "issue", keeps: null };
  }
  if (!from.slot) return { slots: [], issue: null, clicked: null, keeps: null };
  // Its space here, when it has one; its machine that space's, else its record's (none for a slot never started).
  const space = spaceOf(from.slot, ss, ps);
  const mine = { name: from.slot, space, machine: space?.machine ?? state.slots?.[from.slot]?.machine ?? null };
  // The issue it works on now (its record's).
  const slug = state.slots?.[mine.name]?.issue;
  const issue = slug ? issueOf(state, slug) : null;
  if (!issue || issue.state === "closed" || !issue.slots.some((x) => x.slot === mine.name)) return { slots: [mine], issue: null, clicked: mine.name, keeps: null };
  const others = openSlotsOf({ slots: issue.slots.filter((x) => x.status !== "ended") }, ss, ps).filter((o) => o.name !== mine.name).map((o) => o.name);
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

export const openClose = (from) => openOverlay({ mod: "coordinator", kind: "dialog", width: 540, height: 440, props: { dialog: "close", ...from } });

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export class CloseDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.handle = cx.focus_handle();
    const p = props() ?? {};
    this.from = p.slug ? { slug: p.slug } : { slot: p.slot };
    // Ticked or not, by slot name and "issue"; what the user clicked starts ticked.
    this.ticks = new Map();
    // What each slot's worktree holds (read by the hub, slots.js slotState), or { error }, by name, read once.
    this.states = {};
    this.error = null;
    this.busy = false;
    this.handle.focus();
    follow(cx, () => this.look(cx));
    this.look(cx);
  }

  get choices() {
    return closeChoices(hubState() ?? {}, this.from);
  }

  ticked(key) {
    return this.ticks.get(key) ?? key === this.choices.clicked;
  }

  // Each slot listed has its worktree read on its machine, once.
  look(cx) {
    for (const s of this.choices.slots) {
      if (s.name in this.states) continue;
      this.states[s.name] = null;
      cx.spawn(async (cx) => {
        try {
          this.states[s.name] = await slotState(s.name, s.machine);
        } catch (e) {
          this.states[s.name] = { error: String(e?.message ?? e) };
          reportError("close dialog", e);
        }
        cx.notify();
      });
    }
  }

  // What's ticked, when it can all be closed: every ticked slot's worktree read. Else null.
  ready() {
    const c = this.choices;
    const keys = new Set([...c.slots.map((s) => s.name), ...(c.issue ? ["issue"] : [])].filter((k) => this.ticked(k)));
    if (!keys.size || c.slots.some((s) => keys.has(s.name) && (!this.states[s.name] || this.states[s.name].error))) return null;
    return keys;
  }

  close() {
    closeOverlay(this.overlay);
  }

  run(cx) {
    const keys = this.ready();
    if (this.busy || !keys) return;
    const choices = this.choices;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await closeTicked(choices, keys, this.states);
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("close dialog", e);
        this.busy = false;
        cx.notify();
      }
    });
  }

  tick(key, cx) {
    this.ticks.set(key, !this.ticked(key));
    cx.notify();
  }

  // A slot's line: what closing it does, its open pull request, and the work it hasn't landed.
  slotRow(t, s) {
    const st = this.states[s.name];
    const pr = slotRecordOf(hubState() ?? {}, s.name).landing;
    const detail = st?.gone ? `It has no worktree${s.machine ? ` on ${machineLabel(s.machine)}` : ""}: closing takes the slot off the list.` : [
      `Closes its agent and space, and deletes its worktree, ${s.space ? tilde(placeOf(s.space)) : `~/.herdr/worktrees/${s.name.replace("@", "/")}`}, on ${machineLabel(s.machine)}, its branch with it once landed, and takes the slot off the list.`,
      pr?.state === "pr" ? `Its pull request stays open (${pr.url}), and still lands it when it merges; the slot leaves the list then.` : null,
    ].filter(Boolean).join(" ");
    const lost = st && !st.gone && !st.error ? [
      st.dirty ? `${plural(st.dirty, "uncommitted change")}, lost on closing` : null,
      st.unlanded ? `${plural(st.unlanded, "commit")} not landed, kept on its branch${st.unpushed ? ` (${st.unpushed} only on ${machineLabel(s.machine)})` : ""}` : null,
    ].filter(Boolean) : [];
    const warn = st?.error ? `Couldn't look at its worktree: ${st.error}` : lost.length ? `Unlanded work: ${lost.join("; ")}.` : null;
    return checkRow(t, `cl-${s.name}`, { on: this.ticked(s.name), name: `Slot ${s.name}`, detail, warn, onClick: (cx) => this.tick(s.name, cx) });
  }

  issueRow(t, c) {
    const detail = `"${c.issue.title}".${c.clicked === "issue" ? "" : " This is its last open slot."}`;
    return checkRow(t, "cl-issue", { on: this.ticked("issue"), name: `Issue ${c.issue.slug}`, detail, onClick: (cx) => this.tick("issue", cx) });
  }

  render(t) {
    const c = this.choices;
    const title = this.from.slug ? `Close issue ${this.from.slug}?` : `Close ${this.from.slot}?`;
    const rows = [...c.slots.map((s) => this.slotRow(t, s)), ...(c.issue ? [this.issueRow(t, c)] : [])];
    if (c.clicked === "issue") rows.unshift(rows.pop());
    const checking = c.slots.some((s) => !this.states[s.name]);
    const gone = !c.clicked ? (this.from.slug ? (hubState() ? "This issue is gone." : "Reading the issue…") : "This slot is gone already.") : null;
    return dialogFrame(v_flex().id("close").track_focus(this.handle).size_full().min_h(0).p(18).gap(6), t)
      .on_key_down((e, cx) => {
        if (e.key === "escape") this.close();
        else if (e.key === "enter") this.run(cx);
        else return;
        cx.stop_propagation();
      })
      .child(dialogHeader(t, title, () => this.close()))
      .child(intro(t, gone ?? "Pick what to close. What you leave unticked stays."))
      .child(v_flex().id("close-rows").flex_1().min_h(0).overflow_y_scrollbar().gap(2)
        .children(rows)
        .when(Boolean(c.keeps), (el) => el.child(note(t, c.keeps ? `Issue ${c.keeps.slug} stays open: ${c.keeps.open.join(", ")} ${c.keeps.open.length > 1 ? "are" : "is"} still open.` : "")))
        .when(checking, (el) => el.child(note(t, "Checking for unlanded work…"))))
      .child(div().pt(6).child(h_flex().gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .child(button(t, "cl-cancel", "Cancel", () => this.close(), { size: "dialog" }))
        .child(button(t, "cl-close", this.busy ? "Closing…" : "Close", (cx) => this.run(cx), { size: "dialog", kind: "primary", disabled: !this.ready() || this.busy }))));
  }
}

export default {
  name: "close",
  dialogs: { close: CloseDialog },
  // Close, for a slot with its space open here, or one never started (on no machine, so it has none); never the Error
  // Watcher's. One whose agent ended keeps its space, its shell there (hub/slot-tab.js), and so its Close.
  slotButtons: (t, slot) => ((slot.space || !hubState()?.slots?.[slot.name]?.machine) && hubState()?.errorWatch?.slot !== slot.name ? [iconAction(t, "slot-close", "mods/coordinator/trash.svg", "Close", () => openClose({ slot: slot.name }))] : []),
};
