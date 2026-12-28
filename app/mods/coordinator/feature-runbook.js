// Runbook, its UI side: the Slot view's Runbooks section (its data side is shared/feature-runbook.js). A slot's own
// tasks as one tree: its Goals (the Runbooks added to it), in order, each named for what it works toward, with how far
// it is, folded by a click, its Edit opening its Runbook in the Runbooks popup, its Re-apply copying the Runbook again as
// it is now and its × removing it, nested as they include each other, and
// tasks added by hand. Each unfinished task has Done (Approve while it waits for the user, which is posted as a
// notice), each unstarted one Skip and Remove; a click edits it in place for this slot alone, and its grip drags it
// into place within its Runbook. Add puts a Runbook or a task after the rest; the header's Approve while it's held,
// Hold otherwise, and what a Runbook's edits set aside. Finished tasks, and Runbooks whose tasks are all finished, are
// hidden until the header's eye shows them.

import { h_flex, v_flex, TextareaState } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { fieldState } from "./drafts.js";
import { hubState } from "./hub-state.js";
import { changeFeature, featureAction } from "./hub-features.js";
import { button, icon, dropLine, textArea, words } from "./ui-controls.js";
import { panelSection, panelRow, label, stepRow, runbookRow, note, decision, dialogFrame, dialogHeader, formRow, actionRow, docChip } from "./ui.js";
import { openRunbook, KIND_ICON, detailOf, kindTip, stepsOf, tokenized, refLabel, knownTypes, typesKnown, tipOf } from "./feature-templates.js";
import { openDoc } from "./hub-issues.js";
import { finished, next, onRunbook, resolve } from "./shared/runbook.js";
import { treeOf, issueFor, puts } from "./shared/feature-runbook.js";
import { libraryOf } from "./shared/feature-templates.js";
import { askOf, asksUser, waitOf } from "./shared/waits.js";
import { docButtons, waitUi } from "./features.js";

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

// A Runbook in the tree by its place there: its Runbook's name, numbered when the slot has more than one (land-2 is
// land 2), or the name it was included under.
const placeName = (x) => (x.id.startsWith(`${x.template}-`) && /^\d+$/.test(x.id.slice(x.template.length + 1)) ? `${x.template} ${x.id.slice(x.template.length + 1)}` : x.id);
// What the user knows a Runbook in the tree by: what it's for, else its place's name.
const nameOf = (x) => x.goal ?? placeName(x);

const anyFinished = (items) => items.some((x) => finished(x) || (x.kind === "section" && !x.to && anyFinished(x.items)) || (x.kind === "lanes" && anyFinished(x.lanes)));

// The buttons of a Feature's own kind of Wait on a Step that waits, drawn by `host` (a view keeping `asking`, the one
// whose work is on, as its id): each says its busy word while its `run` is on, and what refuses it goes to `fail`. `popup`,
// in the task's popup alone, what they're given of it (features.js `wait`).
function waitButtons(t, host, slot, x, id, fail, popup = null) {
  if (!asksUser(hubState(), slot, x)) return [];
  return (waitUi(x)?.buttons(t, { slot, step: x, popup }) ?? []).map((b) => {
    const at = `${id}-${b.id}`;
    const busy = host.asking === at;
    return button(t, at, busy ? b.busy ?? b.label : b.label, (cx) => {
      if (host.asking) return;
      const work = b.run(cx);
      if (typeof work?.then !== "function") return;
      host.asking = at;
      cx.notify();
      cx.spawn(async (cx) => {
        try {
          await work;
        } catch (e) {
          fail(e);
        }
        host.asking = null;
        cx.notify();
      });
    }, { kind: b.primary ? "primary" : "quiet", disabled: Boolean(host.asking), tooltip: b.tooltip ?? null, stop: true });
  });
}

// Whether finished tasks are shown: this computer's, the same for every slot, kept in the module as long as the mod runs.
let showDone = false;

class RunbookSection {
  constructor(host) {
    this.host = host;
    // The Runbooks folded, by address; Add's menu open; a task being written.
    this.folded = new Set();
    this.adding = false;
    // A task dragged by its grip: its address, and the one it's over.
    this.dragging = null;
    this.overAt = null;
    // What waits for the user's word before it's done (adding a Runbook, removing or re-applying): { slot, title,
    // lines, about, label, change }.
    this.confirming = null;
    this.asking = null;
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
    if (!this.adding) return [];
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
    const pick = (fn) => (cx) => {
      this.adding = false;
      fn(cx);
      cx.notify();
    };
    return [v_flex().id("slot-runbook-menu").w_full().gap(2).py(4)
      .child(panelRow(t, "slot-runbook-add-task", { glyph: icon(t, KIND_ICON.work), name: "A task", detail: "one of this slot's own", onClick: pick(() => openTask(slot, null, after)) }))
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
        name: nameOf(x),
        detail: [x.issue, x.goal ? placeName(x) : null, placeName(x).split(" ")[0] === x.template ? null : x.template, done === steps.length ? "done" : `${done} of ${steps.length}`].filter(Boolean).join(" · "),
        done: steps.length ? done / steps.length : 1,
        folded,
        depth,
        onClick: (cx) => {
          if (folded) this.folded.delete(x.address);
          else this.folded.add(x.address);
          cx.notify();
        },
        right: [
          button(t, `${id}-edit`, "Edit", () => openRunbook(x.template), { kind: "quiet", stop: true, tooltip: `Change ${x.template} itself; no slot changes by itself: each one using it has its agent told, which may Re-apply it` }),
          button(t, `${id}-reapply`, "Re-apply", (cx) => this.confirm(cx, slot, { title: `Re-apply ${nameOf(x)}?`, about: `Its tasks not started go back to ${x.template} as it is now, and this slot's changes to them are dropped. Finished tasks stay.`, label: "Re-apply", danger: true, change: { reapply: x.address } }), { kind: "quiet", stop: true, tooltip: `Replace its unstarted tasks with ${x.template} as it is now` }),
          ...(depth ? [] : [button(t, `${id}-remove`, "", (cx) => this.confirm(cx, slot, { title: `Remove ${nameOf(x)}?`, about: `All ${steps.length} of its tasks go from this slot, ${done} finished among them, with their progress. Its Runbook itself stays.`, label: "Remove", danger: true, change: { remove: x.address } }), { size: "icon", kind: "quiet", stop: true, icon: "mods/workspace-chrome/close.svg", tooltip: "Remove this Goal and its tasks from the slot" })]),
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
    // A Wait for the user's word names what they read before deciding.
    const reads = x.kind === "wait" && ((x.with?.for ?? "user") === "user" || waitOf(x)) && open && x.with?.document;
    // A finished Wait still names the document it was about, opened from its row.
    const named = x.kind === "wait" && !review && !reads && x.with?.document;
    const issue = issueFor(hubState(), slot, this.tree, x);
    return stepRow(t, id, {
      glyph: icon(t, KIND_ICON[x.kind] ?? KIND_ICON.work, { tone: x.state === "running" ? "accent" : "dim" }),
      tip: kindTip(x.kind),
      text: x.text,
      detail: [STATE[x.state], detailOf(x), addedOf(x), line(x.note), x.result != null ? `result: ${line(x.result) ?? "nothing"}` : null].filter(Boolean).join(" · ") || null,
      done: !open,
      depth,
      dragged: this.dragging === x.address,
      onPress: unstarted ? (cx) => this.press(cx, x.address) : null,
      onPointer: this.dragging ? (cx, e) => this.pointer(cx, x.address, e) : null,
      onClick: () => openTask(slot, x.address),
      onRemove: unstarted ? (cx) => this.confirm(cx, slot, { title: "Remove this task?", lines: [x.text], about: "It goes from this slot's Runbooks; its Runbook itself stays.", label: "Remove", danger: true, change: { remove: x.address } }) : null,
      right: [
        ...(issue ? docsOf(x, review, reads, named).map(([key, name, tooltip, on]) => docChip(t, `${id}-${key}`, name, () => openDoc(issue, name).catch((e) => this.host.fail(e)), { on, tooltip })) : []),
        ...reviewButtons(t, id, slot, issue, putBefore(x)),
        ...waitButtons(t, this, slot, x, id, (e) => this.host.fail(e)),
        open && !review && !askOf(x) ? button(t, `${id}-done`, yours ? approval(x) : "Done", (cx) => this.ask(cx, slot, { close: x.address }), { kind: yours && x.state === "running" ? "primary" : "quiet", tooltip: yours ? `${approval(x)}, so the Runbook goes on` : "Mark this task done", stop: true }) : null,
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
      cx.notify();
    }, { kind: "quiet", icon: "mods/workspace-chrome/plus.svg", tooltip: "Add a Runbook or a task after the rest" });
    const library = button(t, "slot-runbook-library", "", () => openRunbook(), { size: "icon", kind: "quiet", icon: KIND_ICON.section, tooltip: "Runbooks" });
    if (!onRunbook(data)) return [panelSection(t, "Runbooks", h_flex().gap(2).child(library).child(add)), note(t, "No tasks yet: add a Runbook or a task."), ...this.confirmation(t, name), ...this.addMenu(t, name, null)];
    let tree;
    try {
      tree = treeOf(data, hubState(), name);
      this.tree = tree;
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

// How a task came to the slot: added here by hand, or moved here from another slot.
const addedOf = (x) => (x.moved ? `moved from ${x.moved.from}` : x.added ? "added here" : null);

// A task of a slot's Runbooks in a popup of its own (`slot-task`): all of it to read (what it is, its state, its note
// and result whole) and, while it isn't finished, its text to edit, each {reference} and skill a pill as the Runbooks
// popup draws them; while it hasn't started, Move to lists the other slots, one click moving it to that slot's
// Runbooks. With no address it writes a new task, after `after` when given. Esc closes it.
const taskOverlay = (slot, address, after) => ({ mod: "coordinator", kind: "dialog", width: 720, height: 0.7, props: { dialog: "slot-task", slot, address, after } });

// The documents a task names, each [key, name, tooltip, on] for its chip: the one its Wait puts before the user for
// review (in the accent), the one saying what the user decides, the one a Wait named, and those its agent published
// while it ran.
const docsOf = (x, review, reads, named) => [
  ...(review ? [["open", review, `Read ${review}, and approve it on its page`, true]] : []),
  ...(reads ? [["read", reads, `What you decide: ${reads}`, true]] : []),
  ...(named ? [["named", named, `Read ${named}`, false]] : []),
  ...(x.docs ?? []).map((name, n) => [`doc-${n}`, name, `Read ${name}, published as this task ran`, false]),
];

// The document a running Wait puts before the user: for its approval, or beside their word on the Wait.
const putBefore = (x) => (x.state === "running" && puts(x, x.with?.document) ? x.with.document : null);

// What the Features add beside a document a Wait puts before the user for review (features.js docButtons), about its
// newest version.
function reviewButtons(t, id, slot, issue, document) {
  const [repo, slug] = (issue ?? "").split("#");
  const version = document ? hubState()?.docs?.[repo]?.[slug]?.[document]?.versions?.at(-1)?.n : null;
  return version ? docButtons(t, { id, slot, issue, document, version }) : [];
}

export const openTask = (slot, address, after = null) => openOverlay(taskOverlay(slot, address, after));

// The items before the one at `address`, in the list holding it.
const before = (items, address) => {
  for (const [n, x] of (items ?? []).entries()) {
    if (x.address === address) return items.slice(0, n);
    const inner = before(x.items, address);
    if (inner) return inner;
  }
  return null;
};

// An item of a resolved tree by its address.
const itemAt = (items, address) => {
  for (const x of items ?? []) {
    if (x.address === address) return x;
    const inner = itemAt(x.items, address);
    if (inner) return inner;
  }
  return null;
};

class TaskDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    const p = props();
    this.slot = p.slot;
    this.address = p.address ?? null;
    this.after = p.after ?? null;
    this.error = null;
    this.asking = null;
    // Move to's list of the other slots, open.
    this.moving = false;
    const x = this.item();
    this.text = fieldState(`runbook.task:${this.slot}:${this.address ?? "new"}`, TextareaState, { rows: 8 });
    const text = x?.item?.text ?? "";
    this.text.set_value(tokenized(text, refLabel, typesKnown().map((k) => k.type)));
    // What a Feature's own kind of Wait has the user fill in, made once for this popup, though the task may begin later.
    const Fields = x && !FINISHED.includes(x.state) ? waitUi(x)?.fields : null;
    this.fields = Fields ? new Fields({ slot: this.slot, step: x }) : null;
    const asks = Boolean(x) && asksUser(hubState(), this.slot, x);
    if (!this.fields || !asks) this.text.focus();
    // Bus types named in text it edits become code once they're known, unless it's been typed in since.
    const edits = !asks && !FINISHED.includes(x?.state);
    if (edits && !typesKnown().length) cx.spawn(async (cx) => {
      const names = (await knownTypes()).map((k) => k.type);
      if (names.length && this.text.value() === text) this.text.set_value(tokenized(text, refLabel, names));
      cx.notify();
    });
    cx.notify();
  }

  item() {
    if (!this.address) return null;
    const state = hubState();
    const runbook = state?.slots?.[this.slot]?.plugins?.runbook;
    try {
      if (!onRunbook(runbook)) return null;
      this.tree = treeOf(runbook, state, this.slot);
      return itemAt(this.tree.items, this.address);
    } catch {
      return null;
    }
  }

  close() {
    closeOverlay(this.overlay);
  }

  // The documents of the task: the one its Wait waits for the user to approve (on its page), and those its agent
  // published as it ran, each opened in the browser.
  documents(t, x) {
    const issue = x && this.tree ? issueFor(hubState(), this.slot, this.tree, x) : null;
    if (!x || !issue) return [];
    const review = x.kind === "wait" && x.with?.for === "document" && x.state === "running" && x.with.document;
    const reads = x.kind === "wait" && ((x.with?.for ?? "user") === "user" || waitOf(x)) && x.state === "running" && x.with?.document;
    const named = x.kind === "wait" && !review && !reads && x.with?.document;
    const fail = (e) => {
      this.error = e.message;
    };
    return [...docsOf(x, review, reads, named).map(([key, name, tooltip, on]) => docChip(t, `slot-task-${key}`, name, () => openDoc(issue, name).catch(fail), { on, tooltip })), ...reviewButtons(t, "slot-task", this.slot, issue, putBefore(x))];
  }

  save(cx, x) {
    const text = this.text.value().trim();
    if (!text) return this.close();
    const change = x ? (text === x.item.text ? null : { edit: x.address, step: { text } }) : { add: { kind: "work", text }, ...(this.after ? { after: this.after } : {}) };
    if (!change) return this.close();
    cx.spawn(async (cx) => {
      try {
        await changeFeature("runbook", this.slot, change);
        this.close();
      } catch (e) {
        this.error = e.message;
        cx.notify();
      }
    });
  }

  // The task moved to the slot `to`'s Runbooks, as the user adds one there; closed once it's moved.
  move(cx, x, to) {
    cx.spawn(async (cx) => {
      try {
        await featureAction("runbook", this.slot, "move", { address: x.address, to });
        this.close();
      } catch (e) {
        this.error = e.message;
        cx.notify();
      }
    });
  }

  // Move to's list: every other slot the hub has, by its address.
  targets(t, x) {
    if (!this.moving) return [];
    const slots = Object.keys(hubState()?.slots ?? {}).filter((s) => s !== this.slot).sort();
    if (!slots.length) return [note(t, "There's no other slot to move it to.")];
    return [v_flex().id("slot-task-targets").w_full().gap(2)
      .child(words(t, "Move it to", { size: "meta", tone: "dim", weight: "medium" }))
      .children(slots.map((s) => panelRow(t, `slot-task-to-${s}`, { glyph: icon(t, KIND_ICON.work), name: s, detail: hubState().slots[s].issue ?? null, onClick: (cx) => this.move(cx, x, s) })))];
  }

  render(t) {
    const x = this.item();
    // One waiting on a Feature's own kind is read and decided here, never edited.
    const asks = Boolean(x) && asksUser(hubState(), this.slot, x);
    const own = asks ? waitButtons(t, this, this.slot, x, "slot-task", (e) => {
      this.error = e.message;
    }, { fields: this.fields, close: () => this.close() }) : [];
    const open = !x || !FINISHED.includes(x.state);
    const edits = open && !asks;
    const movable = edits && Boolean(x) && !x.state && x.kind !== "section" && x.kind !== "lanes";
    const facts = x ? [kindTip(x.kind), [STATE[x.state], detailOf(x), addedOf(x)].filter(Boolean).join(" · ")].filter(Boolean) : ["A task of this slot's own, handed to its agent in turn."];
    return dialogFrame(v_flex().id("slot-task").size_full().min_h(0).p(18).gap(12), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, x ? `${this.slot}: ${x.address}` : `New task for ${this.slot}`, () => this.close()))
      // What there is to read and fill in scrolls, so however long it is the buttons under it stay in sight.
      .child(v_flex().id("slot-task-body").flex_1().min_h(0).overflow_y_scrollbar().gap(12)
        .children(facts.map((f) => words(t, f, { size: "small", tone: "dim" })))
        .child(edits
          ? formRow(t, "What it says", textArea(t, this.text, false, "slot-task-text", { pills: (tok) => tipOf(tok, { types: typesKnown(), earlier: (x ? before(this.tree?.items, x.address) : null) ?? [] }) }), "Type { for a reference; it's filled in as the task is handed to the agent.")
          : formRow(t, asks ? "What it asks" : "What it said", words(t, x.text)))
        .when(asks && Boolean(this.fields), (el) => el.child(this.fields.render(t, { slot: this.slot, step: x })))
        .when(Boolean(x?.note), (el) => el.child(formRow(t, "Note", words(t, x.note))))
        .when(x?.result != null, (el) => el.child(formRow(t, "Result", words(t, String(x.result || "nothing")))))
        .children(this.targets(t, x)))
      .when(Boolean(this.error), (el) => el.child(words(t, this.error, { size: "small", tone: "blocked" })))
      .child(actionRow().pt(4).flex_wrap()
        .children(this.documents(t, x))
        .children(own)
        .when(movable, (el) => el.child(button(t, "slot-task-move", this.moving ? "Don't move" : "Move to…", (cx) => {
          this.moving = !this.moving;
          cx.notify();
        }, { kind: "quiet", tooltip: "Move this task to another slot's Runbooks" })))
        .when(edits, (el) => el.child(button(t, "slot-task-save", x ? "Save" : "Add", (cx) => this.save(cx, x), { kind: this.documents(t, x).length ? "secondary" : "primary" })))
        .child(button(t, "slot-task-cancel", open ? "Cancel" : "Close", () => this.close(), { kind: "quiet" })));
  }
}

// What opens a Feature's own kind of Wait: the overlay its Feature names, else its task's popup.
const askOverlay = (slot, x) => waitUi(x)?.overlay?.(slot, x) ?? taskOverlay(slot, x.address, null);

// A notice for each Step that waits for the user, once per time it began.
function notices(state) {
  return Object.entries(state?.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!onRunbook(runbook)) return [];
    try {
      const { running } = next(treeOf(runbook, state, slot));
      const waits = running.filter((x) => x.kind === "wait");
      return [
        ...waits.filter((x) => x.with?.for === "user" || !x.with?.for)
          .map((x) => ({ key: `runbook-wait:${slot}:${x.address}:${x.at}`, title: `${slot} waits for you`, body: `${x.text} ${approval(x)} it in its Slot view's Runbooks.` })),
        // A document to review: its task's popup, which opens it, where the user approves it.
        ...waits.filter((x) => x.with?.for === "document" && x.with.document)
          .map((x) => ({ key: `runbook-doc:${slot}:${x.address}:${x.at}`, title: `${slot}: ${x.with.document} waits for your review`, body: `${x.text}. Open it to read it, and approve it on its page.`, action: { overlay: taskOverlay(slot, x.address, null) } })),
        ...running.filter((x) => asksUser(state, slot, x))
          .map((x) => ({ key: `runbook-ask:${slot}:${x.address}:${x.at}`, title: `${slot} asks you to ${askOf(x).says(x)}`, body: x.text, action: { overlay: askOverlay(slot, x) } })),
      ];
    } catch {
      return [];
    }
  });
}

// What each slot's Runbooks wait for the user on: held for approval, a Wait for the user, or a document to approve, or
// what a Feature's own kind of Wait asks.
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
      ...next(tree).running.flatMap((x) => {
        if (asksUser(state, slot, x)) return [{ what: askOf(x).says(x), overlay: askOverlay(slot, x) }];
        if (x.kind !== "wait") return [];
        return x.with?.for === "user" || !x.with?.for ? [`${x.text}: ${approval(x)}`] : x.with.for === "document" ? [`approve the document ${x.with.document}`] : [];
      }),
    ];
    if (what.length) out[slot] = what;
  }
  return out;
}

export default { name: "runbook", slotSection: RunbookSection, dialogs: { "slot-task": TaskDialog }, notices, waiting };
