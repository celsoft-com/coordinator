// The Templates Feature's UI side (feature-templates.js): the Runbooks panel in the side panel, opened from its icon
// in the panel's header. Its Templates tab lists every Template (the one every issue starts with, then the user's,
// then Coordinator's) and opens one in its editor, which changes it whole through the Templates Feature; its Running
// tab lists every slot's Runbook, those waiting for the user first.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { slotView, SLOT } from "./feature-helpers.js";

const CHANGE = { items: [
  { id: "read", kind: "work", text: "Read your issue." },
  { id: "approve", kind: "wait", text: "Wait for the plan's approval.", with: { for: "plan" } },
  { id: "build", kind: "work", text: "Build it." },
  { id: "land", kind: "work", text: "Land it." },
] };
const QUICK = { items: [{ id: "fix", kind: "work", text: "Fix it." }] };
const templates = (yours = {}) => ({ hubPlugins: { hub: { plugins: { templates: { shipped: { change: CHANGE, quick: QUICK }, yours } } } } });
const MINE = { change: { from: "change", on: ["start"], overrides: [{ edit: "build", step: { id: "build", kind: "work", text: "Build it small." } }] }, release: { items: [{ id: "tag", kind: "action", text: "Tag it.", with: { action: "push" } }, { id: "all", include: ["change"] }] } };
const runbook = (template, states = {}) => ({ runbook: { template, held: false, next: 1, sections: {}, states } });

// The Runbooks panel as Herdr draws it from its block's props, and the changes it sent.
async function panel(state = templates(MINE), record = {}) {
  const v = await slotView(record.plugins ?? {}, { state });
  const p = v.popup({ view: "runbooks" });
  const tree = () => p.render(v.cx);
  const click = async (id) => {
    find(tree(), id).handlers.on_click(null, v.cx);
    await v.cx.settle();
  };
  const sent = () => v.calls.filter((c) => c[0] === "feature").map((c) => [c[1], JSON.parse(c[4])]);
  return { ...v, tree, click, sent, shown: () => p.shown };
}

test("the panel's header opens the Runbooks panel, which lists the Template every issue starts with first, then the user's, then Coordinator's, each with its Steps and who uses it", async () => {
  const v = await panel(templates(MINE), { plugins: runbook("release", { tag: { state: "done" } }) });
  const header = v.popup({}).render(v.cx);
  const icon = find(header, "co-runbooks");
  assert.equal(icon.tooltip, "Runbooks");
  icon.handlers.on_click(null, v.cx);
  assert.ok(v.fake.runs.some((r) => r[0] === "layout.select" && r[1].child === "runbooks"), "shown in the side panel");
  const text = textOf(v.tree());
  const at = (s) => text.indexOf(s);
  assert.ok(at("Every issue starts with") < at("change") && at("change") < at("Your Templates") && at("Your Templates") < at("release") && at("release") < text.lastIndexOf("Coordinator's") && text.lastIndexOf("Coordinator's") < at("quick"), "the heading Coordinator's last");
  assert.ok(textOf(find(v.tree(), "runbooks-template-change")).includes("yours, from Coordinator's"));
  assert.ok(textOf(find(v.tree(), "runbooks-template-change")).includes("4 Steps"));
  assert.ok(textOf(find(v.tree(), "runbooks-template-release")).includes("1 slot"), "release is used by demo@t1");
  assert.ok(textOf(find(v.tree(), "runbooks-template-change")).includes("1 slot"), "and change through release's Include");
  assert.ok(!find(v.tree(), "runbooks-template-quick-mine"), "Coordinator's own, not yours");
});

test("a Template's editor shows its Steps by kind and changes it whole: a Step edited, added, removed, dragged into place, an Include, Lanes; every issue, Duplicate, Delete and Reset", async () => {
  const v = await panel();
  await v.click("runbooks-template-change");
  const text = textOf(v.tree());
  assert.ok(["Read your issue.", "Wait for the plan's approval.", "Build it small.", "Land it."].every((s) => text.includes(s)), "inheriting Coordinator's, with the user's edit");
  assert.ok(textOf(find(v.tree(), "tpl-step-build")).includes("changed from Coordinator's"));
  assert.ok(text.includes("demo@t1") === false, "no slot uses it");
  assert.equal(find(v.tree(), "tpl-step-approve-kind").kids[0].path, "mods/coordinator/hourglass.svg", "a wait's icon");

  await v.click("tpl-step-read");
  assert.ok(find(v.tree(), "tpl-step-text"), "edited in place");
  const s = v.shown();
  assert.equal(s.stepText.value(), "Read your issue.");
  s.stepText.set_value("Read your issue twice.");
  await v.click("tpl-kind-work");
  await v.click("tpl-step-save");
  await v.click("tpl-add-step");
  s.stepText.set_value("Push it.");
  await v.click("tpl-kind-action");
  s.stepWith.set_value("push");
  await v.click("tpl-step-save");
  await v.click("tpl-include");
  await v.click("tpl-include-quick");
  await v.click("tpl-lanes");
  await v.click("tpl-include-quick");
  await v.click("tpl-step-land-remove");
  await v.click("tpl-every-issue");
  const apply = (op) => ["templates", { apply: "change", op }];
  assert.deepEqual(v.sent(), [
    apply({ edit: "read", step: { id: "read", kind: "work", text: "Read your issue twice." } }),
    apply({ add: { id: "s1", kind: "action", text: "Push it.", with: { action: "push" } }, after: "land" }),
    apply({ add: { id: "s2", include: ["quick"] }, after: "land" }),
    apply({ add: { id: "s3", lanes: [{ id: "s4", include: ["quick"] }] }, after: "land" }),
    apply({ remove: "land" }),
    ["templates", { bind: "change", on: [] }],
  ]);
});

test("a Step dragged by its grip onto another takes its place in the Template", async () => {
  const v = await panel();
  await v.click("runbooks-template-quick");
  await v.click("runbooks-back");
  await v.click("runbooks-template-change");
  const s = v.shown();
  const ROW_H = 28;
  const ids = ["read", "approve", "build", "land"];
  const pointer = (y) => {
    const r = v.tree();
    ids.forEach((id, i) => {
      const top = 100 + i * ROW_H;
      find(r, `tpl-step-${id}`).handlers.on_window_mouse_move?.({ position: { x: 150, y }, local_position: { x: 150, y: y - top }, bounds: { x: 0, y: top, width: 300, height: ROW_H }, pressed_button: "left" }, v.cx);
    });
  };
  find(v.tree(), "tpl-step-land-grip").handlers.on_mouse_down_left(null, v.cx);
  assert.equal(s.dragging, "land");
  pointer(100 + 3 * ROW_H + 14);
  pointer(100 + 1 * ROW_H + 14);
  find(v.tree(), "tpl-steps").handlers.on_window_mouse_up_left({}, v.cx);
  await v.cx.settle();
  assert.deepEqual(v.sent(), [["templates", { apply: "change", op: { move: "land", after: "read" } }]], "dragged up onto approve: where approve was");
});

test("Duplicate saves a copy of the user's own, Delete removes it, Reset takes the user's copy of Coordinator's away, and New Template starts an empty one", async () => {
  const v = await panel();
  await v.click("runbooks-template-release");
  assert.ok(!find(v.tree(), "tpl-reset"), "release is the user's alone: nothing to reset to");
  await v.click("tpl-duplicate");
  await v.click("tpl-delete");
  await v.click("runbooks-template-change");
  assert.ok(!find(v.tree(), "tpl-delete"), "the user's copy of Coordinator's is reset, not deleted");
  await v.click("tpl-reset");
  await v.click("runbooks-back");
  await v.click("runbooks-new");
  v.shown().newName.set_value("hotfix");
  await v.click("runbooks-new-save");
  assert.deepEqual(v.sent(), [
    ["templates", { save: "release-copy", template: MINE.release }],
    ["templates", { remove: "release" }],
    ["templates", { remove: "change" }],
    ["templates", { save: "hotfix", template: { items: [] } }],
  ]);
});

test("the Running tab lists every slot's Runbook with its Template, its current Step and how far it is, those waiting for the user first; a click opens its Slot view", async () => {
  const state = { ...templates(MINE), slots: { "demo@t2": { machine: "mini", plugins: runbook("change", { read: { state: "done" }, approve: { state: "running", at: "t" } }) } } };
  const v = await panel(state, { plugins: runbook("change", { read: { state: "done" }, approve: { state: "done" }, build: { state: "running" } }) });
  await v.click("runbooks-tab-running");
  const text = textOf(v.tree());
  assert.ok(text.indexOf("demo@t2") < text.indexOf(SLOT), "waiting for the user first");
  assert.ok(textOf(find(v.tree(), `runbooks-slot-${SLOT}`)).includes("change · on build, 2 of 4"));
  assert.ok(textOf(find(v.tree(), "runbooks-slot-demo@t2")).includes("waits for the plan's approval"));
  await v.click(`runbooks-slot-${SLOT}`);
  assert.ok(v.fake.runs.some((r) => r[0] === "layout.select" && r[1].child === "slot"), "its Slot view shown");
});
