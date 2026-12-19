// Tasks, its UI side: the Slot view's Tasks section, the slot's task list (its data side is shared/feature-tasks.js):
// each task with its grip, its number, its text edited in place, and its trash (a task done is removed); History shows
// each task's earlier texts and the tasks removed, each brought back by its Restore; a task dragged
// by its grip onto another takes its place, faded while it's dragged, a line showing where it will land; a box adds one; and the header's Work next and Work all tell the slot's agent, as the user, to
// work its top task, or every task by priority, in parallel where safe.

import { v_flex, h_flex, InputState } from "gpui-base";
import { fieldState } from "./drafts.js";
import { button, inputField, dropLine } from "./ui-controls.js";
import { panelSection, taskRow, panelRow, label } from "./ui.js";

// Work all's message: the list's order is priority, and every task safe to run alongside the others starts at once.
// How is the agent's judgment; nothing enforces it.
const workAll = (items) => `Work all your tasks, as fast as you can. Their order is their priority: ${items.map((x) => `T${x.id}: ${x.text}`).join("; ")}. `
  + "Start every task that's safe to run alongside the others at the same time (as a lead, each in a follower's slot with start; otherwise each in a subagent of its own), "
  + "holding back only a task that conflicts with or depends on another until what it waits on is done, and taking them up in priority order. "
  + "Remove each task once it's done, and carry on until the list is empty.";
import { changeFeature } from "./hub-features.js";

class TasksSection {
  constructor(host, _cx) {
    this.host = host;
    // The slot drawn last, which the box adds to.
    this.slot = null;
    this.newTask = fieldState("tasks.new", InputState, { placeholder: "Add a task" });
    this.newTask.on("submit", (_e, cx) => this.add(cx));
    this.newTask.on("change", (_e, cx) => cx.notify());
    this.newTask.on("focus", (_e, cx) => { this.focusedNew = true; cx.notify(); });
    this.newTask.on("blur", (_e, cx) => { this.focusedNew = false; cx.notify(); });
    // The one box editing a task in place (`editing`: its slot and id).
    this.editing = null;
    this.editTask = fieldState("tasks.edit", InputState);
    this.editTask.on("submit", (_e, cx) => this.save(cx));
    this.editTask.on("focus", (_e, cx) => { this.focusedEdit = true; cx.notify(); });
    this.editTask.on("blur", (_e, cx) => { this.focusedEdit = false; this.save(cx); });
  }

  // A change to the task list asked of the hub; what it did comes back as State's Events.
  ask(cx, slot, change) {
    cx.spawn(async (cx) => {
      await changeFeature("tasks", slot, change).catch((e) => this.host.fail(e));
      cx.notify();
    });
  }

  add(cx) {
    const text = this.newTask.value().trim();
    if (!this.slot || !text) return;
    this.newTask.set_value("");
    cx.notify();
    this.ask(cx, this.slot, { text });
  }

  // A task's text edited in place: its box holding its text, with the keyboard.
  edit(cx, slot, task) {
    this.editing = { slot, id: task.id, text: task.text };
    this.editTask.set_value(task.text);
    this.editTask.focus();
    cx.notify();
  }

  // The edit kept (Enter, or leaving the box): empty or unchanged text keeps what it had.
  save(cx) {
    const e = this.editing;
    if (!e) return;
    this.editing = null;
    const text = this.editTask.value().trim();
    cx.notify();
    if (text && text !== e.text) this.ask(cx, e.slot, { id: e.id, text });
  }

  // A task dragged by its grip onto another: released over it, it takes that one's place; anywhere else, nothing. The
  // drag follows the pointer with Herdr's window observers, as its own drags do (AGENTS.md), heard only while one is
  // dragged: each row says whether the pointer is in its box, and the list hears the release wherever it happens.
  press(cx, id) {
    this.dragging = id;
    this.overId = null;
    cx.notify();
  }

  pointer(cx, id, e) {
    if (!this.dragging) return;
    // Let go where no element heard it (outside the window): the next move has no button held.
    if (!e.pressed_button) return this.release(cx);
    const { x, y } = e.local_position;
    const inside = x >= 0 && y >= 0 && x < e.bounds.width && y < e.bounds.height;
    if (inside === (this.overId === id)) return;
    if (inside) this.overId = id;
    else this.overId = null;
    cx.notify();
  }

  drop(cx, slot) {
    const from = this.dragging;
    const to = this.overId;
    this.release(cx);
    if (from && to && from !== to) this.ask(cx, slot, { id: from, to });
  }

  release(cx) {
    if (!this.dragging) return;
    this.dragging = null;
    this.overId = null;
    cx.notify();
  }

  // Where the dragged task would land, as the place among the rows its line goes: dropped on a task, it takes that one's
  // place (shared/feature-tasks.js `to`), so just after it when it's below the dragged one and just before it when
  // above; over itself or no task, nowhere.
  landing(items) {
    const from = items.findIndex((x) => x.id === this.dragging);
    const to = items.findIndex((x) => x.id === this.overId);
    if (from < 0 || to < 0 || from === to) return null;
    return to > from ? to + 1 : to;
  }

  // The header's buttons: History, while anything was kept (shared/feature-tasks.js), and the agent told to work its
  // top task, or all of them by priority, in parallel where safe.
  buttons(t, slot, items, kept) {
    if (!items.length && !kept) return null;
    const top = items[0];
    const sending = this.host.sending();
    return h_flex().gap(6).items_center()
      .when(kept, (el) => el.child(button(t, "slot-tasks-history", "History", (cx) => { this.history = !this.history; cx.notify(); }, { kind: "quiet", selected: this.history, tooltip: "Earlier texts and removed tasks, to bring back" })))
      .when(Boolean(top), (el) => el
        .child(button(t, "slot-tasks-next", "Work next", (cx) => this.host.tell(cx, slot, `Work on your next task, T${top.id}: ${top.text}. Remove it from your task list once it's done.`), { kind: "quiet", disabled: sending, tooltip: `Tell its agent to work T${top.id}` }))
        .child(button(t, "slot-tasks-all", "Work all", (cx) => this.host.tell(cx, slot, workAll(items)), { kind: "quiet", disabled: sending, tooltip: "Tell its agent to work every task, in parallel where safe" })));
  }

  // What was kept, shown under History: each task's earlier texts, then the tasks removed, newest first, each brought
  // back by its Restore.
  kept(t, slot, items, removed) {
    const by = (x) => (x.by ? x.by : "the user");
    const restore = (id, change) => button(t, id, "Restore", (cx) => this.ask(cx, slot, change), { kind: "quiet" });
    const earlier = items.flatMap((x) => (x.history ?? []).map((h, i) => panelRow(t, `slot-task-${x.id}-v${i + 1}`, {
      name: h.text, detail: `T${x.id}, by ${by(h)}`, right: restore(`slot-task-${x.id}-v${i + 1}-restore`, { id: x.id, restore: true, version: i + 1 }),
    })));
    const gone = [...removed].reverse().map((x) => panelRow(t, `slot-task-removed-${x.id}`, {
      name: x.text, detail: `T${x.id}, by ${by(x)}, removed by ${x.removedBy ?? "the user"}`, right: restore(`slot-task-removed-${x.id}-restore`, { id: x.id, restore: true }),
    }));
    return v_flex().id("slot-tasks-kept").w_full()
      .when(earlier.length > 0, (el) => el.child(label(t, "Earlier texts")).children(earlier))
      .when(gone.length > 0, (el) => el.child(label(t, "Removed")).children(gone));
  }

  render(t, { name, data }) {
    this.slot = name;
    const items = data?.items ?? [];
    const removed = data?.removed ?? [];
    const kept = removed.length > 0 || items.some((x) => x.history?.length);
    const rows = items.map((x) => {
      const editing = this.editing?.slot === name && this.editing.id === x.id;
      return taskRow(t, `slot-task-${x.id}`, {
        number: `T${x.id}`,
        text: x.text,
        editing: editing ? this.editTask : null,
        focused: this.focusedEdit,
        onEdit: (cx) => this.edit(cx, name, x),
        onCancel: (cx) => { this.editing = null; cx.notify(); },
        onRemove: (cx) => this.ask(cx, name, { id: x.id, remove: true }),
        dragged: this.dragging === x.id,
        onPress: (cx) => this.press(cx, x.id),
        onPointer: this.dragging ? (cx, e) => this.pointer(cx, x.id, e) : null,
      });
    });
    const line = this.landing(items);
    if (line !== null) rows.splice(line, 0, dropLine(t, "slot-tasks-drop"));
    return [
      panelSection(t, "Tasks", this.buttons(t, name, items, kept)),
      v_flex().id("slot-tasks").w_full().when(Boolean(this.dragging), (el) => el.on_window_mouse_up("left", (_e, cx) => this.drop(cx, name))).children(rows),
      h_flex().pt(4).child(inputField(t, "slot-task-new", this.newTask, { focused: this.focusedNew })),
      kept && this.history ? this.kept(t, name, items, removed) : null,
    ].filter(Boolean);
  }
}

export default { name: "tasks", slotSection: TasksSection };
