// Tasks, its UI side: the Slot view's Tasks section, the slot's task list (its data side is shared/feature-tasks.js):
// each task with its number, its text edited in place, and its trash (a task done is removed); a task dragged onto
// another takes its place; a box adds one; and the header's Work next and Work all tell the slot's agent, as the user, to
// work its top task or every task in order.

import { v_flex, h_flex, InputState } from "gpui-base";
import { button, inputField } from "./ui-controls.js";
import { panelSection, taskRow } from "./ui.js";
import { changeFeature } from "./hub-features.js";

class TasksSection {
  constructor(host, _cx) {
    this.host = host;
    // The slot drawn last, which the box adds to.
    this.slot = null;
    this.newTask = InputState.new({ placeholder: "Add a task" });
    this.newTask.on("submit", (_e, cx) => this.add(cx));
    this.newTask.on("change", (_e, cx) => cx.notify());
    this.newTask.on("focus", (_e, cx) => { this.focusedNew = true; cx.notify(); });
    this.newTask.on("blur", (_e, cx) => { this.focusedNew = false; cx.notify(); });
    // The one box editing a task in place (`editing`: its slot and id).
    this.editing = null;
    this.editTask = InputState.new({});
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

  // A task dragged onto another, as a group's heading is in the panel: pressed, the one it's over marked, and released
  // there, it takes that one's place; released anywhere else, nothing.
  over(cx, id) {
    if (!this.dragging || this.overId === id) return;
    this.overId = id;
    cx.notify();
  }

  drop(cx, slot, id) {
    const from = this.dragging;
    this.release(cx);
    if (from && from !== id) this.ask(cx, slot, { id: from, to: id });
  }

  release(cx) {
    if (!this.dragging) return;
    this.dragging = null;
    this.overId = null;
    cx.notify();
  }

  // The header's buttons: the agent told to work its top task, or all of them in order.
  buttons(t, slot, items) {
    if (!items.length) return null;
    const top = items[0];
    const sending = this.host.sending();
    return h_flex().gap(6).items_center()
      .child(button(t, "slot-tasks-next", "Work next", (cx) => this.host.tell(cx, slot, `Work on your next task, T${top.id}: ${top.text}. Remove it from your task list once it's done.`), { kind: "quiet", disabled: sending, tooltip: `Tell its agent to work T${top.id}` }))
      .child(button(t, "slot-tasks-all", "Work all", (cx) => this.host.tell(cx, slot, `Work through every task in your task list, top to bottom, starting with T${top.id}: ${top.text}. Remove each once it's done, and carry on until the list is empty.`), { kind: "quiet", disabled: sending, tooltip: "Tell its agent to work through every task" }));
  }

  render(t, { name, data }) {
    this.slot = name;
    const items = data?.items ?? [];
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
        dropping: Boolean(this.dragging) && this.dragging !== x.id && this.overId === x.id,
        onPress: () => { this.dragging = x.id; this.overId = null; },
        onOver: (cx) => this.over(cx, x.id),
        onDrop: (cx) => this.drop(cx, name, x.id),
      });
    });
    return [
      panelSection(t, "Tasks", this.buttons(t, name, items)),
      v_flex().id("slot-tasks").w_full().on_mouse_up("left", (_e, cx) => this.release(cx)).children(rows),
      h_flex().pt(4).child(inputField(t, "slot-task-new", this.newTask, { focused: this.focusedNew })),
    ];
  }
}

export default { name: "tasks", slotSection: TasksSection };
