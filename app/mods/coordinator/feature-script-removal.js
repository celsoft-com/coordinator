// Script removal, its UI side (its data side is shared/feature-script-removal.js): Review, on the task of a slot whose
// agent proposes removing a managed script, opens it with why, what still uses it and its content; Remove takes away
// exactly the version shown, and Decline keeps it.

import { v_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { changeFeature, featureAction } from "./hub-features.js";
import { CodeStates, detailOf, version } from "./feature-scripts.js";
import { scriptIn } from "./shared/feature-scripts.js";
import { KIND, usedBy } from "./shared/feature-script-removal.js";
import { onRunbook, stepsIn } from "./shared/runbook.js";
import { treeOf } from "./shared/feature-runbook.js";
import { asksUser } from "./shared/waits.js";
import { words, button } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, listRow, note, actionRow } from "./ui.js";

const CONTENT = "script-removal-content";

export class ScriptRemovalDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.slot = props().slot;
    this.address = props().address;
    this.busy = null;
    this.error = null;
    this.codes = new CodeStates();
    this.keepCode();
    follow(cx, () => {
      this.keepCode();
      if (this.busy && !this.asked()) this.close();
    });
  }

  // The task as it waits now, with its script and what still uses it, or null once it doesn't.
  asked() {
    const state = hubState();
    const data = state?.slots?.[this.slot]?.plugins?.runbook;
    const step = onRunbook(data) ? stepsIn(treeOf(data, state, this.slot).items).find((x) => x.address === this.address) : null;
    if (step?.with?.for !== KIND || !asksUser(state, this.slot, step)) return null;
    return { step, ...scriptIn(state, this.slot, step.with.script) };
  }

  // Worked out as State arrives, never while drawing.
  keepCode() {
    const w = this.asked();
    this.id = w?.id ?? this.id;
    this.used = w ? usedBy(hubState(), w.repo, w.name) : [];
    this.codes.keep(w ? [{ id: CONTENT, v: w.item.approved }] : []);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.codes.forget();
    closeOverlay(this.overlay);
  }

  decide(cx, busy, work) {
    if (this.busy) return;
    this.busy = busy;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work();
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = null;
      cx.notify();
    });
  }

  review(t, w) {
    const v = w.item.approved;
    return [
      intro(t, `${this.slot} asks to remove it: ${w.step.with.reason}`),
      words(t, `${v.description ? `${v.description.replace(/\.$/, "")}. ` : ""}${detailOf(v)}.`),
      ...(this.used.length
        ? [label(t, "Still used by"), ...this.used.map((u, i) => listRow(t, `script-removal-use-${i}`, { name: u.what, detail: u.where }))]
        : [words(t, "No Runbook, task or landing script uses it.", { size: "small", tone: "dim" })]),
      words(t, `${this.used.length ? "A task naming it fails when it's reached. " : ""}Removing can't be undone.`, { size: "small", tone: "dim" }),
      version(t, this.codes, CONTENT, "Approved", v),
    ];
  }

  render(t) {
    const w = this.asked();
    const decide = (id, name, busy, kind, work) => button(t, `script-removal-${id}`, this.busy === busy ? busy : name, (cx) => this.decide(cx, busy, work), { kind, disabled: Boolean(this.busy) });
    return dialogFrame(v_flex().id("script-removal").size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, `Remove ${this.id ?? "a script"}`, () => this.close()))
      .child(v_flex().id("script-removal-body").flex_1().min_h(0).overflow_y_scrollbar().pt(6).gap(4)
        .children(w ? this.review(t, w) : [note(t, `Removing ${this.id ?? "this script"} isn't waiting for you now.`)]))
      .when(Boolean(this.error), (el) => el.child(note(t, this.error, "blocked")))
      .when(Boolean(w), (el) => el.child(actionRow().pt(12)
        .child(decide("remove", "Remove", "Removing…", "primary", () => changeFeature("scripts", w.repo, { remove: w.name, version: w.step.with.version })))
        .child(decide("decline", "Decline", "Declining…", "secondary", () => featureAction("script-removal", this.slot, "decline", { address: this.address })))));
  }
}

const overlay = (slot, step) => ({ mod: "coordinator", kind: "dialog", width: 900, height: 0.85, props: { dialog: "script-removal", slot, address: step.address } });

export default {
  name: "script-removal",
  dialogs: { "script-removal": ScriptRemovalDialog },
  wait: {
    for: KIND,
    buttons: (_t, { slot, step }) => [{ id: "review", label: "Review", primary: true, tooltip: "Read why and what still uses it, then remove or keep it", run: () => void openOverlay(overlay(slot, step)) }],
    overlay,
  },
};
