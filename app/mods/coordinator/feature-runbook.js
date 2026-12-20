// Runbook, its UI side: the Slot view's Runbooks section (its data side is shared/feature-runbook.js). A slot's own
// tasks as one tree: its Goals (the Runbooks added to it), in order, each named for what it works toward, with how far
// it is, folded by a click, its Edit opening its Runbook in the Runbooks popup, its Re-apply copying the Runbook again as
// it is now and its × removing it, nested as they include each other, and
// tasks added by hand. Each unfinished task has Done (Approve while it waits for the user, which is posted as a
// notice), each unstarted one Skip and Remove; a click edits it in place for this slot alone, and its grip drags it
// into place within its Runbook. Add puts a Runbook or a task after the rest; the header's Approve while it's held,
// Hold otherwise, and what a Runbook's edits set aside. Finished tasks, and Runbooks whose tasks are all finished, are
// hidden until the header's eye shows them.

import { h_flex, v_flex, InputState } from "gpui-base";
import { fieldState } from "./drafts.js";
import { hubState } from "./hub-state.js";
import { changeFeature } from "./hub-features.js";
import { button, inputField, icon, dropLine } from "./ui-controls.js";
import { panelSection, panelRow, label, stepRow, runbookRow, note, decision } from "./ui.js";
import { openRunbook, KIND_ICON, detailOf, kindTip, stepsOf } from "./feature-templates.js";
import { openDoc } from "./hub-issues.js";
import { next, onRunbook, resolve } from "./shared/runbook.js";
import { treeOf } from "./shared/feature-runbook.js";
import { libraryOf } from "./shared/feature-templates.js";

const STATE = { running: "now", done: "done", skipped: "skipped" };
const FINISHED = ["done", "skipped"];
// The first line of a step's note or result, cut short.
const line = (text) => {
  const first = String(text ?? "").trim().split("\n")[0];
  return first ? (first.length > 100 ? `${first.slice(0, 99)}…` : first) : null;
};
// The word on the user's button for a Wait for them: its Runbook's label, else Approve.
const approval = (x) => (typeof x.with?.label === "string" && x.with.label.trim()) || "Approve";
const idOf = (address) => `slot-step-${address.split("/").join("-")}`;
const rbIdOf = (address) => `slot-rb-${address.split("/").join("-")}`;

// A task, Runbook or Lanes in the tree with nothing left to do.
const finished = (x) => (x.kind === "section" ? (x.to ? x.state === "done" : x.items.every(finished)) : x.kind === "lanes" ? x.lanes.every(finished) : FINISHED.includes(x.state));
const anyFinished = (items) => items.some((x) => finished(x) || (x.kind === "section" && !x.to && anyFinished(x.items)) || (x.kind === "lanes" && anyFinished(x.lanes)));

// Whether finished tasks are shown: this computer's, the same for every slot, kept in the module as long as the mod runs.
let showDone = false;

class RunbookSection {
  constructor(host) {
    this.host = host;
    // The one task being edited in place: its slot and address and its text as it was.
    this.editing = null;
    // The Runbooks folded, by address; Add's menu open; a task being written.
    this.folded = new Set();
    this.adding = false;
    this.writing = false;
    // A task dragged by its grip: its address, and the one it's over.
    this.dragging = null;
    this.overAt = null;
    // What waits for the user's word before it's done (adding a Runbook, removing or re-applying): { slot, title,
    // lines, about, label, change }.
    this.confirming = null;
    this.editStep = fieldState("runbook.edit", InputState);
    this.newTask = fieldState("runbook.new", InputState);
  }

  // Asks the user first: `change` is made only once they say so.
  confirm(cx, slot, what) {
    this.confirming = { slot, ...what };
    this.adding = false;
    cx.notify();
  }

  confirmation(t, slot) {
    const c = this.confirming;
    if (!c || c.slot !== slot) return [];
    const cancel = (cx) => {
      this.confirming = null;
      cx.notify();
    };
    return [decision(t, "slot-runbook-confirm", {
      title: c.title,
      lines: c.lines ?? [],
      about: c.about,
      buttons: [
        button(t, "slot-runbook-confirm-yes", c.label, (cx) => {
          this.confirming = null;
          this.ask(cx, slot, c.change);
          cx.notify();
        }, { kind: c.danger ? "secondary" : "primary" }),
        button(t, "slot-runbook-confirm-no", "Cancel", cancel, { kind: "quiet" }),
      ],
    })];
  }

  ask(cx, slot, change) {
    cx.spawn(async (cx) => {
      await changeFeature("runbook", slot, change).catch((e) => this.host.fail(e));
      cx.notify();
    });
  }

  edit(cx, slot, x) {
    this.editing = { slot, address: x.address, text: x.text };
    this.editStep.set_value(x.item.text);
    this.editStep.focus();
    cx.notify();
  }

  save(cx) {
    const e = this.editing;
    this.editing = null;
    const text = this.editStep.value().trim();
    cx.notify();
    if (e && text && text !== e.text) this.ask(cx, e.slot, { edit: e.address, step: { text } });
  }

  editor(t, id, onSave, onCancel, field) {
    return h_flex().id(`${id}-editor`).flex_1().min_w(0).gap(6).items_center()
      .child(inputField(t, `${id}-edit`, field))
      .child(button(t, `${id}-save`, "Save", onSave, { kind: "primary" }))
      .child(button(t, `${id}-cancel`, "Cancel", onCancel, { kind: "quiet" }));
  }

  // A task dragged onto another of the same Runbook takes its place: after it when it was above, before it when below.
  press(cx, address) {
    this.dragging = address;
    this.overAt = null;
    cx.notify();
  }

  pointer(cx, address, e) {
    if (!this.dragging) return;
    if (!e.pressed_button) return this.release(cx);
    const { x, y } = e.local_position;
    const inside = x >= 0 && y >= 0 && x < e.bounds.width && y < e.bounds.height;
    if (inside === (this.overAt === address)) return;
    this.overAt = inside ? address : null;
    cx.notify();
  }

  release(cx) {
    this.dragging = null;
    this.overAt = null;
    cx.notify();
  }

  drop(cx, slot, tree) {
    const all = stepsOf(tree.items);
    const dragged = all.find((x) => x.address === this.dragging);
    const onto = all.find((x) => x.address === this.overAt);
    this.release(cx);
    if (!dragged || !onto || dragged === onto || dragged.section !== onto.section) return;
    const siblings = all.filter((x) => x.section === dragged.section);
    const from = siblings.indexOf(dragged);
    const to = siblings.indexOf(onto);
    const after = to > from ? onto : siblings[to - 1];
    this.ask(cx, slot, { move: dragged.address, after: after?.address ?? null });
  }

  // Add's menu: a task, or any Runbook, after the rest.
  addMenu(t, slot, after) {
    const state = hubState();
    const lib = libraryOf(state, slot);
    const names = [...new Set(lib.scopes.flatMap((scope) => Object.keys(scope ?? {})))].sort();
    const tasks = (name) => {
      try {
        return stepsOf(resolve({ sections: { "": [{ add: { id: name, include: [name] } }] } }, lib).items).length;
      } catch {
        return 0;
      }
    };
    if (this.writing) return [stepRow(t, "slot-runbook-new", { glyph: icon(t, KIND_ICON.work), text: "", editor: this.editor(t, "slot-runbook-new", (cx) => {
      const text = this.newTask.value().trim();
      this.writing = false;
      this.newTask.set_value("");
      cx.notify();
      if (text) this.ask(cx, slot, { add: { kind: "work", text }, ...(after ? { after } : {}) });
    }, (cx) => {
      this.writing = false;
      cx.notify();
    }, this.newTask) })];
    if (!this.adding) return [];
    const pick = (fn) => (cx) => {
      this.adding = false;
      fn(cx);
      cx.notify();
    };
    return [v_flex().id("slot-runbook-menu").w_full().gap(2).py(4)
      .child(panelRow(t, "slot-runbook-add-task", { glyph: icon(t, KIND_ICON.work), name: "A task", detail: "one of this slot's own", onClick: pick(() => {
        this.writing = true;
        this.newTask.focus();
      }) }))
      .children(names.map((name) => panelRow(t, `slot-runbook-add-${name}`, { glyph: icon(t, KIND_ICON.section), name, detail: `a Runbook of ${tasks(name)} tasks, after the rest`, onClick: (cx) => this.confirm(cx, slot, { title: `Add ${name} to this slot?`, about: `Its ${tasks(name)} tasks go after the rest, handed to the agent in turn. Its × removes it again.`, label: "Add", change: { use: name } }) })))
      .child(panelRow(t, "slot-runbook-add-cancel", { glyph: icon(t, "mods/workspace-chrome/close.svg"), name: "Cancel", onClick: pick(() => {}) }))];
  }

  // A Runbook in the tree: its row, then what it holds unless folded.
  runbook(t, slot, x, depth) {
    const steps = stepsOf(x.items);
    const done = steps.filter((s) => FINISHED.includes(s.state)).length;
    const folded = this.folded.has(x.address);
    const id = rbIdOf(x.address);
    return [
      runbookRow(t, id, {
        name: x.goal ?? x.template,
        detail: [x.issue, x.goal ? x.template : null, done === steps.length ? "done" : `${done} of ${steps.length}`].filter(Boolean).join(" · "),
        done: steps.length ? done / steps.length : 1,
        folded,
        depth,
        onClick: (cx) => {
          if (folded) this.folded.delete(x.address);
          else this.folded.add(x.address);
          cx.notify();
        },
        right: [
          button(t, `${id}-edit`, "Edit", () => openRunbook(x.template), { kind: "quiet", stop: true, tooltip: `Change ${x.template} itself; no slot changes until you Re-apply it there` }),
          button(t, `${id}-reapply`, "Re-apply", (cx) => this.confirm(cx, slot, { title: `Re-apply ${x.template}?`, about: `Its tasks not started go back to ${x.template} as it is now, and this slot's changes to them are dropped. Finished tasks stay.`, label: "Re-apply", danger: true, change: { reapply: x.address } }), { kind: "quiet", stop: true, tooltip: `Replace its unstarted tasks with ${x.template} as it is now` }),
          ...(depth ? [] : [button(t, `${id}-remove`, "", (cx) => this.confirm(cx, slot, { title: `Remove ${x.goal ?? x.template}?`, about: `All ${steps.length} of its tasks go from this slot, ${done} finished among them, with their progress. Its Runbook itself stays.`, label: "Remove", danger: true, change: { remove: x.address } }), { size: "icon", kind: "quiet", stop: true, icon: "mods/workspace-chrome/close.svg", tooltip: "Remove this Goal and its tasks from the slot" })]),
        ],
      }),
      ...(folded ? [] : this.rows(t, slot, x.items, depth + 1)),
    ];
  }

  task(t, slot, x, depth) {
    const id = idOf(x.address);
    const open = !FINISHED.includes(x.state);
    const unstarted = open && x.state !== "running";
    const yours = x.kind === "wait" && x.with?.for === "user";
    // A Wait on a document is approved on the document's own page, opened from here.
    const review = x.kind === "wait" && x.with?.for === "document" && x.state === "running" && x.with.document;
    const issue = hubState()?.slots?.[slot]?.issue;
    const editing = this.editing?.slot === slot && this.editing.address === x.address;
    return stepRow(t, id, {
      glyph: icon(t, KIND_ICON[x.kind] ?? KIND_ICON.work, { tone: x.state === "running" ? "accent" : "dim" }),
      tip: kindTip(x.kind),
      text: x.text,
      detail: [STATE[x.state], detailOf(x), x.added ? "added here" : null, line(x.note), x.result != null ? `result: ${line(x.result) ?? "nothing"}` : null].filter(Boolean).join(" · ") || null,
      done: !open,
      depth,
      dragged: this.dragging === x.address,
      editor: editing ? this.editor(t, id, (cx) => this.save(cx), (cx) => {
        this.editing = null;
        cx.notify();
      }, this.editStep) : null,
      onPress: unstarted ? (cx) => this.press(cx, x.address) : null,
      onPointer: this.dragging ? (cx, e) => this.pointer(cx, x.address, e) : null,
      onClick: open ? (cx) => this.edit(cx, slot, x) : null,
      onRemove: unstarted ? (cx) => this.confirm(cx, slot, { title: "Remove this task?", lines: [x.text], about: "It goes from this slot's Runbooks; its Runbook itself stays.", label: "Remove", danger: true, change: { remove: x.address } }) : null,
      right: [
        review && issue ? button(t, `${id}-open`, "Open", (cx) => openDoc(issue, x.with.document).catch((e) => this.host.fail(e)), { kind: "primary", tooltip: `Read ${x.with.document}, and approve it there`, stop: true }) : null,
        // The documents its agent published while it ran.
        ...(issue ? (x.docs ?? []).map((name, n) => button(t, `${id}-doc-${n}`, `Open ${name}`, () => openDoc(issue, name).catch((e) => this.host.fail(e)), { kind: "quiet", tooltip: `Read ${name}, published as this task ran`, stop: true })) : []),
        open && !review ? button(t, `${id}-done`, yours ? approval(x) : "Done", (cx) => this.ask(cx, slot, { close: x.address }), { kind: yours && x.state === "running" ? "primary" : "quiet", tooltip: yours ? `${approval(x)}, so the Runbook goes on` : "Mark this task done", stop: true }) : null,
        unstarted ? button(t, `${id}-skip`, "Skip", (cx) => this.ask(cx, slot, { skip: x.address }), { kind: "quiet", tooltip: "Skip this task", stop: true }) : null,
      ],
    });
  }

  // A resolved tree's items in order, each Runbook nested, Lanes labelled before theirs, a drop line where a dragged
  // task would land.
  rows(t, slot, items, depth) {
    return items.flatMap((x) => {
      if (!showDone && finished(x)) return [];
      const at = depth ? { depth } : {};
      if (x.kind === "section" && x.to) return [stepRow(t, rbIdOf(x.address), { ...at, glyph: icon(t, KIND_ICON.section), text: `${x.template}, ${x.state === "done" ? "done" : x.waiting?.slot ? `handed to ${x.waiting.slot}` : "for a slot of its own"}` })];
      if (x.kind === "section") return this.runbook(t, slot, x, depth);
      if (x.kind === "lanes") return [stepRow(t, rbIdOf(x.address), { ...at, glyph: icon(t, KIND_ICON.lanes), text: "side by side" }), ...this.rows(t, slot, x.lanes, depth + 1)];
      const row = this.task(t, slot, x, depth);
      return this.dragging && this.overAt === x.address && this.dragging !== x.address ? [dropLine(t, `${idOf(x.address)}-drop`), row] : [row];
    });
  }

  render(t, { name, data }) {
    const add = button(t, "slot-runbook-add", "Add", (cx) => {
      this.adding = !this.adding;
      this.writing = false;
      cx.notify();
    }, { kind: "quiet", icon: "mods/workspace-chrome/plus.svg", tooltip: "Add a Runbook or a task after the rest" });
    const library = button(t, "slot-runbook-library", "", () => openRunbook(), { size: "icon", kind: "quiet", icon: KIND_ICON.section, tooltip: "Runbooks" });
    if (!onRunbook(data)) return [panelSection(t, "Runbooks", h_flex().gap(2).child(library).child(add)), note(t, "No tasks yet: add a Runbook or a task."), ...this.confirmation(t, name), ...this.addMenu(t, name, null)];
    let tree;
    try {
      tree = treeOf(data, hubState(), name);
    } catch (e) {
      return [panelSection(t, "Runbooks", add), panelRow(t, "slot-runbook-failed", { name: "Can't be read", detail: e.message }), ...this.addMenu(t, name, null)];
    }
    const steps = stepsOf(tree.items);
    const done = next(tree).done;
    const hold = done ? null
      : data.held ? button(t, "slot-runbook-release", "Approve", (cx) => this.ask(cx, name, { release: true }), { kind: "primary", tooltip: "Approve these tasks, so they start" })
      : button(t, "slot-runbook-hold", "Hold", (cx) => this.ask(cx, name, { hold: true }), { kind: "quiet", tooltip: "Hold: nothing more starts until you approve" });
    const count = `${steps.filter((x) => FINISHED.includes(x.state)).length} of ${steps.length}`;
    const eye = anyFinished(tree.items) ? button(t, "slot-runbook-show-done", "", (cx) => {
      showDone = !showDone;
      cx.notify();
    }, { size: "icon", kind: "quiet", icon: showDone ? "mods/coordinator/eye-off.svg" : "mods/coordinator/eye.svg", tooltip: showDone ? "Hide done tasks" : "Show done tasks" }) : null;
    return [
      panelSection(t, `Runbooks · ${data.held ? "waiting for your approval" : done ? "done" : count}`, h_flex().gap(2).children([hold, eye, library, add].filter(Boolean))),
      ...this.confirmation(t, name),
      ...this.addMenu(t, name, tree.items.at(-1)?.address ?? null),
      v_flex().id("slot-runbook-tree").w_full()
        .when(Boolean(this.dragging), (el) => el.on_window_mouse_up("left", (_e, cx) => this.drop(cx, name, tree)))
        .children(this.rows(t, name, tree.items, 0)),
      done && !showDone ? note(t, "All done.") : null,
      ...(tree.orphans.length ? [label(t, "Set aside: their task or place is gone"), ...tree.orphans.map((o, i) => panelRow(t, `slot-runbook-orphan-${i}`, { name: o.section || o.template || "top", detail: JSON.stringify(o.op) }))] : []),
    ].filter(Boolean);
  }
}

// A notice for each Step that waits for the user, once per time it began.
function notices(state) {
  return Object.entries(state?.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!onRunbook(runbook)) return [];
    try {
      return next(treeOf(runbook, state, slot)).running
        .filter((x) => x.kind === "wait" && x.with?.for === "user")
        .map((x) => ({ key: `runbook-wait:${slot}:${x.address}:${x.at}`, title: `${slot} waits for you`, body: `${x.text} ${approval(x)} it in its Slot view's Runbooks.` }));
    } catch {
      return [];
    }
  });
}

// What each slot's Runbooks wait for the user on: held for approval, a Wait for the user, or a document to approve.
function waiting(state) {
  const out = {};
  for (const [slot, r] of Object.entries(state?.slots ?? {})) {
    const runbook = r.plugins?.runbook;
    if (!onRunbook(runbook)) continue;
    let tree;
    try {
      tree = treeOf(runbook, state, slot);
    } catch {
      continue;
    }
    const what = [
      ...(runbook.held ? ["its Runbooks wait for your approval"] : []),
      ...next(tree).running.filter((x) => x.kind === "wait").flatMap((x) => x.with?.for === "user" || !x.with?.for ? [`${x.text}: ${approval(x)}`] : x.with.for === "document" ? [`approve the document ${x.with.document}`] : []),
    ];
    if (what.length) out[slot] = what;
  }
  return out;
}

export default { name: "runbook", slotSection: RunbookSection, notices, waiting };
