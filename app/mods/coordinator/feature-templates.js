// Templates, its UI side (its data side is shared/feature-templates.js): the Runbooks popup, opened from its icon in
// the panel's header and from a Runbook's Edit in the Slot view. A Runbook (a Template, its name in code) is a reusable
// list of tasks and the Runbooks it includes. On the left every Runbook: those an event runs first, under the event,
// then those included or added by hand. On the right the one picked: its tasks by kind, each edited in place, removed
// or dragged by its grip into place, tasks, Includes and Lanes added at the end, the events that run it, the slots
// using it, and Duplicate, Delete (the user's own) and Reset (the user's copy of one of Coordinator's). Every change
// goes through the Templates Feature; a slot keeps its own copy, so a change reaches one only as the user re-applies it
// there.

import { h_flex, v_flex, InputState } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { fieldState } from "./drafts.js";
import { hubState, follow } from "./hub-state.js";
import { changeFeature } from "./hub-features.js";
import { pick } from "./slots.js";
import { showSlot } from "./layout.js";
import { button, inputField, icon, words, segmented, dropLine, surface } from "./ui-controls.js";
import { dialogFrame, dialogHeader, navItem, label, listRow, stepRow, note, failure, countButton } from "./ui.js";
import { resolve, next, bound, templateOf, onRunbook } from "./shared/runbook.js";
import { factsOf } from "./shared/feature-runbook.js";
import { libraryOf, EVENTS } from "./shared/feature-templates.js";

export const KIND_ICON = { work: "mods/coordinator/hammer.svg", wait: "mods/coordinator/hourglass.svg", script: "mods/coordinator/square-terminal.svg", action: "mods/coordinator/zap.svg", section: "mods/coordinator/book-open-check.svg", lanes: "mods/coordinator/columns-2.svg" };
const KINDS = [["work", "Work"], ["wait", "Wait"], ["script", "Script"], ["action", "Action"]];
// What a task of each kind needs beside its text, as its `with` holds it, and what the field asks.
const WITH = { wait: ["for", "waits on: user, plan, or step"], script: ["script", "the managed script: repo/name"], action: ["action", "the bus type, such as push"] };
export const WAITS_ON = { user: "you", plan: "the plan's approval", step: "another slot's task" };
// Each event a Runbook runs on, in words.
const WHEN = { start: "an issue starts", handed: "work is handed to a follower", taken: "an issue changes hands", agent: "an agent starts", replaced: "an agent is replaced" };

const overlay = (template) => ({ mod: "coordinator", kind: "dialog", width: 900, height: 0.85, props: { dialog: "runbooks", ...(template ? { template } : {}) } });
// The Runbooks popup, on the Runbook `name` when one is named (a Runbook's Edit in the Slot view).
export const openRunbook = (name = null) => openOverlay(overlay(name));

const templatesOf = (state) => state?.hubPlugins?.hub?.plugins?.templates ?? { shipped: {}, yours: {} };

// Each slot's resolved Runbook, [[slot, tree]], those that resolve.
function runbooks(state) {
  const lib = libraryOf(state);
  return Object.entries(state?.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!onRunbook(runbook)) return [];
    try {
      return [[slot, resolve(runbook, lib)]];
    } catch {
      return [];
    }
  });
}

// The tasks under a resolved tree's items, in order, a Lane handed to a slot one task.
export const stepsOf = (items) => items.flatMap((x) => (x.kind === "section" && !x.to ? stepsOf(x.items) : x.kind === "lanes" ? stepsOf(x.lanes) : [x]));
// Whether a resolved tree holds a Section made from `name`.
const uses = (tree, name) => tree.template === name || (tree.items ?? tree.lanes ?? []).some((x) => (x.kind === "section" || x.kind === "lanes") && uses(x, name));
// What a task's kind waits on, runs or does, in words.
export function detailOf(x) {
  if (x.kind === "wait") return `waits on ${WAITS_ON[x.with?.for] ?? x.with?.for ?? "nothing named"}`;
  if (x.kind === "script") return `script: ${x.with?.script ?? "none named"}`;
  if (x.kind === "action") return `action: ${x.with?.action ?? "none named"}`;
  return null;
}
// Where a slot's Runbook stands, in words: the task it's on, with how far it is.
function standing(tree) {
  const steps = stepsOf(tree.items);
  const done = steps.filter((x) => ["done", "skipped"].includes(x.state)).length;
  const { running, ready, done: over } = next(tree);
  if (over) return "done";
  const now = running[0] ?? ready[0];
  return `${tree.held ? "held, " : ""}on ${now?.text ?? "nothing"}, ${done} of ${steps.length}`;
}

class RunbooksDialog {
  constructor(_view, cx) {
    follow(cx);
    // The Runbook shown (null for the first listed).
    this.template = props().template ?? null;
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

  close() {
    closeOverlay(props().overlay);
  }

  // Every Runbook by name: { name, mine (the user's own or copy), copy (the user's copy of Coordinator's), on (the
  // events that run it) }, by name.
  entries(state) {
    const { shipped = {}, yours = {} } = templatesOf(state);
    return [...new Set([...Object.keys(yours), ...Object.keys(shipped)])].sort().map((name) => ({
      name,
      mine: Boolean(yours[name]),
      copy: Boolean(yours[name] && shipped[name]),
      on: EVENTS.filter((e) => bound(libraryOf(state), e).includes(name)),
    }));
  }

  // The left list: those an event runs, under it, then the rest.
  nav(t, all) {
    // A Runbook under several events is listed under each, its id its name the first time.
    const seen = new Set();
    const item = (e, ev = null) => {
      const id = seen.has(e.name) ? `runbooks-template-${e.name}-${ev}` : `runbooks-template-${e.name}`;
      seen.add(e.name);
      return navItem(t, id, KIND_ICON.section, e.name, e.name === this.template, (cx) => this.go(cx, { template: e.name }));
    };
    return [
      ...EVENTS.flatMap((ev) => {
        const on = all.filter((e) => e.on.includes(ev));
        return on.length ? [label(t, `Runs when ${WHEN[ev]}`, { first: true }), ...on.map((e) => item(e, ev))] : [];
      }),
      label(t, "Included or added by hand"),
      ...all.filter((e) => !e.on.length).map(item),
    ];
  }

  make(cx) {
    const name = this.newName.value().trim();
    if (!name) return;
    this.ask(cx, { save: name, template: { items: [] } });
    this.newName.set_value("");
    this.go(cx, { template: name });
  }

  // A fresh id for an item added to the Runbook, among its own.
  freshId(items) {
    const taken = new Set(items.flatMap((x) => [x.id, ...(x.lanes ?? []).map((l) => l.id)]));
    let id;
    do id = `s${(this.made += 1)}`;
    while (taken.has(id));
    return id;
  }

  // The task edited (or added, `id` null) saved: its text, kind, and what its kind needs.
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
      .child(words(t, `Name what the slot knows in braces, filled as the task is handed out: ${Object.keys(factsOf({}, "repo@group")).map((k) => `{${k}}`).join(", ")}; {original} is the text of the task it replaces.`, { size: "meta", tone: "dim" }))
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

  // A task dragged by its grip onto another takes its place: after it when it was above, before it when below.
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

  // An item of a Runbook as the popup lists it: a task by its kind, an Include naming what it includes (a click
  // opening it), Lanes naming theirs.
  itemRow(t, x, items, changed) {
    const id = `tpl-step-${x.id}`;
    const common = {
      dragged: this.dragging === x.id,
      onPress: (cx) => this.press(cx, x.id),
      onPointer: this.dragging ? (cx, e) => this.pointer(cx, x.id, e) : null,
      onRemove: (cx) => this.ask(cx, { apply: this.template, op: { remove: x.id } }),
    };
    if (x.include) return stepRow(t, id, { ...common, glyph: icon(t, KIND_ICON.section), text: x.include.join(", "), detail: x.to ? "run by a slot of its own" : "included: click to open it", onClick: (cx) => this.go(cx, { template: x.include[0] }) });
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

  // What adds to the end: a task, an Include of another Runbook, or Lanes; the latter two pick a Runbook first.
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
        .child(button(t, "tpl-add-step", "Add a task", (cx) => this.edit(cx, null), { kind: "quiet", icon: "mods/workspace-chrome/plus.svg" }))
        .child(button(t, "tpl-include", "Include a Runbook", (cx) => this.startAdding(cx, "include"), { kind: "quiet", selected: this.adding === "include" }))
        .child(button(t, "tpl-lanes", "Side by side", (cx) => this.startAdding(cx, "lanes"), { kind: "quiet", selected: this.adding === "lanes" })),
      ...(this.adding
        ? [h_flex().gap(6).pt(6).flex_wrap().children(others.map((name) => button(t, `tpl-include-${name}`, name, (cx) => picked(cx, name), { kind: "secondary" })))]
        : []),
    ];
  }

  // The Runbook picked: what it is, the events that run it, its tasks, what adds to them, the slots using it.
  pane(t, state, e) {
    const name = e.name;
    const { shipped = {}, yours = {} } = templatesOf(state);
    let items;
    try {
      items = templateOf(libraryOf(state), name).items;
    } catch (err) {
      return [failure(t, err.message)];
    }
    const mine = yours[name];
    const changed = new Set((mine?.from === name ? mine.overrides ?? [] : []).flatMap((o) => [o.edit, o.add?.id].filter(Boolean)));
    const used = runbooks(state).filter(([, tree]) => uses(tree, name));
    let count = 0;
    try {
      count = stepsOf(resolve({ sections: { "": [{ add: { id: name, include: [name] } }] } }, libraryOf(state)).items).length;
    } catch {}
    const rows = items.map((x) => this.itemRow(t, x, items, changed));
    const over = items.findIndex((x) => x.id === this.overId);
    const from = items.findIndex((x) => x.id === this.dragging);
    if (this.dragging && over >= 0 && over !== from) rows.splice(over > from ? over + 1 : over, 0, dropLine(t, "tpl-drop"));
    return [
      h_flex().items_center().gap(6)
        .child(words(t, name, { size: "title", weight: "bold", grow: true }))
        .child(button(t, "tpl-duplicate", "Duplicate", (cx) => this.ask(cx, { save: `${name}-copy`, template: mine ?? shipped[name] }), { kind: "quiet" }))
        .when(Boolean(mine) && !shipped[name], (el) => el.child(button(t, "tpl-delete", "Delete", (cx) => {
          this.ask(cx, { remove: name });
          this.go(cx, { template: null });
        }, { kind: "quiet" })))
        .when(Boolean(mine) && Boolean(shipped[name]), (el) => el.child(button(t, "tpl-reset", "Reset to Coordinator's", (cx) => this.ask(cx, { remove: name }), { kind: "quiet" }))),
      note(t, [`${count} task${count === 1 ? "" : "s"}.`, e.copy ? "Yours, from Coordinator's: what you haven't changed follows Coordinator's." : mine ? "Yours." : "Coordinator's: a change makes your copy of it.", `Changing it changes none of the ${used.length} slot${used.length === 1 ? "" : "s"} using it until you Re-apply it there.`].join(" ")),
      h_flex().gap(6).pt(4).items_center()
        .child(words(t, "Runs when", { size: "small", tone: "muted" }))
        .children(EVENTS.map((ev) => button(t, `tpl-on-${ev}`, WHEN[ev], (cx) => this.bind(cx, state, name, ev, !e.on.includes(ev)), { kind: "quiet", selected: e.on.includes(ev), tooltip: e.on.includes(ev) ? `Stop running it when ${WHEN[ev]}` : `Add it to a slot's Runbook whenever ${WHEN[ev]}` }))),
      label(t, "Tasks"),
      v_flex().id("tpl-steps").w_full().when(Boolean(this.dragging), (el) => el.on_window_mouse_up("left", (_e, cx) => this.drop(cx, items))).children(rows),
      ...this.adder(t, state, items),
      ...(used.length ? [label(t, "Used by"), ...used.map(([slot, tree]) => listRow(t, `tpl-used-${slot}`, { name: slot, detail: standing(tree), onClick: (cx) => this.openSlot(cx, slot) }))] : []),
    ];
  }

  // Runs `name` on the event `ev` too, or no longer; the others run on it stay.
  bind(cx, state, name, ev, on) {
    const was = this.entries(state).find((e) => e.name === name)?.on ?? [];
    this.ask(cx, { bind: name, on: on ? [...was, ev] : was.filter((x) => x !== ev) });
  }

  openSlot(cx, slot) {
    pick(slot);
    showSlot();
    this.close();
    cx.notify();
  }

  render(t) {
    const state = hubState();
    const all = state ? this.entries(state) : [];
    const shown = all.find((e) => e.name === this.template) ?? all.find((e) => e.on.length) ?? all[0] ?? null;
    if (shown) this.template = shown.name;
    const naming = this.naming
      ? [h_flex().gap(6).pt(8).items_center()
        .child(inputField(t, "runbooks-new-name", this.newName))
        .child(button(t, "runbooks-new-save", "Make it", (cx) => this.make(cx), { kind: "primary" }))]
      : [];
    const nav = surface(v_flex().id("runbooks-nav").flex_none().w(220).h_full().p(10).gap(2).overflow_y_scrollbar(), t, "divider").children(this.nav(t, all));
    const body = v_flex().id("runbooks-pane").flex_1().min_w(0).h_full().px(20).py(14).gap(4).overflow_y_scrollbar()
      .children(naming)
      .children(!state ? [note(t, "Waiting for the hub's State.")] : shown ? this.pane(t, state, shown) : [note(t, "No Runbooks yet.")])
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)));
    return dialogFrame(v_flex().id("runbooks").size_full().min_h(0).p(18).gap(10), t)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          cx.stop_propagation();
          this.close();
        }
      })
      .child(dialogHeader(t, "Runbooks", () => this.close(), button(t, "runbooks-new", "New Runbook", (cx) => {
        this.naming = true;
        this.newName.focus();
        cx.notify();
      }, { kind: "quiet", icon: "mods/workspace-chrome/plus.svg" })))
      .child(h_flex().flex_1().min_h(0).items_start().child(nav).child(body));
  }
}

// How many of the slots' Runbooks wait for the user now.
const waitingCount = (state) => runbooks(state).filter(([, tree]) => tree.held || next(tree).running.some((x) => x.kind === "wait" && x.with?.for === "user")).length;

export default {
  name: "templates",
  headerButtons: (t) => [countButton(t, "co-runbooks", KIND_ICON.section, "Runbooks", waitingCount(hubState()), () => openRunbook())],
  dialogs: { runbooks: RunbooksDialog },
};
