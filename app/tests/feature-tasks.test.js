// Tasks (shared/feature-tasks.js), no longer kept: a slot's task list, moved once into its Runbooks, so its Runbooks
// are the one place its work lives; kept only so the hub's log replays its Events.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { textOf, find } from "gpui-kit";
import { scratch, makeHub, node } from "./helpers.js";
import { slotView, SLOT } from "./feature-helpers.js";
import tasksFeature from "../mods/coordinator/shared/feature-tasks.js";

test("a hub whose log kept task lists has each slot's open tasks moved once into its Runbooks, in order, after what it holds, and the task list taken out; a task ticked done before was never moved; opened again, nothing moves twice", (t) => {
  const home = scratch(t);
  makeHub(home, { ship: false });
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
  assert.ok(!("tasks" in (first.record.plugins ?? {})) && !("tasks" in first.record), "no task list left");
  const adds = first.record.plugins.runbook.sections[""].map((o) => [o.add.id, o.add.kind, o.add.text, o.after]);
  assert.deepEqual(adds, [["task-3", "work", "Ship it", null], ["task-4", "work", "Tell them", "task-3"]], "its open tasks, in order, the one ticked done left out");
  assert.ok(first.imported.includes("feature:tasks") && first.imported.includes("tasks-retired"));
  const again = node(home, read);
  assert.deepEqual(again, first, "opened again: the same State, nothing appended");
  const events = readFileSync(join(dir, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(events.filter((e) => e.type === "plugin.moved" && e.feature === "tasks").length, 1, "moved under plugins once, by one Event");
  assert.deepEqual(events.filter((e) => e.type === "tasks.retired").length, 1, "into Runbooks once, by one Event");
});

test("a slot's Runbooks take its open tasks after the Runbooks it holds; the Tasks list has no bus type and no Slot view section", async (t) => {
  const { withTasks } = await import("../mods/coordinator/shared/feature-runbook.js");
  const state = { hubPlugins: { hub: { plugins: { templates: { shipped: { one: { items: [{ id: "go", kind: "work", text: "Go." }] } }, yours: {} } } } } };
  const holding = { template: null, held: false, next: 1, sections: { "": [{ add: { id: "one", include: ["one"] }, after: null }] }, states: {} };
  const r = withTasks(holding, [{ id: 1, text: "Ship it" }], state, "t");
  assert.deepEqual(r.sections[""].map((o) => [o.add.id, o.after]), [["one", null], ["task-1", "one"]]);
  assert.ok(!("bus" in tasksFeature), "no task type on the bus");
  const { view, theme } = await slotView({ tasks: { next: 2, items: [{ id: 1, text: "Old", at: "t" }] } });
  assert.ok(!textOf(view.render(theme)).includes("Work next"));
  assert.ok(!find(view.render(theme), "slot-tasks"), "no Tasks section");
});
