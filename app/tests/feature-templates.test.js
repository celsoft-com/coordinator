// The Templates Feature's UI side (feature-templates.js): the Runbooks popup, opened from its icon in the panel's
// header and from a Runbook's Edit in the Slot view. It lists every Runbook, those an event runs first, and shows the
// one picked: its tasks by kind, changed whole through the Templates Feature, the events that run it, and the slots
// using it.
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
// A slot's Runbook holding the Runbooks named, in order.
const holding = (names, states = {}) => ({ runbook: { template: null, held: false, next: 1, sections: { "": names.map((name, i) => ({ add: { id: name, include: [name] }, after: names[i - 1] ?? null })) }, states } });

// The Runbooks popup as Herdr draws it from its props, and the changes it sent.
async function popup(state = templates(MINE), record = {}, props = {}) {
  const v = await slotView(record.plugins ?? {}, { state, answer: (args) => (args[0] === "skills" ? { groups: [{ name: "default", title: "Default", skills: ["plan", "secrets"], about: { plan: "Every change starts with a plan." } }] } : {}) });
  const p = v.popup({ dialog: "runbooks", ...props });
  const tree = () => p.render(v.cx);
  const click = async (id) => {
    find(tree(), id).handlers.on_click(null, v.cx);
    await v.cx.settle();
  };
  const sent = () => v.calls.filter((c) => c[0] === "feature").map((c) => [c[1], JSON.parse(c[4])]);
  return { ...v, tree, click, sent, shown: () => p.shown };
}

test("the panel's header opens the Runbooks popup, which lists the Runbooks an event runs first, then the rest, and shows the one picked with its tasks and the slots using it", async () => {
  const v = await popup(templates(MINE), { plugins: holding(["release"], { "release/tag": { state: "done" } }) });
  const icon = find(v.popup({}).render(v.cx), "co-runbooks");
  assert.equal(icon.tooltip, "Runbooks");
  const runs = v.fake.runs.length;
  icon.handlers.on_click(null, v.cx);
  assert.equal(v.fake.overlays.at(-1).props.dialog, "runbooks", "a popup, not the side panel");
  assert.equal(v.fake.runs.length, runs, "the side panel stays as it was");
  const text = textOf(v.tree());
  const at = (s) => text.indexOf(s);
  assert.ok(at("Runs when an issue starts") < at("change") && at("change") < at("Included or added by hand") && at("Included or added by hand") < at("quick") && at("quick") < at("release"), "the Runbook an issue's start runs first");
  assert.ok(find(v.tree(), "tpl-step-read"), "the first is shown");
  assert.ok(text.includes("4 tasks"));
  assert.ok(textOf(find(v.tree(), `tpl-used-${SLOT}`)).includes(SLOT), "used by demo@t1, through release's Include");
  await v.click("runbooks-template-quick");
  assert.ok(find(v.tree(), "tpl-step-fix") && !find(v.tree(), "tpl-step-read"), "another picked");
  assert.ok(!find(v.tree(), `tpl-used-${SLOT}`), "no slot uses quick");
});

test("a Runbook's tasks are shown by kind and changed whole: a task edited, added, removed, an Include, Lanes; and the events that run it", async () => {
  const v = await popup();
  const text = textOf(v.tree());
  assert.ok(["Read your issue.", "Wait for the plan's approval.", "Build it small.", "Land it."].every((s) => text.includes(s)), "inheriting Coordinator's, with the user's edit");
  assert.ok(textOf(find(v.tree(), "tpl-step-build")).includes("changed from Coordinator's"));
  assert.equal(find(v.tree(), "tpl-step-approve-kind").kids[0].path, "mods/coordinator/hourglass.svg", "a wait's icon");

  await v.click("tpl-step-read");
  assert.ok(find(v.tree(), "tpl-step-text"), "edited in place");
  const s = v.shown();
  assert.equal(s.stepText.value(), "Read your issue.");
  s.stepText.set_value("Read your issue twice.");
  // Typing { opens the picker over the field, holding the keyboard: what's typed searches, a pick takes the {'s place
  // as one pill.
  const keys = async (...ks) => {
    for (const k of ks) find(v.tree(), "tpl-insert-frame").handlers.on_key_down(k.length === 1 ? { key: k, key_char: k, modifiers: {} } : { key: k, modifiers: {} }, v.cx);
    await v.cx.settle();
  };
  s.stepText.replace("{");
  s.stepText._on.change(null, v.cx);
  assert.ok(find(v.tree(), "tpl-insert-frame"), "the picker opens");
  for (const id of ["tpl-insert-repo", "tpl-insert-leash", "tpl-insert-original", "tpl-insert-skill-default-plan"]) assert.ok(find(v.tree(), id), id);
  assert.ok(!find(v.tree(), "tpl-insert-read-result"), "only tasks before the one edited");
  assert.ok(["This slot", "Skills", "Type to search", "that issue's leash: gated or free"].every((x) => textOf(v.tree()).includes(x)));
  await keys("l", "e", "a", "s");
  assert.ok(find(v.tree(), "tpl-insert-leash") && !find(v.tree(), "tpl-insert-repo"), "searched as typed");
  assert.ok(find(v.tree(), "tpl-insert-leash").bg, "the first match highlighted");
  await keys("enter");
  assert.equal(s.stepText.value(), "Read your issue twice.{leash}", "in place of the {");
  assert.deepEqual(s.stepText.tokens().map((x) => x.token.label), ["Leash"], "one pill, by its label");
  assert.ok(!find(v.tree(), "tpl-insert-frame"), "closed once picked");
  await v.click("tpl-insert-open");
  await keys("p", "l", "a", "n", " ", "s", "k");
  await keys("down", "up", "enter");
  assert.equal(s.stepText.value(), "Read your issue twice.{leash}the `default:plan` skill", "a skill, as words the agent reads");
  assert.deepEqual(s.stepText.tokens().map((x) => x.token.label), ["Leash", "plan skill"], "and one pill");
  s.stepText.replace("{");
  s.stepText._on.change(null, v.cx);
  await keys("backspace");
  assert.equal(s.stepText.value(), "Read your issue twice.{leash}the `default:plan` skill", "Backspace with nothing typed takes the { back");
  assert.ok(!find(v.tree(), "tpl-insert-frame"));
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
  assert.ok(find(v.tree(), "tpl-confirm"), "asked first");
  await v.click("tpl-confirm-yes");
  assert.ok(find(v.tree(), "tpl-on-start").selected, "an issue's start runs it");
  await v.click("tpl-on-start");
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

test("a task dragged by its grip onto another takes its place in the Runbook", async () => {
  const v = await popup(templates(MINE), {}, { template: "change" });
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

test("Duplicate saves a copy of the user's own, Delete removes it, Reset takes the user's copy of Coordinator's away, and New Runbook starts an empty one", async () => {
  const v = await popup(templates(MINE), {}, { template: "release" });
  assert.ok(!find(v.tree(), "tpl-reset"), "release is the user's alone: nothing to reset to");
  await v.click("tpl-duplicate");
  await v.click("tpl-delete");
  await v.click("tpl-confirm-yes");
  await v.click("runbooks-template-change");
  assert.ok(!find(v.tree(), "tpl-delete"), "the user's copy of Coordinator's is reset, not deleted");
  await v.click("tpl-reset");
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

test("a slot using the Runbook, clicked, closes the popup and shows its Slot view", async () => {
  const v = await popup(templates(MINE), { plugins: holding(["change"]) });
  await v.click(`tpl-used-${SLOT}`);
  assert.ok(v.fake.runs.some((r) => r[0] === "layout.select" && r[1].child === "slot"), "its Slot view shown");
  assert.ok(v.fake.closed.length, "the popup closed");
});

test("a task's references show as pills as it's edited, and a later task can insert each earlier task's result, note and Options", async () => {
  const mine = { flow: { items: [
    { id: "write", kind: "work", text: "Write it.", options: { size: { choices: ["small", "big"] } } },
    { id: "ship", kind: "work", text: "Ship {write.result} on {branch}, as the `default:plan` skill says." },
  ] } };
  const v = await popup(templates(mine), {}, { template: "flow" });
  await v.click("tpl-step-ship");
  const s = v.shown();
  assert.deepEqual(s.stepText.tokens().map((x) => [x.token.text, x.token.label]), [["{write.result}", "write result"], ["{branch}", "Branch"], ["the `default:plan` skill", "plan skill"]], "references and skills as pills");
  await v.click("tpl-insert-open");
  for (const id of ["tpl-insert-write-result", "tpl-insert-write-note", "tpl-insert-write-size"]) assert.ok(find(v.tree(), id), id);
  assert.ok(textOf(v.tree()).includes("Write it."), "grouped under the task they come from");
  for (const k of ["n", "o", "t", "e", "enter"]) find(v.tree(), "tpl-insert-frame").handlers.on_key_down(k.length === 1 ? { key: k, key_char: k, modifiers: {} } : { key: k, modifiers: {} }, v.cx);
  await v.cx.settle();
  assert.match(s.stepText.value(), /\{write\.note\}$/, "Enter picks the highlighted match");
});
