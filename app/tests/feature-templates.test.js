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
  { id: "approve", kind: "wait", text: "Wait for the plan's approval.", with: { for: "user" } },
  { id: "build", kind: "work", text: "Build it." },
  { id: "land", kind: "work", text: "Land it." },
] };
const QUICK = { items: [{ id: "fix", kind: "work", text: "Fix it." }] };
const templates = (yours = {}) => ({ hubPlugins: { hub: { plugins: { templates: { shipped: { change: CHANGE, quick: QUICK }, yours } } } } });
const MINE = { change: { from: "change", on: ["start"], overrides: [{ edit: "build", step: { id: "build", kind: "work", text: "Build it small." } }] }, release: { items: [{ id: "tag", kind: "action", text: "Tag it.", with: { action: "push" } }, { id: "all", include: ["change"] }] } };
// A slot's Runbook holding the Runbooks named, in order.
const holding = (names, states = {}) => ({ runbook: { template: null, held: false, next: 1, sections: { "": names.map((name, i) => ({ add: { id: name, include: [name] }, after: names[i - 1] ?? null })) }, states } });

// The Runbooks popup as Herdr draws it from its props, and the changes it sent.
// The hub's catalog for an Action Step, as `coord catalog --runbook --json` answers it.
const TYPES = [
  { type: "push", about: "Pushes your branch. More.", body: { properties: {} } },
  { type: "pr", about: "Opens a work PR.", body: { properties: { title: { type: "string", description: "its title" }, draft: { type: "boolean" } }, required: ["title"] } },
  { type: "issue", about: "An issue as it stands now. More.", body: { properties: {} } },
];

async function popup(state = templates(MINE), record = {}, props = {}) {
  const v = await slotView(record.plugins ?? {}, { state, answer: (args) => (args[0] === "skills" ? { groups: [{ name: "default", title: "Default", skills: ["plan", "secrets"], about: { plan: "Every change starts with a plan." } }] } : args[0] === "catalog" ? TYPES : {}) });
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
  await v.click("tpl-step-save");
  assert.ok(textOf(v.tree()).includes("Choose what it runs."), "an Action names what it runs");
  await v.click("tpl-action");
  await v.click("tpl-pick-action-push");
  await v.click("tpl-step-save");
  await v.click("tpl-include");
  await v.click("tpl-include-quick");
  await v.click("tpl-lanes");
  await v.click("tpl-include-quick");
  await v.click("tpl-step-land-remove");
  assert.ok(find(v.tree(), "tpl-confirm"), "asked first");
  await v.click("tpl-confirm-yes");
  assert.ok(find(v.tree(), "tpl-on-start").selected, "an issue's start runs it");
  await v.click("tpl-on-lead");
  const apply = (op) => ["templates", { apply: "change", op }];
  assert.deepEqual(v.sent(), [
    apply({ edit: "read", step: { id: "read", kind: "work", text: "Read your issue twice." } }),
    apply({ add: { id: "s1", kind: "action", text: "Push it.", with: { action: "push" } }, after: "land" }),
    apply({ add: { id: "s2", include: ["quick"] }, after: "land" }),
    apply({ add: { id: "s3", lanes: [{ id: "s4", include: ["quick"] }] }, after: "land" }),
    apply({ remove: "land" }),
    ["templates", { bind: "change", on: ["start", "lead"] }],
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

test("a task's settings are a form, never JSON: a Wait for whom or what and its button's word, an Action's bus type and a field per body field, and Only when as a value, is or is not, and what it's compared to", async () => {
  const v = await popup();
  const s = v.shown();
  await v.click("tpl-step-approve");
  assert.ok(find(v.tree(), "tpl-wait-for-user"), "Waits for: you, a document, another slot's task");
  assert.ok(!find(v.tree(), "tpl-wait-for-plan"), "never the issue's plan: a document's Wait is the one way a plan reaches the user");
  await v.click("tpl-wait-for-user");
  s.fields.label.set_value("Ship");
  await v.click("tpl-step-save");
  assert.deepEqual(v.sent().at(-1)[1].op.step.with, { for: "user", label: "Ship" }, "its button's word");

  await v.click("tpl-step-approve");
  await v.click("tpl-wait-for-document");
  await v.click("tpl-step-save");
  assert.ok(textOf(v.tree()).includes("Name the document it waits on."), "what's missing said, nothing sent");
  s.fields.document.replace("{");
  s.fields.document._on.change(null, v.cx);
  await v.cx.settle();
  assert.ok(find(v.tree(), "tpl-insert-document-frame"), "a { in a field opens the picker on it");
  assert.ok(!find(v.tree(), "tpl-insert-document-skill-default-plan"), "skills only in the task's text");
  await v.click("tpl-insert-document-read-result");
  assert.deepEqual(s.fields.document.tokens().map((x) => x.token.label), ["read result"], "one pill");
  await v.click("tpl-if-add");
  assert.ok(find(v.tree(), "tpl-pick-if-frame"), "Only when asks what it tests");
  await v.click("tpl-pick-if-leash");
  await v.click("tpl-if-op-!=");
  s.fields.if.set_value("free");
  await v.click("tpl-step-save");
  const step = v.sent().at(-1)[1].op.step;
  assert.deepEqual([step.with, step.if], [{ for: "document", document: "{read.result}" }, "{leash}!=free"]);

  await v.click("tpl-add-step");
  s.stepText.set_value("Open a PR.");
  await v.click("tpl-kind-action");
  await v.click("tpl-action");
  for (const k of ["w", "o", "r", "k", "enter"]) find(v.tree(), "tpl-pick-action-frame").handlers.on_key_down(k.length === 1 ? { key: k, key_char: k, modifiers: {} } : { key: k, modifiers: {} }, v.cx);
  await v.cx.settle();
  const text = textOf(v.tree());
  assert.ok(text.includes("title") && text.includes("draft (optional)"), "a field per body field");
  s.fields["body.title"].set_value("Preview {branch}");
  s.fields["body.draft"].set_value("true");
  await v.click("tpl-step-save");
  assert.deepEqual(v.sent().at(-1)[1].op.add.with, { action: "pr", title: "Preview {branch}", draft: true }, "a true is a true");

  await v.click("tpl-step-approve");
  assert.equal(s.fields.if.value(), "", "a task with no condition shows none");
  assert.ok(find(v.tree(), "tpl-if-add"));
});

test("every task says what kind it is: its row names its kind with what it waits on or runs, and its icon's tooltip says what that kind does, in the Runbooks popup and the Slot view", async () => {
  const state = templates({ kinds: { items: [
    { id: "a", kind: "work", text: "Do it." },
    { id: "b", kind: "wait", text: "Wait.", with: { for: "user" } },
    { id: "c", kind: "script", text: "Run.", with: { script: "demo/lint" } },
    { id: "d", kind: "action", text: "Push.", with: { action: "push" } },
    { id: "e", kind: "replace", text: "Make the checks." },
    { id: "f", include: ["quick"] },
    { id: "g", lanes: [{ include: ["quick"] }] },
  ] } });
  const v = await popup(state, {}, { template: "kinds" });
  const want = { a: ["Work for the agent", "Work: The agent does"], b: ["Wait for you", "Wait: Coordinator waits"], c: ["Script: demo/lint", "Script: Coordinator runs an approved"], d: ["Action: push", "Action: Coordinator runs one of"], e: ["Replace: the agent puts", "Replace: The agent replaces"], f: ["Runbook: click to open it", "Runbook: Another Runbook"], g: ["Lanes: run side by side", "Lanes: Runbooks run side by side"] };
  for (const [id, [detail, tip]] of Object.entries(want)) {
    assert.ok(textOf(find(v.tree(), `tpl-step-${id}`)).includes(detail), `${id}: ${textOf(find(v.tree(), `tpl-step-${id}`))}`);
    assert.ok(String(find(v.tree(), `tpl-step-${id}-kind`).tooltip).startsWith(tip), `${id}'s tooltip: ${find(v.tree(), `tpl-step-${id}-kind`).tooltip}`);
  }
});

test("the Runbooks popup explains itself: each pill in a task is explained under its field, and the Runbooks repo, each list and each heading say what they mean behind an info icon", async () => {
  const state = { ...templates({ shown: { items: [
    { id: "write", kind: "work", text: "Write the plan as a document." },
    { id: "approve", kind: "wait", text: "Wait for {write.result} on {branch}, as the `default:plan` skill says.", with: { for: "document", document: "{write.result}" } },
  ] } }), repos: ["org/demo"] };
  const v = await popup(state, {}, { template: "shown" });
  await v.click("tpl-step-approve");
  const key = textOf(find(v.tree(), "tpl-key-text"));
  assert.ok(key.includes("write result") && key.includes("What “Write the plan as a document.” gives once finished: what the agent closed it with."), key);
  assert.ok(key.includes("Branch") && key.includes("This slot's branch, filled in as the task is handed out."), key);
  assert.ok(key.includes("plan skill") && key.includes("The agent is told to invoke the plan skill (default): Every change starts with a plan."), key);
  assert.ok(textOf(find(v.tree(), "tpl-key-document")).includes("What “Write the plan as a document.” gives"), "a form field's pills too");
  for (const [id, words] of [["info-runbooks-repo", "shared by every slot, in every repo"], ["info-runs-when", "Coordinator adds this Runbook"], ["info-tasks", "Run top to bottom"], ["info-included-or-added-by-hand", "Nothing runs these by itself"]]) {
    assert.ok(String(find(v.tree(), id)?.tooltip).includes(words), `${id}: ${find(v.tree(), id)?.tooltip}`);
  }
  await v.click("tpl-for-repo");
  assert.ok(find(v.tree(), "tpl-for-repo-pick-org-demo"), "Copy for a repo picks from the hub's repos");
});

test("the picker's list scrolls: capped by its holder, the list itself shrinks to it and scrolls, as the mod's other capped lists do", async () => {
  const v = await popup();
  await v.click("tpl-step-read");
  await v.click("tpl-insert-open");
  const frame = find(v.tree(), "tpl-insert-frame");
  const list = find(frame, "tpl-insert-frame-list");
  const holder = frame.kids.find((k) => k.kids?.includes(list));
  assert.ok(holder?.styles.max_h, "capped by its holder");
  assert.ok(list.styles.min_h === 0 && list.styles.overflow_y_scrollbar && !list.styles.max_h, "the list shrinks to it and scrolls");
});

test("an event some Runbook always runs on is never left uncovered by a click: the only Runbook bound to it can't be turned off there, saying why, and one with none bound is flagged", async () => {
  const REASON = "A Runbook always runs when a slot takes on an issue: bind another to it first.";
  const v = await popup(templates(MINE), {}, { template: "change" });
  const sole = find(v.tree(), "tpl-on-start");
  assert.ok(sole.selected && !sole.handlers.on_click, "the only one bound to an issue's start: disabled");
  assert.equal(sole.tooltip, REASON, "the hub's own reason, before the click");
  assert.ok(find(v.tree(), "tpl-on-lead").handlers.on_click, "an event nothing always runs on stays a toggle");
  assert.ok(!find(v.tree(), "tpl-unbound-start"), "covered: no flag");
  await v.event({ type: "plugin.changed", feature: "templates", hub: "hub", change: { bind: "quick", on: ["start"] } });
  const shared = find(v.tree(), "tpl-on-start");
  assert.ok(shared.handlers.on_click, "enabled again once another is bound");
  assert.equal(shared.tooltip, "Stop running it when a slot takes on an issue");

  // The state the user's hub reached: their copy of change bound to nothing, nothing else on an issue's start.
  const bare = await popup(templates({ change: { from: "change", on: [] } }), {}, { template: "change" });
  const flag = find(bare.tree(), "tpl-unbound-start");
  assert.ok(flag, "an always-run event with none bound is flagged");
  assert.ok(textOf(flag).includes("Nothing runs when a slot takes on an issue"), textOf(flag));
  for (const ev of ["agent", "error", "rescue"]) assert.ok(find(bare.tree(), `tpl-unbound-${ev}`), `${ev} too`);
  assert.ok(!find(bare.tree(), "tpl-unbound-lead"), "never one nothing must run on");
  assert.ok(find(bare.tree(), "tpl-on-start").handlers.on_click, "binding it is the fix");
  await bare.event({ type: "plugin.changed", feature: "templates", hub: "hub", change: { bind: "change", on: ["start"] } });
  assert.ok(!find(bare.tree(), "tpl-unbound-start"), "cleared once one is bound");
});

test("a task's text tells a bus type from a reference: `issue` is code, the bus type the agent sends, and {issue} a pill, the issue's name filled in, each explained on hover and under the field, the picker keeping them apart", async () => {
  const mine = { flow: { items: [{ id: "read", kind: "work", text: "Read your issue (`issue`) on {issue}, as `git status` and `nothing` say." }] } };
  const v = await popup(templates(mine), {}, { template: "flow" });
  await v.click("tpl-step-read");
  const s = v.shown();
  assert.deepEqual(s.stepText.tokens().map((x) => [x.token.text, x.token.id, x.token.label]), [["`issue`", "bus:issue", "issue"], ["{issue}", "issue", "Issue"]], "only a bus type's name in backticks is a token; other code stays as written");
  assert.equal(s.stepText.value(), mine.flow.items[0].text, "the text stays as the agent reads it");

  const field = find(v.tree(), "tpl-step-text");
  const draw = (tok) => field.kids[0].styles.token({ ...tok, selected: false });
  const [bus, ref] = s.stepText.tokens().map(draw);
  assert.ok(bus.styles.font_family && !ref.styles.font_family, "the bus type in mono, the reference not");
  assert.equal(bus.color, v.theme.foreground, "code in the foreground");
  assert.equal(ref.color, v.theme.accent, "a reference's pill in the accent");
  assert.equal(bus.tooltip, "The bus type issue, which the agent sends: An issue as it stands now.");
  assert.equal(ref.tooltip, "{issue}: the issue it works on, repo#name, filled in as the task is handed out.");

  const key = textOf(find(v.tree(), "tpl-key-text"));
  assert.ok(key.includes("The bus type issue, which the agent sends") && key.includes("The issue it works on, repo#name, filled in"), key);

  await v.click("tpl-insert-open");
  const text = textOf(v.tree());
  assert.ok(text.indexOf("This slot") < text.indexOf("Bus types, for the agent to send"), "the bus types a group of their own, after the references");
  assert.ok(find(v.tree(), "tpl-insert-issue") && find(v.tree(), "tpl-insert-bus-issue"), "{issue} and `issue` two options, apart");
  await v.click("tpl-insert-bus-issue");
  assert.deepEqual(s.stepText.tokens().at(-1).token, { id: "bus:issue", text: "`issue`", label: "issue" }, "picked, the bus type as the agent reads it");
  assert.match(s.stepText.value(), /`issue`$/);
});
