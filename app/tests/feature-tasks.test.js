// Tasks (shared/feature-tasks.js, feature-tasks.js): a slot's task list kept on the hub by its rules, changed by the
// user's mod and its slot's own agent, moved once from where the core kept it before, and its Slot view section.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { textOf, find } from "gpui-kit";
import { scratch, makeHub, node } from "./helpers.js";
import { hubCalls, slotView, SLOT } from "./feature-helpers.js";
import tasksFeature, { KEPT } from "../mods/coordinator/shared/feature-tasks.js";

const user = (change) => ["user", ["feature", "tasks", SLOT, "--change", JSON.stringify(change), "--json"]];
const tasksOf = (r) => JSON.parse(r.stdout);

test("a slot's tasks: ids start at 1 and only go up, never reused after a removal; text changes, trimmed; empty text, unknown ids and a slot the hub doesn't have are refused, writing nothing", (t) => {
  const r = hubCalls(t, [
    user({ text: "Write the test" }), user({ text: "  Build it  " }), user({ text: "Ship it" }),
    user({ id: 3, remove: true }), user({ text: "Ship it, again" }), user({ id: 1, text: "Write the tests" }),
    user({ text: "   " }), user({ text: "" }), user({ id: 1, text: "" }), user({ id: 3, remove: true }),
    ["user", ["feature", "tasks", "nope@t1", "--change", JSON.stringify({ text: "x" })]],
  ]);
  const [, , , , again, edited, ...refused] = r.results;
  assert.deepEqual(tasksOf(again).items.map((x) => x.id), [1, 2, 4], "T3 removed, and the next is T4, not T3 again");
  assert.deepEqual(tasksOf(edited).items.map((x) => [x.id, x.text]), [[1, "Write the tests"], [2, "Build it"], [4, "Ship it, again"]]);
  assert.ok(tasksOf(edited).items.every((x) => typeof x.at === "string" && !("done" in x)), "a task is never ticked: done, it's removed");
  for (const x of refused.slice(0, 3)) assert.deepEqual([x.code, x.stderr.trim()], [2, "A task needs its text."]);
  assert.deepEqual([refused[3].code, refused[3].stderr.trim()], [2, "demo@t1 has no task T3."], "a removed task is kept, but no longer on the list");
  assert.equal(refused[4].code, 2, "a slot State can't name is refused by the schema");
  assert.deepEqual(r.plugins.tasks, tasksOf(edited), "kept in the hub's State; nothing refused written");
});

test("a task moved onto another takes its place, down or up, and stays there; an unknown one is refused", (t) => {
  const r = hubCalls(t, [...["One", "Two", "Three", "Four"].map((text) => user({ text })), user({ id: 1, to: 3 }), user({ id: 4, to: 2 }), user({ id: 1, to: 9 })]);
  const ids = (x) => tasksOf(x).items.map((i) => i.id);
  assert.deepEqual(ids(r.results[4]), [2, 3, 1, 4], "dragged down onto T3: just after it, where T3 was");
  assert.deepEqual(ids(r.results[5]), [4, 2, 3, 1], "dragged up onto T2: where T2 was");
  assert.deepEqual([r.results[6].code, r.results[6].stderr.trim()], [2, "demo@t1 has no task T9."]);
  assert.deepEqual(r.plugins.tasks.items.map((i) => i.id), [4, 2, 3, 1], "a refused move changes nothing");
});

test("the user's mod keeps any slot's tasks and an agent its own slot's through its bus; a task the user adds is told to its agent with its text and who added it; another slot's agent is refused", (t) => {
  const r = hubCalls(t, [
    user({ text: "Write the test" }), user({ text: "Build it" }), user({ id: 1, remove: true }),
    ["bus", "task", { text: "Issue popup: issue-popup" }], ["bus", "task", { id: 3, to: 2 }], ["bus", "task", { id: 3, remove: true }],
    ["as", "web@t1", ["feature", "tasks", SLOT, "--change", JSON.stringify({ text: "Not mine" })]],
  ]);
  for (const x of r.results.slice(0, 6)) assert.equal(x.code, 0, x.stderr);
  assert.deepEqual(tasksOf(r.results[4]).items.map((x) => x.id), [3, 2], "its agent moves its own");
  assert.deepEqual(r.plugins.tasks.items.map((x) => [x.id, x.text]), [[2, "Build it"]], "its agent adds its own, and removes it once done");
  assert.deepEqual([r.results[6].code, r.results[6].stderr.trim()], [2, "An agent can change a slot's tasks only for its own slot."]);
  assert.deepEqual(r.sent, [[1, "Write the test"], [2, "Build it"]].map(([n, text]) => ({ from: { name: "coordinator" }, to: SLOT, message: `The user added T${n} to your task list: ${text}` })), "each task the user adds is told once, with its text and who added it; a change, a removal, a refusal and the agent's own tell nothing");
});

test("reading the task list, with no fields on the bus or from the user's mod, answers it as it is and writes nothing, telling no one; a change to the same text writes nothing either", (t) => {
  const adds = [user({ text: "Write the test" }), ["bus", "task", { text: "Build it" }]];
  const base = hubCalls(t, adds);
  const r = hubCalls(t, [...adds, ["bus", "task", {}], user({}), ["bus", "task", { id: 1, text: " Write the test " }]]);
  for (const x of r.results) assert.equal(x.code, 0, x.stderr);
  const [, , bus, mod, same] = r.results;
  assert.deepEqual(tasksOf(bus).items.map((x) => [x.id, x.text, x.by]), [[1, "Write the test", null], [2, "Build it", SLOT]], "the list, each task with who wrote it");
  assert.deepEqual(tasksOf(mod), tasksOf(bus));
  assert.deepEqual(tasksOf(same), tasksOf(bus), "the same text: nothing changed, no history");
  assert.equal(r.seq, base.seq, "no Event appended by a read");
  assert.equal(r.sent.length, 1, "only the user's add told");
});

test("a task's text changed by its agent keeps the user's text in its history, restorable; a removed task is kept with who removed it and brought back onto the list; the user bringing one back tells the agent with its text", (t) => {
  const r = hubCalls(t, [
    user({ text: "The user's own words" }),
    ["bus", "task", { id: 1, text: "Overwritten by the agent" }],
    ["bus", "task", { id: 1, restore: true, version: 1 }],
    ["bus", "task", { id: 1, restore: true, version: 9 }],
    ["bus", "task", { id: 1, remove: true }],
    ["bus", "task", { id: 1, text: "gone" }],
    user({ id: 1, restore: true }),
    ["bus", "task", { id: 7, restore: true }],
  ]);
  const [, changed, restored, noVersion, removed, onRemoved, back, unknown] = r.results;
  assert.deepEqual(tasksOf(changed).items[0].history.map((h) => [h.text, h.by]), [["The user's own words", null]], "the user's words kept, with who wrote them");
  assert.deepEqual([tasksOf(restored).items[0].text, tasksOf(restored).items[0].history.map((h) => h.text)], ["The user's own words", ["The user's own words", "Overwritten by the agent"]], "restored, and the agent's text kept in turn");
  assert.deepEqual([noVersion.code, noVersion.stderr.trim()], [2, "T1 has no version 9 of its text."]);
  assert.deepEqual(tasksOf(removed).items, []);
  assert.deepEqual(tasksOf(removed).removed.map((x) => [x.id, x.text, x.removedBy, x.history.length]), [[1, "The user's own words", SLOT, 2]], "kept with its history and who removed it");
  assert.deepEqual([onRemoved.code, onRemoved.stderr.trim()], [2, "demo@t1 has no task T1."]);
  assert.deepEqual(tasksOf(back).items.map((x) => [x.id, x.text, x.history.length]), [[1, "The user's own words", 2]], "back on the list, its history with it");
  assert.deepEqual(tasksOf(back).removed, []);
  assert.deepEqual([unknown.code, unknown.stderr.trim()], [2, "demo@t1 has no task T7."]);
  assert.deepEqual(r.sent.map((m) => m.message), ["The user added T1 to your task list: The user's own words", "The user brought back T1 onto your task list: The user's own words"]);
});

test("a list keeps its newest removed tasks, up to KEPT", () => {
  const ctx = { at: "t", slot: SLOT, by: null, refuse: (m) => { throw new Error(m); } };
  let tasks = tasksFeature.empty();
  for (let i = 0; i < KEPT + 5; i++) {
    tasks = tasksFeature.change(tasks, { text: `Task ${i + 1}` }, ctx);
    tasks = tasksFeature.change(tasks, { id: i + 1, remove: true }, ctx);
  }
  assert.equal(tasks.removed.length, KEPT);
  assert.equal(tasks.removed[0].id, 6, "the oldest let go first");
});

test("a hub whose log kept tasks where the core kept them before has them moved under plugins once as it opens, a task ticked done then left out; opened again, nothing moves twice", (t) => {
  const home = scratch(t);
  makeHub(home);
  const dir = join(home, ".local/state/coordinator/log");
  // A log as the hub wrote it before Tasks was a Feature: its slot.task Events, then State saved over them, then one more.
  node(home, `const log = (await import(mod + "/worker/log.js")).openLog(${JSON.stringify(dir)});
    const { IMPORTS } = await import(mod + "/worker/imports.js");
    for (const area of Object.keys(IMPORTS)) log.append({ type: "area.imported", area, data: {} });
    for (const type of ["groups.made", "groups.defaulted", "issues.split"]) log.append({ type });
    log.append({ type: "repos.set", repos: ["org/demo"] });
    log.append({ type: "group.saved", name: "t1", group: { repos: ["demo"], lead: null, created: "t", follower_requests: [] } });
    console.log("{}");`);
  const base = node(home, `console.log((await import(mod + "/worker/log.js")).openLog(${JSON.stringify(dir)}).state().seq);`);
  let seq = base;
  const old = (e) => appendFileSync(join(dir, "events.jsonl"), `${JSON.stringify({ type: "slot.task", slot: SLOT, ...e, seq: ++seq, at: `t${seq}`, schema: 3 })}\n`);
  for (const text of ["Write it", "Build it", "Ship it"]) old({ text });
  old({ id: 2, done: true });
  old({ id: 1, remove: true });
  node(home, `const log = (await import(mod + "/worker/log.js")).openLog(${JSON.stringify(dir)}); log.save(); console.log("{}");`);
  assert.equal(JSON.parse(readFileSync(join(dir, "state.json"), "utf8")).slots[SLOT].tasks.next, 4, "saved where the core kept them");
  old({ text: "Tell them" });
  const read = `const log = (await import(mod + "/worker/hub-log.js")).hubLog(); const s = log.state();
    console.log(JSON.stringify({ record: s.slots[${JSON.stringify(SLOT)}], imported: s.imported, seq: s.seq }));`;
  const first = node(home, read);
  assert.deepEqual(first.record.plugins.tasks, { next: 5, items: [{ id: 3, text: "Ship it", at: `t${base + 3}` }, { id: 4, text: "Tell them", at: `t${base + 6}` }] }, "ids and next kept, the one ticked done left out");
  assert.ok(!("tasks" in first.record), "nothing left where it was");
  assert.ok(first.imported.includes("feature:tasks"));
  const again = node(home, read);
  assert.deepEqual(again, first, "opened again: the same State, nothing appended");
  const moves = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "plugin.moved");
  assert.deepEqual(moves.filter((e) => e.feature === "tasks").length, 1, "moved once, by one Event");
});

test("the Slot view's Tasks: before its plans, each task's text edited in place, removed by its trash, and a new one added from the box, each through the hub", async () => {
  const tasks = { next: 4, items: [{ id: 1, text: "Write the test", at: "t" }, { id: 3, text: "Ship it", at: "t" }] };
  const { view, cx, calls, section, theme } = await slotView({ tasks }, {
    record: { issue: "demo#work" },
    state: { issues: { demo: { work: { title: "Work", state: "held", body: "", plans: [{ name: "Rebuild plan", target: "https://example.com/plan", doc: false, by: SLOT, approved: null }] } } } },
  });
  const s = section("tasks");
  const text = textOf(view.render(theme));
  for (const want of ["Tasks", "T1", "Write the test", "T3", "Ship it"]) assert.ok(text.includes(want), want);
  assert.ok(text.indexOf("Tasks") < text.indexOf("Plans"), "Tasks comes before Plans");
  assert.ok(!find(view.render(theme), "slot-task-1-done"), "no checkbox: a task done is removed");
  const changes = () => calls.filter((c) => c[0] === "feature").map((c) => JSON.parse(c[4]));
  // Its text clicked: edited in place; Enter keeps the new text.
  find(view.render(theme), "slot-task-1-text").handlers.on_click(null, cx);
  assert.ok(find(view.render(theme), "slot-task-1-edit") && !find(view.render(theme), "slot-task-1-text"), "a box in its text's place");
  assert.equal(s.editTask.value(), "Write the test");
  s.editTask.set_value("  Write the tests ");
  s.editTask._on.submit(null, cx);
  s.editTask._on.blur(null, cx);
  await cx.settle();
  assert.ok(!find(view.render(theme), "slot-task-1-edit"), "back to its text");
  assert.deepEqual(changes(), [{ id: 1, text: "Write the tests" }], "saved once, trimmed, the blur after Enter saving nothing more");
  // Escape cancels; leaving the box empty or unchanged keeps the old text.
  find(view.render(theme), "slot-task-3-text").handlers.on_click(null, cx);
  s.editTask.set_value("Something else");
  find(view.render(theme), "slot-task-3-editing").handlers.on_key_down({ key: "escape" }, cx);
  s.editTask._on.blur(null, cx);
  find(view.render(theme), "slot-task-3-text").handlers.on_click(null, cx);
  s.editTask.set_value("   ");
  s.editTask._on.blur(null, cx);
  find(view.render(theme), "slot-task-3-text").handlers.on_click(null, cx);
  s.editTask._on.submit(null, cx);
  await cx.settle();
  assert.equal(changes().length, 1, "nothing asked of the hub");
  // Its trash: removed.
  find(view.render(theme), "slot-task-3-remove").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(changes().at(-1), { id: 3, remove: true });
  // The box below: Enter adds one, then clears; empty adds nothing.
  s.newTask._on.submit(null, cx);
  s.newTask.set_value(" Review it ");
  s.newTask._on.submit(null, cx);
  await cx.settle();
  assert.deepEqual(changes().slice(2), [{ text: "Review it" }]);
  assert.deepEqual(calls.at(-1).slice(0, 3), ["feature", "tasks", SLOT]);
  assert.equal(s.newTask.value(), "");
  assert.equal(view.error, null);
});

test("the Slot view's Tasks has only its box while the slot has none, and no Work buttons", async () => {
  const { view, theme } = await slotView({});
  const tree = view.render(theme);
  assert.ok(textOf(tree).includes("Tasks") && find(tree, "slot-task-new") && !find(tree, "slot-task-1"));
  assert.ok(!find(tree, "slot-tasks-next") && !find(tree, "slot-tasks-all"));
});

test("the Slot view's Tasks shows History only while something was kept: each task's earlier texts and the removed tasks, newest first, each brought back by its Restore through the hub", async () => {
  const none = await slotView({ tasks: { next: 2, items: [{ id: 1, text: "Write it", at: "t", by: null }] } });
  assert.ok(!find(none.view.render(none.theme), "slot-tasks-history"), "nothing kept: no History");
  const tasks = {
    next: 4,
    items: [{ id: 1, text: "Agent's text", at: "t", by: SLOT, history: [{ text: "The user's words", at: "t", by: null }] }],
    removed: [2, 3].map((id) => ({ id, text: `Removed ${id}`, at: "t", by: null, removed: "t", removedBy: SLOT })),
  };
  const { view, cx, calls, theme } = await slotView({ tasks });
  const changes = () => calls.filter((c) => c[0] === "feature").map((c) => JSON.parse(c[4]));
  assert.ok(!find(view.render(theme), "slot-tasks-kept"), "folded until History is clicked");
  find(view.render(theme), "slot-tasks-history").handlers.on_click(null, cx);
  const kept = find(view.render(theme), "slot-tasks-kept");
  const text = textOf(kept);
  for (const want of ["Earlier texts", "The user's words", "T1, by the user", "Removed", "Removed 3", `T2, by the user, removed by ${SLOT}`]) assert.ok(text.includes(want), want);
  assert.ok(text.indexOf("Removed 3") < text.indexOf("Removed 2"), "newest removed first");
  find(view.render(theme), "slot-task-1-v1-restore").handlers.on_click(null, cx);
  find(view.render(theme), "slot-task-removed-2-restore").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(changes(), [{ id: 1, restore: true, version: 1 }, { id: 2, restore: true }]);
  find(view.render(theme), "slot-tasks-history").handlers.on_click(null, cx);
  assert.ok(!find(view.render(theme), "slot-tasks-kept"), "folded again");
  assert.equal(view.error, null);
});

test("the Slot view's tasks are reordered by dragging one by its grip onto another, followed with Herdr's window observers: the one it's over marked; pressed anywhere else, let go on itself, outside any task or outside the window, nothing", async () => {
  const tasks = { next: 4, items: [{ id: 1, text: "Write the test", at: "t" }, { id: 2, text: "Build it", at: "t" }, { id: 3, text: "Ship it", at: "t" }] };
  const { view, cx, calls, section, theme } = await slotView({ tasks });
  const s = section("tasks");
  const moved = () => calls.filter((c) => c[0] === "feature").map((c) => JSON.parse(c[4]));
  const tree = () => view.render(theme);
  const row = (id) => find(tree(), `slot-task-${id}`);
  const grip = (id) => find(tree(), `slot-task-${id}-grip`);
  // The rows stacked 28px apart, 300px wide, as Herdr lays them out; the pointer at window y, as Herdr reports it to
  // each row's observer: its position, and where that is in the row's own box.
  const ROW_H = 28;
  const pointer = (y, held = true) => {
    const r = tree();
    for (const id of [1, 2, 3]) {
      const top = 100 + (id - 1) * ROW_H;
      const e = { position: { x: 150, y }, local_position: { x: 150, y: y - top }, bounds: { x: 0, y: top, width: 300, height: ROW_H }, ...(held ? { pressed_button: "left" } : {}) };
      find(r, `slot-task-${id}`).handlers.on_window_mouse_move?.(e, cx);
    }
  };
  const release = () => find(tree(), "slot-tasks").handlers.on_window_mouse_up_left?.({}, cx);
  const middle = (id) => 100 + (id - 1) * ROW_H + ROW_H / 2;
  // Each row shows its grip first, Lucide's grip-vertical, the drag starting there alone; nothing listens to the
  // window until one is pressed.
  for (const id of [1, 2, 3]) {
    assert.equal(grip(id).kids[0].path, "mods/coordinator/grip-vertical.svg");
    assert.equal(grip(id).tooltip, "Drag to reorder");
    assert.equal(row(id).kids[0]._id, `slot-task-${id}-grip`, "the grip comes first in its row");
    assert.ok(!row(id).handlers.on_mouse_down_left, "a press on the row itself starts nothing");
    assert.ok(!row(id).handlers.on_window_mouse_move, "no window observer while nothing is dragged");
  }
  assert.ok(!find(tree(), "slot-tasks").handlers.on_window_mouse_up_left);
  let stopped = 0;
  grip(3).handlers.on_mouse_down_left(null, { ...cx, stop_propagation: () => stopped++ });
  assert.equal(stopped, 1, "the grip keeps its press from what's under it");
  assert.equal(s.dragging, 3);
  // Dragged up over T1: T1 marked, and only it.
  pointer(middle(3));
  pointer(middle(2));
  pointer(middle(1));
  assert.equal(s.overId, 1);
  release();
  await cx.settle();
  assert.deepEqual(moved(), [{ id: 3, to: 1 }], "released over T1: T3 takes its place");
  assert.equal(s.dragging, null, "let go");
  assert.ok(!row(1).handlers.on_window_mouse_move, "the observers gone once let go");
  // Let go on itself: nothing moves.
  grip(2).handlers.on_mouse_down_left(null, cx);
  pointer(middle(2));
  release();
  // Let go below every task: nothing.
  grip(2).handlers.on_mouse_down_left(null, cx);
  pointer(middle(1));
  pointer(100 + 3 * ROW_H + 40);
  assert.equal(s.overId, null, "out of T1's box: no longer marked");
  release();
  // Let go outside the window: the next move has no button held, and the drag ends there.
  grip(2).handlers.on_mouse_down_left(null, cx);
  pointer(middle(1));
  pointer(middle(1), false);
  assert.equal(s.dragging, null);
  release();
  await cx.settle();
  assert.equal(moved().length, 1);
});

test("while a task is dragged its row is faded and one line shows exactly where it will land, moving as the pointer crosses rows; dropped, it lands there", async () => {
  const tasks = { next: 5, items: [1, 2, 3, 4].map((id) => ({ id, text: `Task ${id}`, at: "t" })) };
  const { view, cx, calls, theme } = await slotView({ tasks });
  const moved = () => calls.filter((c) => c[0] === "feature").map((c) => JSON.parse(c[4]));
  const tree = () => view.render(theme);
  const ROW_H = 28;
  const over = (id) => {
    const r = tree();
    const y = 100 + (id - 1) * ROW_H + ROW_H / 2;
    for (const n of [1, 2, 3, 4]) {
      const top = 100 + (n - 1) * ROW_H;
      find(r, `slot-task-${n}`).handlers.on_window_mouse_move({ position: { x: 150, y }, local_position: { x: 150, y: y - top }, bounds: { x: 0, y: top, width: 300, height: ROW_H }, pressed_button: "left" }, cx);
    }
  };
  // The list as drawn: each task by its number, the line as |, the dragged one in brackets.
  const drawn = () => find(tree(), "slot-tasks").kids.map((k) => (k._id === "slot-tasks-drop" ? "|" : k.opacity < 1 ? `[${k._id.slice(10)}]` : k._id.slice(10))).join(" ");
  assert.equal(drawn(), "1 2 3 4", "nothing marked while nothing is dragged");
  find(tree(), "slot-task-1-grip").handlers.on_mouse_down_left(null, cx);
  assert.equal(drawn(), "[1] 2 3 4", "pressed: faded, no line while over nothing");
  over(1);
  assert.equal(drawn(), "[1] 2 3 4", "over itself: no line");
  over(2);
  assert.equal(drawn(), "[1] 2 | 3 4", "dragged down onto T2: just after it");
  over(3);
  assert.equal(drawn(), "[1] 2 3 | 4", "the line follows the pointer down");
  find(tree(), "slot-tasks").handlers.on_window_mouse_up_left({}, cx);
  await cx.settle();
  assert.deepEqual(moved(), [{ id: 1, to: 3 }]);
  assert.equal(drawn(), "1 2 3 4", "let go: neither mark remains");
  // Where the line stood is where the reducer puts it: after T3.
  const after = tasksFeature.change(tasks, { id: 1, to: 3 }, { at: "t", slot: SLOT, refuse: (m) => { throw new Error(m); } });
  assert.deepEqual(after.items.map((x) => x.id), [2, 3, 1, 4]);
  // Dragged up: the line goes just before the task it's over, where the reducer puts it.
  find(tree(), "slot-task-4-grip").handlers.on_mouse_down_left(null, cx);
  over(3);
  assert.equal(drawn(), "1 2 | 3 [4]");
  over(2);
  assert.equal(drawn(), "1 | 2 3 [4]");
  find(tree(), "slot-tasks").handlers.on_window_mouse_up_left({}, cx);
  await cx.settle();
  assert.deepEqual(moved().at(-1), { id: 4, to: 2 });
  const up = tasksFeature.change(tasks, { id: 4, to: 2 }, { at: "t", slot: SLOT, refuse: (m) => { throw new Error(m); } });
  assert.deepEqual(up.items.map((x) => x.id), [1, 4, 2, 3]);
});

// Work all only tells the agent; which tasks are safe to run together is its own judgment (Tenet 5), so the message is tested.
test("the Tasks header tells the slot's agent, as the user, to work its top task, or every task by priority, in parallel where safe", async () => {
  const tasks = { next: 4, items: [{ id: 3, text: "Ship it", at: "t" }, { id: 1, text: "Write the test", at: "t" }] };
  const { view, cx, calls, theme } = await slotView({ tasks }, { answer: (args) => (args[0] === "send" ? { state: "delivered", at: "t" } : {}) });
  const sent = () => calls.filter((c) => c[0] === "send" && c[1] === SLOT).map((c) => c[2]);
  find(view.render(theme), "slot-tasks-next").handlers.on_click(null, cx);
  await cx.settle();
  assert.match(sent().at(-1), /T3: Ship it\. Remove it/);
  assert.ok(!sent().at(-1).includes("Write the test"), "the top task alone");
  find(view.render(theme), "slot-tasks-all").handlers.on_click(null, cx);
  await cx.settle();
  const all = sent().at(-1);
  assert.match(all, /Their order is their priority: T3: Ship it; T1: Write the test\./);
  assert.match(all, /safe to run alongside the others at the same time/);
  assert.match(all, /as a lead, each in a follower's slot with start; otherwise each in a subagent/);
  assert.match(all, /holding back only a task that conflicts with or depends on another/);
  assert.match(all, /Remove each task once it's done, and carry on until the list is empty\./);
  assert.equal(sent().length, 2);
});
