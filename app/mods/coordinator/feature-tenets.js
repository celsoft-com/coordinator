// Tenets, its UI side (the data is shared/feature-tenets.js, the hub side hub/feature-tenets.js): a scale in the Slot
// view's row of buttons opening the popup of its repo's tenets, the user's alone: each numbered by its place, its text
// edited in place, its trash removing it, and a box adding one. What changes comes back as State's Events.

import { v_flex, h_flex, InputState } from "gpui-base";
import { fieldState } from "./drafts.js";
import { openOverlay, closeOverlay, props } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { changeFeature } from "./hub-features.js";
import { inputField } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, iconAction, taskRow, emptyList, failure } from "./ui.js";

const open = (repo) => openOverlay({ mod: "coordinator", kind: "dialog", width: 680, height: 0.7, props: { dialog: "tenets", repo } });

export class TenetsDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.error = null;
    this.newTenet = fieldState("new", InputState, { placeholder: "Add a tenet" });
    this.newTenet.on("submit", (_e, cx) => this.add(cx));
    this.newTenet.on("focus", (_e, cx) => { this.focusedNew = true; cx.notify(); });
    this.newTenet.on("blur", (_e, cx) => { this.focusedNew = false; cx.notify(); });
    // The one tenet edited in place: { id, text }.
    this.editing = null;
    this.editTenet = fieldState("edit", InputState);
    this.editTenet.on("submit", (_e, cx) => this.save(cx));
    this.editTenet.on("focus", (_e, cx) => { this.focusedEdit = true; cx.notify(); });
    this.editTenet.on("blur", (_e, cx) => { this.focusedEdit = false; this.save(cx); });
    follow(cx);
  }

  close() {
    closeOverlay(this.overlay);
  }

  ask(cx, change) {
    this.error = null;
    cx.spawn(async (cx) => {
      await changeFeature("tenets", props().repo, change).catch((e) => { this.error = e?.message ?? String(e); });
      cx.notify();
    });
  }

  add(cx) {
    const text = this.newTenet.value().trim();
    if (!text) return;
    this.newTenet.set_value("");
    cx.notify();
    this.ask(cx, { text });
  }

  edit(cx, tenet) {
    this.editing = { id: tenet.id, text: tenet.text };
    this.editTenet.set_value(tenet.text);
    this.editTenet.focus();
    cx.notify();
  }

  // The edit kept (Enter, or leaving the box): empty or unchanged text keeps what it had.
  save(cx) {
    const e = this.editing;
    if (!e) return;
    this.editing = null;
    const text = this.editTenet.value().trim();
    cx.notify();
    if (text && text !== e.text) this.ask(cx, { id: e.id, text });
  }

  render(t) {
    const repo = props().repo;
    const items = hubState()?.repoPlugins?.[repo]?.plugins?.tenets?.items ?? [];
    const rows = items.map((x, i) => taskRow(t, `tenet-${x.id}`, {
      number: `${i + 1}`,
      text: x.text,
      editing: this.editing?.id === x.id ? this.editTenet : null,
      focused: this.focusedEdit,
      onEdit: (cx) => this.edit(cx, x),
      onCancel: (cx) => { this.editing = null; cx.notify(); },
      onRemove: (cx) => this.ask(cx, { id: x.id, remove: true }),
    }));
    return dialogFrame(v_flex().id("tenets").size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, `Tenets of ${repo}`, () => this.close()))
      .child(intro(t, `Every agent of ${repo} upholds these over any design or plan it works on, and each running one is told when they change. Only you change them.`))
      .child(v_flex().id("tenets-list").flex_1().min_h(0).overflow_y_scrollbar().pt(10).children(rows.length ? rows : [emptyList(t, `${repo} has no tenets yet.`)]))
      .child(h_flex().pt(8).child(inputField(t, "tenet-new", this.newTenet, { focused: this.focusedNew })))
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)));
  }
}

export default {
  slotButtons: (t, slot) => [iconAction(t, "slot-tenets", "mods/coordinator/scale.svg", "Tenets", () => open(slot.repo))],
  dialogs: { tenets: TenetsDialog },
};
