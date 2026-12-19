// Runbook, its UI side: the Slot view's Runbook section (its data side is shared/feature-runbook.js). With none, or
// one done, a Start button per Template; otherwise its Steps in order, grouped by the Section (the Template) each came
// from, each group with its progress, folded by a click and opening its Template in the Runbooks panel, Lanes labelled, the Step its
// agent is on selected, each unfinished Step with Done and each unstarted one with Skip, the header's Approve while
// it's held and Hold otherwise, and the Overrides its Templates' edits set aside. A Step waiting for the user has
// Approve in place of Done, and is posted as a notice. An unfinished Step clicked is edited in place, kept for this
// slot alone or in its Template; the Start row also picks the Template every issue started in a slot gets.

import { h_flex, v_flex, InputState } from "gpui-base";
import { fieldState } from "./drafts.js";
import { hubState } from "./hub-state.js";
import { changeFeature } from "./hub-features.js";
import { button, inputField, meter } from "./ui-controls.js";
import { panelSection, panelRow, label, groupHeader } from "./ui.js";
import { openTemplate } from "./feature-templates.js";
import { resolve, next, bound } from "./shared/runbook.js";
import { libraryOf } from "./shared/feature-templates.js";

const STATE = { running: "now", done: "done", skipped: "skipped" };
const FINISHED = ["done", "skipped"];
const idOf = (address) => `slot-step-${address.split("/").join("-")}`;
const groupIdOf = (address) => `slot-group-${address ? address.split("/").join("-") : "top"}`;
// The Steps under a resolved Section's items, a Lane handed to a slot one Step.
const stepsOf = (items) => items.flatMap((x) => (x.kind === "section" && !x.to ? stepsOf(x.items) : x.kind === "lanes" ? stepsOf(x.lanes) : [x]));

class RunbookSection {
  constructor(host) {
    this.host = host;
    // The one Step being edited in place: its slot, address, id, raw item and the Template its Section is made from.
    this.editing = null;
    // The groups folded, by their ids.
    this.folded = new Set();
    this.editStep = fieldState("runbook.edit", InputState);
    this.editStep.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.editStep.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
  }

  ask(cx, slot, change, feature = "runbook") {
    cx.spawn(async (cx) => {
      await changeFeature(feature, slot, change).catch((e) => this.host.fail(e));
      cx.notify();
    });
  }

  edit(cx, slot, x, template) {
    this.editing = { slot, address: x.address, id: x.id, item: x.item, template };
    this.editStep.set_value(x.item.text);
    this.editStep.focus();
    cx.notify();
  }

  // The edit kept where the user chose: this slot alone, or the Template, which every Runbook made from it gets when
  // it reaches that Step (the user's own copy of one of Coordinator's made first). Empty or unchanged text keeps what
  // it had.
  save(cx, where) {
    const e = this.editing;
    this.editing = null;
    const text = this.editStep.value().trim();
    cx.notify();
    if (!e || !text || text === e.item.text) return;
    if (where === "slot") this.ask(cx, e.slot, { edit: e.address, step: { text } });
    else this.ask(cx, "hub", { apply: e.template, op: { edit: e.id, step: { ...e.item, text } } }, "templates");
  }

  editor(t) {
    const e = this.editing;
    return h_flex().id(`${idOf(e.address)}-editor`).w_full().gap(6).py(3).items_center()
      .child(inputField(t, `${idOf(e.address)}-edit`, this.editStep, { focused: this.focused }))
      .child(button(t, `${idOf(e.address)}-to-slot`, "This slot", (cx) => this.save(cx, "slot"), { kind: "quiet", tooltip: "Change this Step for this slot alone" }))
      .child(button(t, `${idOf(e.address)}-to-template`, "Template", (cx) => this.save(cx, "template"), { kind: "quiet", tooltip: `Change it in ${e.template}, for every Runbook made from it that hasn't reached it` }))
      .child(button(t, `${idOf(e.address)}-cancel`, "Cancel", (cx) => { this.editing = null; cx.notify(); }, { kind: "quiet" }));
  }

  // Every Template the slot can start from, the user's then Coordinator's, and which one every issue started in a
  // slot gets (none, or one bound to start; choosing another binds it instead).
  starts(t, slot) {
    const state = hubState();
    const templates = state?.hubPlugins?.hub?.plugins?.templates ?? {};
    const names = [...new Set([...Object.keys(templates.yours ?? {}), ...Object.keys(templates.shipped ?? {})])];
    const current = bound(libraryOf(state), "start");
    const bind = (cx, name) => {
      if (current && current !== name) this.ask(cx, "hub", { bind: current, on: [] }, "templates");
      if (name) this.ask(cx, "hub", { bind: name, on: ["start"] }, "templates");
    };
    return [
      h_flex().id("slot-runbook-start").gap(6).flex_wrap().pt(4)
        .children(names.map((name) => button(t, `slot-runbook-start-${name}`, `Start ${name}`, (cx) => this.ask(cx, slot, { use: name }), { kind: "quiet", tooltip: `Start this slot's Runbook from the Template ${name}` }))),
      label(t, "Every issue started in a slot gets"),
      h_flex().id("slot-runbook-bind").gap(6).flex_wrap()
        .child(button(t, "slot-runbook-bind-none", "No Runbook", (cx) => bind(cx, null), { kind: "quiet", selected: !current }))
        .children(names.map((name) => button(t, `slot-runbook-bind-${name}`, name, (cx) => bind(cx, name), { kind: "quiet", selected: current === name, tooltip: `Start ${name} for every issue started in a slot from now on` }))),
    ];
  }

  // A Section as a group: its header (its Template, how far it is, and a button opening that Template in the Runbooks
  // panel; a click folds it) over a bar of its progress, then its items unless folded.
  group(t, slot, address, name, template, items) {
    const id = groupIdOf(address);
    const steps = stepsOf(items);
    const done = steps.filter((x) => FINISHED.includes(x.state)).length;
    const folded = this.folded.has(id);
    const toggle = (cx) => {
      if (folded) this.folded.delete(id);
      else this.folded.add(id);
      cx.notify();
    };
    return [
      v_flex().w_full()
        .child(groupHeader(t, id, name, `${done} of ${steps.length}`, toggle, [button(t, `${id}-template`, "Template", () => openTemplate(template), { kind: "quiet", stop: true, tooltip: `Open ${template} in Runbooks, to change it for every Runbook made from it` })], { icon: "layers", folded }))
        .child(h_flex().px(8).pb(4).child(meter(t, steps.length ? done / steps.length : 0, { tone: "done" }))),
      ...(folded ? [] : this.rows(t, slot, items, template)),
    ];
  }

  // A resolved Runbook's items in order, each Section a group of what it holds and Lanes a label before theirs.
  rows(t, slot, items, template) {
    return items.flatMap((x) => {
      // A Section handed to a slot of its own shows where, its Steps being that slot's.
      if (x.kind === "section" && x.to) return [label(t, `${x.address}: ${x.template}, ${x.state === "done" ? "done" : x.waiting?.slot ? `handed to ${x.waiting.slot}` : "for a slot of its own"}`)];
      if (x.kind === "section") return this.group(t, slot, x.address, `${x.address}: ${x.template}`, x.template, x.items);
      if (x.kind === "lanes") return [label(t, `${x.address}: side by side`), ...this.rows(t, slot, x.lanes, template)];
      if (this.editing?.slot === slot && this.editing.address === x.address) return [this.editor(t)];
      const open = !FINISHED.includes(x.state);
      const yours = x.kind === "wait" && x.with?.for === "user";
      return [panelRow(t, idOf(x.address), {
        name: x.address,
        detail: [STATE[x.state], x.text].filter(Boolean).join(" · "),
        selected: x.state === "running",
        onClick: open ? (cx) => this.edit(cx, slot, x, template) : undefined,
        right: [
          open ? button(t, `${idOf(x.address)}-done`, yours ? "Approve" : "Done", (cx) => this.ask(cx, slot, { close: x.address }), { kind: yours && x.state === "running" ? "primary" : "quiet", tooltip: yours ? "Approve, so the Runbook goes on" : "Mark this Step done" , stop: true }) : null,
          open && x.state !== "running" ? button(t, `${idOf(x.address)}-skip`, "Skip", (cx) => this.ask(cx, slot, { skip: x.address }), { kind: "quiet", tooltip: "Skip this Step" , stop: true }) : null,
        ],
      })];
    });
  }

  render(t, { name, data }) {
    if (!data?.template) return [panelSection(t, "Runbook"), ...this.starts(t, name)];
    let tree;
    try {
      tree = resolve(data, libraryOf(hubState()));
    } catch (e) {
      return [panelSection(t, "Runbook"), panelRow(t, "slot-runbook-failed", { name: data.template, detail: e.message })];
    }
    const done = next(tree).done;
    const header = done ? null
      : data.held ? button(t, "slot-runbook-release", "Approve", (cx) => this.ask(cx, name, { release: true }), { kind: "primary", tooltip: "Approve this Runbook, so its Steps start" })
      : button(t, "slot-runbook-hold", "Hold", (cx) => this.ask(cx, name, { hold: true }), { kind: "quiet", tooltip: "Hold this Runbook: nothing more starts until you approve it" });
    return [
      panelSection(t, `Runbook: ${data.template}${done ? ", done" : data.held ? ", waiting for your approval" : ""}`, header),
      ...this.group(t, name, "", tree.template, tree.template, tree.items),
      ...(tree.orphans.length ? [label(t, "Set aside: their Step or place is gone"), ...tree.orphans.map((o, i) => panelRow(t, `slot-runbook-orphan-${i}`, { name: o.section || o.template || "top", detail: JSON.stringify(o.op) }))] : []),
      ...(done ? this.starts(t, name) : []),
    ].filter(Boolean);
  }
}

// A notice for each Step that waits for the user, once per time it began.
function notices(state) {
  const lib = libraryOf(state);
  return Object.entries(state?.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!runbook?.template) return [];
    try {
      return next(resolve(runbook, lib)).running
        .filter((x) => x.kind === "wait" && x.with?.for === "user")
        .map((x) => ({ key: `runbook-wait:${slot}:${x.address}:${x.at}`, title: `${slot} waits for you`, body: `${x.text} Approve it in its Slot view's Runbook.` }));
    } catch {
      return [];
    }
  });
}

export default { name: "runbook", slotSection: RunbookSection, notices };
