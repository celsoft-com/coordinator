// Templates, its UI side (its data side is shared/feature-templates.js): the Runbooks panel, a view of the side panel
// opened from its icon in the panel's header. Its Templates tab lists every Template: the one every issue starts with,
// then the user's, then Coordinator's, each with its Steps and how many slots' Runbooks use it. One opened shows its
// editor: every Step by its kind, each edited in place, removed or dragged by its grip into place, Steps, Includes and
// Lanes added at the end, which slots use it and where each stands, and the Template made the one every issue starts
// with, duplicated, deleted (the user's own) or reset (the user's copy of one of Coordinator's). Every change goes
// through the Templates Feature, so it reaches each Runbook at the Steps it hasn't reached. Its Running tab lists
// every slot's Runbook, those waiting for the user first.

import { h_flex, v_flex, InputState } from "gpui-base";
import { fieldState } from "./drafts.js";
import { hubState, follow } from "./hub-state.js";
import { changeFeature } from "./hub-features.js";
import { pick } from "./slots.js";
import { openPanel, showSlot } from "./layout.js";
import { button, inputField, icon, words, tabs, segmented, checkbox, dropLine, meter } from "./ui-controls.js";
import { panelFrame, panelSection, listRow, stepRow, note, failure, label } from "./ui.js";
import { resolve, next, bound, templateOf } from "./shared/runbook.js";
import { libraryOf } from "./shared/feature-templates.js";

export const KIND_ICON = { work: "mods/coordinator/hammer.svg", wait: "mods/coordinator/hourglass.svg", script: "mods/coordinator/square-terminal.svg", action: "mods/coordinator/zap.svg", section: "mods/coordinator/layers.svg", lanes: "mods/coordinator/columns-2.svg" };
const KINDS = [["work", "Work"], ["wait", "Wait"], ["script", "Script"], ["action", "Action"]];
// What a Step of each kind needs beside its text, as its `with` holds it, and what the field asks.
const WITH = { wait: ["for", "waits on: user, plan, or step"], script: ["script", "the managed script: repo/name"], action: ["action", "the bus type, such as push"] };
const WAITS_ON = { user: "you", plan: "the plan's approval", step: "another slot's Step" };

// A Template asked to be opened, which the panel's next draw opens in its editor.
let requested = null;

// The Runbooks panel opened on the Template `name`, from wherever a Template is named (the Slot view's Runbook).
export function openTemplate(name) {
  requested = name;
  openPanel("runbooks");
}

const templatesOf = (state) => state?.hubPlugins?.hub?.plugins?.templates ?? { shipped: {}, yours: {} };

// Each slot's resolved Runbook, [[slot, tree]], those that resolve.
function runbooks(state) {
  const lib = libraryOf(state);
  return Object.entries(state?.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!runbook?.template) return [];
    try {
      return [[slot, resolve(runbook, lib)]];
    } catch {
      return [];
    }
  });
}

// The Steps under a resolved tree's items, in order, a Lane handed to a slot one Step.
const stepsOf = (items) => items.flatMap((x) => (x.kind === "section" && !x.to ? stepsOf(x.items) : x.kind === "lanes" ? stepsOf(x.lanes) : [x]));
// Whether a resolved tree holds a Section made from `name`.
const uses = (tree, name) => tree.template === name || (tree.items ?? tree.lanes ?? []).some((x) => (x.kind === "section" || x.kind === "lanes") && uses(x, name));
// What a Step's kind waits on, runs or does, in words.
function detailOf(x) {
  if (x.kind === "wait") return `waits on ${WAITS_ON[x.with?.for] ?? x.with?.for ?? "nothing named"}`;
  if (x.kind === "script") return `script: ${x.with?.script ?? "none named"}`;
  if (x.kind === "action") return `action: ${x.with?.action ?? "none named"}`;
  return null;
}
// Where a slot's Runbook stands, in words: waiting for the user, or the Step it's on, with how far it is.
function standing(tree) {
  const steps = stepsOf(tree.items);
  const done = steps.filter((x) => ["done", "skipped"].includes(x.state)).length;
  const { running, done: over } = next(tree);
  if (over) return { words: `${tree.template} · done`, mine: false };
  const wait = running.find((x) => x.kind === "wait" && ["user", "plan"].includes(x.with?.for));
  if (tree.held) return { words: `${tree.template} · waits for your approval of its Runbook`, mine: true };
  if (wait) return { words: `${tree.template} · waits for ${WAITS_ON[wait.with.for]}`, mine: true };
  const now = running[0] ?? next(tree).ready[0];
  return { words: `${tree.template} · on ${now?.address ?? "nothing"}, ${done} of ${steps.length}`, mine: false };
}

class RunbooksView {
  constructor(_host, cx) {
    follow(cx);
    // Its tab, and the Template open in its editor (null for the list).
    this.tab = "templates";
    this.template = null;
    this.error = null;
    this.editing = null;
    this.adding = null;
    this.naming = false;
    this.made = 0;
    this.dragging = null;
    this.overId = null;
    this.stepText = fieldState("runbooks.step", InputState);
    this.stepWith = fieldState("runbooks.with", InputState);
    this.newName = fieldState("runbooks.new", InputState);
  }

  ask(cx, change) {
    cx.spawn(async (cx) => {
      await changeFeature("templates", "hub", change).catch((e) => {
        this.error = e.message;
      });
      cx.notify();
    });
  }

  go(cx, what) {
    Object.assign(this, what);
    this.editing = null;
    this.adding = null;
    this.naming = false;
    cx.notify();
  }

  // Every Template by name, with what the list says of it.
  entries(state) {
    const { shipped = {}, yours = {} } = templatesOf(state);
    const lib = libraryOf(state);
    const start = bound(lib, "start");
    const trees = runbooks(state);
    return [...new Set([...Object.keys(yours), ...Object.keys(shipped)])].map((name) => {
      let steps = 0;
      try {
        steps = stepsOf(resolve({ template: name }, lib).items).length;
      } catch {}
      return {
        name,
        start: name === start,
        mine: Boolean(yours[name]),
        copy: Boolean(yours[name] && shipped[name]),
        steps,
        used: trees.filter(([, tree]) => uses(tree, name)),
      };
    });
  }

  list(t, state) {
    const all = this.entries(state);
    const row = (e) => listRow(t, `runbooks-template-${e.name}`, {
      icon: KIND_ICON.section,
      name: e.name,
      detail: [`${e.steps} Step${e.steps === 1 ? "" : "s"}`, e.copy ? "yours, from Coordinator's" : null, e.used.length ? `${e.used.length} slot${e.used.length === 1 ? "" : "s"}` : null].filter(Boolean).join(" · "),
      onClick: (cx) => this.go(cx, { template: e.name }),
    });
    const group = (title, items) => (items.length ? [label(t, title), ...items.map(row)] : []);
    return [
      ...group("Every issue starts with", all.filter((e) => e.start)),
      ...group("Your Templates", all.filter((e) => !e.start && e.mine)),
      ...group("Coordinator's", all.filter((e) => !e.start && !e.mine)),
      ...(this.naming
        ? [h_flex().gap(6).pt(8).items_center()
          .child(inputField(t, "runbooks-new-name", this.newName))
          .child(button(t, "runbooks-new-save", "Make it", (cx) => this.make(cx), { kind: "primary" }))]
        : []),
    ];
  }

  make(cx) {
    const name = this.newName.value().trim();
    if (!name) return;
    this.ask(cx, { save: name, template: { items: [] } });
    this.newName.set_value("");
    this.go(cx, { template: name });
  }

  // A fresh id for an item added to the Template, among its own.
  freshId(items) {
    const taken = new Set(items.flatMap((x) => [x.id, ...(x.lanes ?? []).map((l) => l.id)]));
    let id;
    do id = `s${(this.made += 1)}`;
    while (taken.has(id));
    return id;
  }

  // The Step edited (or added, `id` null) saved: its text, kind, and what its kind needs.
  saveStep(cx, items) {
    const e = this.editing;
    const text = this.stepText.value().trim();
    const kind = e.kind;
    const extra = this.stepWith.value().trim();
    this.editing = null;
    if (!text) return cx.notify();
    const { with: _w, ...base } = e.item ?? {};
    const step = { ...base, id: e.item?.id ?? this.freshId(items), kind, text, ...(WITH[kind] && extra ? { with: { [WITH[kind][0]]: extra } } : {}) };
    if (e.item) this.ask(cx, { apply: this.template, op: { edit: e.item.id, step } });
    else this.ask(cx, { apply: this.template, op: { add: step, after: items.at(-1)?.id ?? null } });
  }

  edit(cx, item) {
    this.editing = { item, kind: item?.kind ?? "work" };
    this.stepText.set_value(item?.text ?? "");
    this.stepWith.set_value(item && WITH[item.kind] ? String(item.with?.[WITH[item.kind][0]] ?? "") : "");
    this.stepText.focus();
    cx.notify();
  }

  editor(t, items) {
    const e = this.editing;
    return v_flex().id("tpl-step-editor").flex_1().min_w(0).gap(6)
      .child(inputField(t, "tpl-step-text", this.stepText))
      .child(segmented(t, "tpl-kind", KINDS, e.kind, (kind, cx) => {
        e.kind = kind;
        cx.notify();
      }))
      .when(Boolean(WITH[e.kind]), (el) => el.child(words(t, WITH[e.kind]?.[1] ?? "", { size: "meta", tone: "dim" })).child(inputField(t, "tpl-step-with", this.stepWith)))
      .child(h_flex().gap(6)
        .child(button(t, "tpl-step-save", `Save to ${this.template}`, (cx) => this.saveStep(cx, items), { kind: "primary" }))
        .child(button(t, "tpl-step-cancel", "Cancel", (cx) => {
          this.editing = null;
          cx.notify();
        }, { kind: "quiet" })));
  }

  // A Step dragged by its grip onto another takes its place: after it when it was above, before it when below.
  press(cx, id) {
    this.dragging = id;
    this.overId = null;
    cx.notify();
  }

  pointer(cx, id, e) {
    if (!this.dragging) return;
    if (!e.pressed_button) return this.release(cx);
    const { x, y } = e.local_position;
    const inside = x >= 0 && y >= 0 && x < e.bounds.width && y < e.bounds.height;
    if (inside === (this.overId === id)) return;
    this.overId = inside ? id : null;
    cx.notify();
  }

  drop(cx, items) {
    const from = items.findIndex((x) => x.id === this.dragging);
    const to = items.findIndex((x) => x.id === this.overId);
    const id = this.dragging;
    this.release(cx);
    if (from < 0 || to < 0 || from === to) return;
    this.ask(cx, { apply: this.template, op: { move: id, after: to > from ? items[to].id : items[to - 1]?.id ?? null } });
  }

  release(cx) {
    this.dragging = null;
    this.overId = null;
    cx.notify();
  }

  // The item of a Template as its editor lists it: a Step by its kind, an Include naming what it includes (a click
  // opening it), Lanes naming theirs.
  itemRow(t, x, items, changed) {
    const id = `tpl-step-${x.id}`;
    const common = {
      dragged: this.dragging === x.id,
      onPress: (cx) => this.press(cx, x.id),
      onPointer: this.dragging ? (cx, e) => this.pointer(cx, x.id, e) : null,
      onRemove: (cx) => this.ask(cx, { apply: this.template, op: { remove: x.id } }),
    };
    if (x.include) return stepRow(t, id, { ...common, glyph: icon(t, KIND_ICON.section), text: `Includes ${x.include.join(", ")}`, detail: x.to ? "run by a slot of its own" : "click to open it", onClick: (cx) => this.go(cx, { template: x.include[0] }) });
    if (x.lanes) return stepRow(t, id, { ...common, glyph: icon(t, KIND_ICON.lanes), text: `Side by side: ${x.lanes.map((l) => l.include.join(", ")).join(" · ")}` });
    const editing = this.editing?.item?.id === x.id;
    return stepRow(t, id, {
      ...common,
      glyph: icon(t, KIND_ICON[x.kind] ?? KIND_ICON.work),
      text: x.text,
      detail: [detailOf(x), changed.has(x.id) ? "changed from Coordinator's" : null].filter(Boolean).join(" · ") || null,
      editor: editing ? this.editor(t, items) : null,
      onClick: (cx) => this.edit(cx, x),
    });
  }

  startAdding(cx, what) {
    this.adding = this.adding === what ? null : what;
    cx.notify();
  }

  // What adds to the end: a Step, an Include of another Template, or Lanes; the latter two pick a Template first.
  adder(t, state, items) {
    if (this.editing && !this.editing.item) return [stepRow(t, "tpl-step-new", { glyph: icon(t, KIND_ICON[this.editing.kind]), text: "", editor: this.editor(t, items) })];
    const after = items.at(-1)?.id ?? null;
    const others = this.entries(state).map((e) => e.name).filter((n) => n !== this.template);
    const picked = (cx, name) => {
      const id = this.freshId(items);
      const item = this.adding === "lanes" ? { id, lanes: [{ id: this.freshId(items), include: [name] }] } : { id, include: [name] };
      this.adding = null;
      this.ask(cx, { apply: this.template, op: { add: item, after } });
    };
    return [
      h_flex().gap(6).pt(6)
        .child(button(t, "tpl-add-step", "Add a Step", (cx) => this.edit(cx, null), { kind: "quiet", icon: "mods/workspace-chrome/plus.svg" }))
        .child(button(t, "tpl-include", "Include a Template", (cx) => this.startAdding(cx, "include"), { kind: "quiet", selected: this.adding === "include" }))
        .child(button(t, "tpl-lanes", "Lanes", (cx) => this.startAdding(cx, "lanes"), { kind: "quiet", selected: this.adding === "lanes" })),
      ...(this.adding
        ? [h_flex().gap(6).pt(6).flex_wrap().children(others.map((name) => button(t, `tpl-include-${name}`, name, (cx) => picked(cx, name), { kind: "secondary" })))]
        : []),
    ];
  }

  editorOf(t, state) {
    const name = this.template;
    const { shipped = {}, yours = {} } = templatesOf(state);
    const lib = libraryOf(state);
    let items;
    try {
      items = templateOf(lib, name).items;
    } catch (e) {
      return [failure(t, e.message)];
    }
    const mine = yours[name];
    const changed = new Set((mine?.from === name ? mine.overrides ?? [] : []).flatMap((o) => [o.edit, o.add?.id].filter(Boolean)));
    const start = bound(lib, "start") === name;
    const used = runbooks(state).filter(([, tree]) => uses(tree, name));
    const rows = items.map((x) => this.itemRow(t, x, items, changed));
    const over = items.findIndex((x) => x.id === this.overId);
    const from = items.findIndex((x) => x.id === this.dragging);
    if (this.dragging && over >= 0 && over !== from) rows.splice(over > from ? over + 1 : over, 0, dropLine(t, "tpl-drop"));
    return [
      note(t, mine?.from === name ? `Your copy of Coordinator's ${name}: what you haven't changed follows Coordinator's.` : mine ? "Yours." : `Coordinator's: a change makes your copy of it.`),
      note(t, `Every change reaches the ${used.length} Runbook${used.length === 1 ? "" : "s"} using it at the Steps they haven't reached.`),
      ...used.map(([slot, tree]) => listRow(t, `tpl-used-${slot}`, { name: slot, detail: standing(tree).words, onClick: (cx) => this.openSlot(cx, slot) })),
      h_flex().gap(8).pt(8).items_center()
        .child(checkbox(t, "tpl-every-issue", start, (cx) => this.bind(cx, state, name, !start)))
        .child(words(t, "Every issue starts with it", { size: "small", tone: "muted" })),
      panelSection(t, "Steps"),
      v_flex().id("tpl-steps").w_full().when(Boolean(this.dragging), (el) => el.on_window_mouse_up("left", (_e, cx) => this.drop(cx, items))).children(rows),
      ...this.adder(t, state, items),
      h_flex().gap(6).pt(16)
        .child(button(t, "tpl-duplicate", "Duplicate", (cx) => this.ask(cx, { save: `${name}-copy`, template: mine ?? shipped[name] }), { kind: "quiet" }))
        .when(Boolean(mine) && !shipped[name], (el) => el.child(button(t, "tpl-delete", "Delete", (cx) => {
          this.ask(cx, { remove: name });
          this.go(cx, { template: null });
        }, { kind: "quiet" })))
        .when(Boolean(mine) && Boolean(shipped[name]), (el) => el.child(button(t, "tpl-reset", "Reset to Coordinator's", (cx) => this.ask(cx, { remove: name }), { kind: "quiet" }))),
    ];
  }

  // The Template every issue starts with made `name` (another unbound first), or none.
  bind(cx, state, name, on) {
    const current = bound(libraryOf(state), "start");
    if (on && current && current !== name) this.ask(cx, { bind: current, on: [] });
    this.ask(cx, { bind: name, on: on ? ["start"] : [] });
  }

  openSlot(cx, slot) {
    pick(slot);
    showSlot();
    cx.notify();
  }

  running(t, state) {
    const all = runbooks(state).map(([slot, tree]) => ({ slot, ...standing(tree), tree }));
    if (!all.length) return [note(t, "No slot has a Runbook.")];
    return [...all.filter((x) => x.mine), ...all.filter((x) => !x.mine)].map((x) => {
      const steps = stepsOf(x.tree.items);
      const done = steps.filter((s) => ["done", "skipped"].includes(s.state)).length;
      return v_flex().w_full()
        .child(listRow(t, `runbooks-slot-${x.slot}`, { name: x.slot, detail: x.words, onClick: (cx) => this.openSlot(cx, x.slot), right: x.mine ? words(t, "needs you", { size: "meta", tone: "accent" }) : null }))
        .child(h_flex().px(10).pb(4).child(meter(t, steps.length ? done / steps.length : 0, { tone: "done" })));
    });
  }

  render(t) {
    if (requested) {
      this.go({ notify() {} }, { tab: "templates", template: requested });
      requested = null;
    }
    const state = hubState();
    const editing = this.tab === "templates" && this.template;
    const body = v_flex().id("runbooks-body").flex_1().min_h(0).px(12).pb(16).overflow_y_scrollbar()
      .when(!editing, (el) => el.child(tabs(t, "runbooks-tab", [["templates", "Templates"], ["running", "Running"]], this.tab, (tab, cx) => this.go(cx, { tab }))))
      .children(!state ? [note(t, "Waiting for the hub's State.")] : editing ? this.editorOf(t, state) : this.tab === "running" ? this.running(t, state) : this.list(t, state))
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)));
    const right = editing ? null : button(t, "runbooks-new", "New Template", (cx) => {
      this.naming = true;
      this.newName.focus();
      cx.notify();
    }, { kind: "quiet", icon: "mods/workspace-chrome/plus.svg" });
    return panelFrame(t, "runbooks", editing ? this.template : "Runbooks", body, { back: editing ? (cx) => this.go(cx, { template: null }) : null, right });
  }
}

export default {
  name: "templates",
  panels: [{ id: "runbooks", title: "Runbooks", icon: "mods/coordinator/book-open-check.svg", button: "sidebar", view: RunbooksView }],
};
