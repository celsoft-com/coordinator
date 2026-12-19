// Runbook and Templates (shared/feature-runbook.js, shared/feature-templates.js, hub/feature-runbook.js): Templates kept
// in the hub's State from Coordinator's code as it starts, a slot's Runbook made from one, and its Work Steps handed to
// its agent one at a time, on a real hub through its API as the user's mod and the agent's bus ask.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { hubCalls, slotView, SLOT } from "./feature-helpers.js";
import { over, waitsOver, watcher } from "../mods/coordinator/hub/feature-runbook.js";
import runbookUi from "../mods/coordinator/feature-runbook.js";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";

const SHIP = `{ const { shipFeatures } = await import(mod + "/hub/server.js"); shipFeatures((await import(mod + "/worker/hub-log.js")).hubLog()); }`;
const user = (change) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify(change), "--json"]];
const step = (body = {}) => ["bus", "step", body];
const out = (r) => r.stdout.trim();
const toAgent = (sent) => sent.filter((m) => m.to === SLOT).map((m) => m.message);

test("Coordinator's Templates are kept in State as the hub starts, once, so a Runbook resolves from State alone", (t) => {
  const twice = hubCalls(t, [["user", ["feature", "templates", "hub", "--change", "{}", "--json"]]], { setup: `${SHIP} ${SHIP}` });
  assert.deepEqual(JSON.parse(twice.results[0].stdout).shipped, SHIPPED);
  assert.equal(twice.seq, hubCalls(t, [], { setup: SHIP }).seq, "the second start writes nothing");
});

test("a Runbook started by the user hands its agent the first Step; closing each answers with the next, and nothing ahead is shown", (t) => {
  const r = hubCalls(t, [user({ use: "change" }), step(), step({ close: true, note: "It holds." }), step({ close: true })], { setup: SHIP });
  const [started, current, second, third] = r.results;
  assert.equal(started.code, 0, started.stderr);
  const told = toAgent(r.sent);
  assert.equal(told.length, 1, "told once, as it started");
  assert.match(told[0], /^Your current Step, read:\nRead your issue/);
  assert.match(out(current), /^Your current Step, read:/);
  assert.doesNotMatch(out(current), /Write the test/, "only the current Step");
  assert.match(out(second), /^Your current Step, plan:\nPlan the change/);
  assert.match(out(third), /^Nothing in your Runbook is yours to do now: end your turn/, "the next Step waits for the plan's approval");
  assert.equal(toAgent(r.sent).length, 1, "its own closes are answered, never messaged");
  const { states } = r.plugins.runbook;
  assert.deepEqual([states.read.state, states.read.note, states.read.by], ["done", "It holds.", SLOT]);
  assert.equal(states.approve.state, "running");
});

test("the agent adds a Step of its own where it's allowed, and is refused what its Template keeps from it", (t) => {
  const r = hubCalls(t, [
    user({ use: "change" }), step({ change: { add: { kind: "work", text: "Write the migration." }, after: "read" } }), step({ change: { remove: "land" } }), ["as", SLOT, ["feature", "runbook", SLOT, "--change", JSON.stringify({ use: "change" })]], step({ close: true }),
  ], { setup: SHIP });
  const [, added, removed, replaced, closed] = r.results;
  assert.match(out(added), /^Your current Step, read:/);
  assert.deepEqual([removed.code, removed.stderr.trim()], [2, "An agent can't remove land here."]);
  assert.deepEqual([replaced.code, replaced.stderr.trim()], [2, "demo@t1's Runbook isn't done, so only the user can replace it."]);
  assert.match(out(closed), /^Your current Step, s1:\nWrite the migration\./, "its own Step comes next");
});

test("the user's edit to the Step its agent is on is told to it; a held Runbook hands nothing until the user releases it", (t) => {
  const r = hubCalls(t, [
    user({ use: "change" }), user({ edit: "read", step: { text: "Read the issue and its comments." } }),
    user({ hold: true }), step({ close: true }), user({ release: true }),
  ], { setup: SHIP });
  const told = toAgent(r.sent);
  assert.match(told[1], /^The user changed your current Step\.\nYour current Step, read:\nRead the issue and its comments\./);
  assert.match(out(r.results[3]), /waits for the user to approve it: end your turn/);
  assert.equal(told.length, 3);
  assert.match(told[2], /^Your current Step, plan:/, "released: the next Step is sent");
});

test("a slot with no Runbook says so, and refuses any change but starting one", (t) => {
  const r = hubCalls(t, [step(), step({ close: true }), user({ use: "nope" })], { setup: SHIP });
  assert.equal(out(r.results[0]), "Your slot isn't on a Runbook.");
  assert.deepEqual([r.results[1].code, r.results[1].stderr.trim()], [2, "demo@t1 isn't on a Runbook."]);
  assert.deepEqual([r.results[2].code, r.results[2].stderr.trim()], [2, "There's no Template nope."]);
});

const templatesIn = (shipped) => ({ hubPlugins: { hub: { plugins: { templates: { shipped, yours: {} } } } } });
const LANES = {
  ...SHIPPED,
  checks: { items: [{ id: "both", lanes: [{ id: "lint", include: ["one"] }, { id: "types", include: ["one"] }] }, { id: "ship", kind: "work", text: "Ship it." }] },
  one: { items: [{ id: "run", kind: "script", text: "Run it.", with: { script: "x" } }] },
};

test("the Slot view's Runbook offers a Start per Template while the slot has none, through the hub", async () => {
  const { view, cx, calls, theme } = await slotView({}, { state: templatesIn(LANES) });
  const text = textOf(view.render(theme));
  assert.ok(text.includes("Runbook"));
  assert.ok(text.indexOf("Runbook") < text.indexOf("Tasks"), "before Tasks");
  for (const name of ["change", "checks", "one"]) assert.ok(find(view.render(theme), `slot-runbook-start-${name}`), name);
  find(view.render(theme), "slot-runbook-start-change").handlers.on_click(null, cx);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls.filter((c) => c[0] === "feature").map((c) => [c[1], c[2], JSON.parse(c[4])]), [["runbook", SLOT, { use: "change" }]]);
});

test("the Slot view's Runbook shows its Steps in order, Sections and Lanes labelled, the running one selected, with Done, Skip and Approve through the hub", async () => {
  const runbook = { template: "checks", held: true, next: 1, sections: {}, states: { "both/lint/run": { state: "done", at: "t", by: null }, "both/types/run": { state: "running", at: "t", by: null } } };
  const { view, cx, calls, theme } = await slotView({ runbook }, { state: templatesIn(LANES) });
  const tree = view.render(theme);
  const text = textOf(tree);
  for (const want of ["Runbook: checks, waiting for your approval", "both: side by side", "both/lint: one", "both/lint/run", "done · Run it.", "both/types/run", "now · Run it.", "ship", "Ship it."]) assert.ok(text.includes(want), want);
  assert.ok(text.indexOf("both/lint/run") < text.indexOf("both/types/run") && text.indexOf("both/types/run") < text.indexOf("Ship it."), "in order");
  assert.ok(!find(tree, "slot-step-both-lint-run-done"), "a finished Step has no Done");
  assert.ok(find(tree, "slot-step-both-types-run-done") && !find(tree, "slot-step-both-types-run-skip"), "a running one has Done, not Skip");
  for (const id of ["slot-step-both-types-run-done", "slot-step-ship-skip", "slot-runbook-release"]) find(view.render(theme), id).handlers.on_click(null, cx);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls.filter((c) => c[0] === "feature").map((c) => JSON.parse(c[4])), [{ close: "both/types/run" }, { skip: "ship" }, { release: true }]);
});

test("a Wait Step closed (the user's Approve, or the watcher once its wait is over) hands the agent its next Step as a message", (t) => {
  const r = hubCalls(t, [user({ use: "change" }), step({ close: true }), step({ close: true }), user({ close: "approve" })], { setup: SHIP });
  const told = toAgent(r.sent);
  assert.equal(told.length, 2);
  assert.match(told[1], /^Your current Step, test:/);
  assert.equal(r.plugins.runbook.states.approve.state, "done");
});

const WAITS = {
  ...SHIPPED,
  gate: { items: [{ id: "you", kind: "wait", text: "Waits for you.", with: { for: "user" } }, { id: "plan", kind: "wait", text: "Waits for the plan.", with: { for: "plan" } }, { id: "other", kind: "wait", text: "Waits for b.", with: { for: "step", slot: "demo@b", step: "read" } }] },
};
const waiting = (address, at = "2026-12-19T10:00:00.000Z") => ({ template: "gate", held: false, next: 1, sections: {}, states: { ...(address === "you" ? {} : { you: { state: "done" } }), ...(address === "other" ? { plan: { state: "done" } } : {}), [address]: { state: "running", at } } });
const stateWith = (slots, issues = {}) => ({ ...templatesIn(WAITS), issues, slots });

test("a Wait Step on the plan is over once a plan of the slot's issue is approved after it began; on another slot's Step, once that's finished; on the user, never by itself", () => {
  const plans = (at) => ({ demo: { work: { plans: [{ name: "p", approved: at ? { at } : null }] } } });
  const slot = (runbook) => ({ "demo@t1": { issue: "demo#work", plugins: { runbook } } });
  assert.deepEqual(waitsOver(stateWith(slot(waiting("plan")), plans("2026-12-19T09:00:00.000Z"))), [], "approved before it began");
  assert.deepEqual(waitsOver(stateWith(slot(waiting("plan")), plans(null))), []);
  assert.deepEqual(waitsOver(stateWith(slot(waiting("plan")), plans("2026-12-19T11:00:00.000Z"))), [["demo@t1", "plan", "close"]]);
  const b = (state) => ({ "demo@b": { plugins: { runbook: { template: "change", held: false, next: 1, sections: {}, states: { read: { state } } } } } });
  assert.deepEqual(waitsOver(stateWith({ ...slot(waiting("other")), ...b("running") })), []);
  assert.deepEqual(waitsOver(stateWith({ ...slot(waiting("other")), ...b("done") })), [["demo@t1", "other", "close"]]);
  assert.deepEqual(waitsOver(stateWith(slot(waiting("you")))), [], "the user's own");
  assert.equal(over({}, "x", { with: { for: "nothing" } }), false);
});

test("the watcher closes each wait that's over once, asking again only after a minute", () => {
  const closed = [];
  const watch = watcher((slot, change) => closed.push([slot, change.close]));
  const state = stateWith({ "demo@t1": { issue: "demo#work", plugins: { runbook: waiting("plan") } } }, { demo: { work: { plans: [{ approved: { at: "2026-12-19T11:00:00.000Z" } }] } } });
  watch({ state, now: 0 });
  watch({ state, now: 30_000 });
  assert.deepEqual(closed, [["demo@t1", "plan"]]);
  watch({ state, now: 61_000 });
  assert.equal(closed.length, 2);
});

test("a Step waiting for the user shows Approve, and is posted as a notice once per time it began", async () => {
  const runbook = waiting("you");
  const { view, theme } = await slotView({ runbook }, { state: templatesIn(WAITS) });
  assert.ok(textOf(find(view.render(theme), "slot-step-you-done")).includes("Approve"));
  const notices = runbookUi.notices(stateWith({ "demo@t1": { plugins: { runbook } } }));
  assert.deepEqual(notices.map((n) => [n.key, n.title]), [["runbook-wait:demo@t1:you:2026-12-19T10:00:00.000Z", "demo@t1 waits for you"]]);
  assert.deepEqual(runbookUi.notices(stateWith({ "demo@t1": { plugins: { runbook: waiting("plan") } } })), [], "a wait on the plan is the plan's own notice");
});

const templates = (change) => ["user", ["feature", "templates", "hub", "--change", JSON.stringify(change), "--json"]];

test("an edit saved to one of Coordinator's Templates makes the user's own copy inheriting it, which a running Runbook reads at the Steps it hasn't reached; the user's alone", (t) => {
  const r = hubCalls(t, [
    user({ use: "change" }), step({ close: true }),
    templates({ apply: "change", op: { edit: "read", step: { id: "read", kind: "work", text: "Read it twice." } } }),
    templates({ apply: "change", op: { edit: "test", step: { id: "test", kind: "work", text: "Write two tests." } } }),
    templates({ bind: "change", on: ["start"] }), templates({ bind: "change", on: ["sometime"] }),
    ["as", SLOT, ["feature", "templates", "hub", "--change", JSON.stringify({ remove: "change" })]],
    templates({ apply: "nope", op: { remove: "x" } }),
  ], { setup: SHIP });
  const yours = JSON.parse(r.results[4].stdout).yours.change;
  assert.equal(yours.from, "change", "inherits Coordinator's own");
  assert.deepEqual(yours.overrides.map((o) => [o.edit, o.step.text, o.by]), [["read", "Read it twice.", null], ["test", "Write two tests.", null]]);
  assert.deepEqual(yours.on, ["start"]);
  assert.deepEqual([r.results[5].code, r.results[5].stderr.trim()], [2, "An event is one of start."]);
  assert.equal(r.results[6].code, 2, "an agent can't change Templates");
  assert.deepEqual([r.results[7].code, r.results[7].stderr.trim()], [2, "There's no Template nope."]);
});

test("the watcher gives a slot whose issue started while watching a Runbook from the Template bound to start, never one already at work, nor twice", () => {
  const asked = [];
  const watch = watcher((slot, change) => asked.push([slot, change]));
  const bound = { ...templatesIn({ ...SHIPPED }), };
  bound.hubPlugins.hub.plugins.templates.yours = { change: { from: "change", on: ["start"] } };
  const at = (slots) => ({ ...bound, slots });
  watch({ state: at({ "demo@a": { issue: "demo#old" } }), now: 0 });
  watch({ state: at({ "demo@a": { issue: "demo#old" }, "demo@b": { issue: null } }), now: 1 });
  assert.deepEqual(asked, [], "what was there as watching began is left; no issue, nothing");
  watch({ state: at({ "demo@a": { issue: "demo#new" }, "demo@b": { issue: "demo#fix" }, "demo@c": { issue: "demo#c" } }), now: 2 });
  assert.deepEqual(asked, [["demo@a", { use: "change", for: "demo#new" }], ["demo@b", { use: "change", for: "demo#fix" }], ["demo@c", { use: "change", for: "demo#c" }]]);
  watch({ state: at({ "demo@a": { issue: "demo#new", plugins: { runbook: { template: "change", for: "demo#new" } } } }), now: 3 });
  assert.equal(asked.length, 3);
  const unbound = watcher((slot, change) => asked.push([slot, change]));
  unbound({ state: { ...templatesIn(SHIPPED), slots: {} }, now: 0 });
  unbound({ state: { ...templatesIn(SHIPPED), slots: { "demo@d": { issue: "demo#d" } } }, now: 1 });
  assert.equal(asked.length, 3, "nothing bound to start: nothing started");
});

test("a Step clicked in the Slot view is edited in place and kept for this slot alone or in its Template; the Start row binds a Template to every issue's start", async () => {
  const runbook = { template: "change", held: false, next: 1, sections: {}, states: { read: { state: "running", at: "t", by: null } } };
  const { view, cx, calls, section, theme } = await slotView({ runbook }, { state: templatesIn(SHIPPED) });
  const s = section("runbook");
  const changes = () => calls.filter((c) => c[0] === "feature").map((c) => [c[1], c[2], JSON.parse(c[4])]);
  find(view.render(theme), "slot-step-test").handlers.on_click(null, cx);
  assert.ok(find(view.render(theme), "slot-step-test-edit"), "a box in its row's place");
  assert.equal(s.editStep.value(), "Write the test your issue's Tests line names. Run only that test, and see it fail without your change.");
  s.editStep.set_value("Write two tests.");
  find(view.render(theme), "slot-step-test-to-slot").handlers.on_click(null, cx);
  find(view.render(theme), "slot-step-build").handlers.on_click(null, cx);
  s.editStep.set_value("Build it small.");
  find(view.render(theme), "slot-step-build-to-template").handlers.on_click(null, cx);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(changes(), [
    ["runbook", SLOT, { edit: "test", step: { text: "Write two tests." } }],
    ["templates", "hub", { apply: "change", op: { edit: "build", step: { id: "build", kind: "work", text: "Build it small." } } }],
  ]);
  const done = { ...runbook, states: Object.fromEntries(SHIPPED.change.items.map((x) => [x.id, { state: "done" }])) };
  const after = await slotView({ runbook: done }, { state: templatesIn(SHIPPED) });
  assert.ok(find(after.view.render(after.theme), "slot-runbook-bind-none"), "a done Runbook offers Start again, with the binding");
  find(after.view.render(after.theme), "slot-runbook-bind-change").handlers.on_click(null, after.cx);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(after.calls.filter((c) => c[0] === "feature").map((c) => JSON.parse(c[4])), [{ bind: "change", on: ["start"] }]);
});

test("a Lane handed to a slot of its own shows in the Slot view as where it went, never its Steps, which are that slot's", async () => {
  const templates = {
    lead: { items: [{ id: "split", lanes: [{ id: "part", include: ["part"], to: "slot" }, { id: "here", include: ["part"] }] }] },
    part: { items: [{ id: "do", kind: "work", text: "Do the part." }] },
  };
  const at = (states) => slotView({ runbook: { template: "lead", held: false, next: 1, sections: {}, states } }, { state: templatesIn(templates) });
  const text = async (states) => { const v = await at(states); return textOf(v.view.render(v.theme)); };
  const before = await text({});
  assert.ok(before.includes("split/part: part, for a slot of its own"));
  assert.ok(!before.includes("split/part/do"), "its Steps aren't this slot's");
  assert.ok(before.includes("split/here/do"), "a Lane kept here lists its Steps");
  assert.ok((await text({ "split/part": { state: "running", waiting: { slot: "demo@t1-part" } } })).includes("split/part: part, handed to demo@t1-part"));
  assert.ok((await text({ "split/part": { state: "done" } })).includes("split/part: part, done"));
});

test("the Slot view groups a Runbook's Steps by the Template each Section came from, each with its progress and a Template button opening that Template in the Runbooks panel; a click on its header folds it", async () => {
  const runbook = { template: "checks", held: false, next: 1, sections: {}, states: { "both/lint/run": { state: "done", at: "t", by: null }, "both/types/run": { state: "running", at: "t", by: null } } };
  const v = await slotView({ runbook }, { state: templatesIn(LANES) });
  const tree = () => v.view.render(v.theme);
  assert.ok(textOf(find(tree(), "slot-group-top")).includes("checks") && textOf(find(tree(), "slot-group-top")).includes("1 of 3"));
  assert.ok(textOf(find(tree(), "slot-group-both-lint")).includes("1 of 1"));
  assert.ok(textOf(find(tree(), "slot-group-both-types")).includes("0 of 1"));
  find(tree(), "slot-group-both-lint").handlers.on_click(null, v.cx);
  assert.ok(!find(tree(), "slot-step-both-lint-run"), "folded");
  assert.ok(find(tree(), "slot-step-both-types-run"), "the others stay open");
  find(tree(), "slot-group-both-lint").handlers.on_click(null, v.cx);
  assert.ok(find(tree(), "slot-step-both-lint-run"), "unfolded");
  find(tree(), "slot-group-both-types-template").handlers.on_click(null, v.cx);
  assert.ok(v.fake.runs.some((r) => r[0] === "layout.select" && r[1].child === "runbooks"), "the Runbooks panel shown");
  const panel = v.popup({ view: "runbooks" }).render(v.cx);
  assert.ok(textOf(panel).includes("Run it.") && find(panel, "runbooks-back"), "on the Template one");
});

test("a slot whose Runbook is done, and that landed with more since, gets a new Runbook from the Template every issue starts with; never before that landing, after a final one, or with nothing bound", () => {
  const bound = templatesIn(SHIPPED);
  bound.hubPlugins.hub.plugins.templates.yours = { change: { from: "change", on: ["start"] } };
  const done = Object.fromEntries(SHIPPED.change.items.map((x) => [x.id, { state: "done", at: "2026-12-19T10:00:00.000Z" }]));
  const slot = (landing, issue = "demo#x") => ({ "demo@t1": { issue, landing, plugins: { runbook: { template: "change", for: issue, states: done } } } });
  const later = { state: "landed", more: true, at: "2026-12-19T11:00:00.000Z" };
  const asks = (state) => {
    const asked = [];
    watcher((s, change) => asked.push([s, change]))({ state, now: 0 });
    return asked;
  };
  assert.deepEqual(asks({ ...bound, slots: slot(later) }), [["demo@t1", { use: "change", for: "demo#x" }]]);
  assert.deepEqual(asks({ ...bound, slots: slot({ ...later, at: "2026-12-19T09:00:00.000Z" }) }), [], "landed before its Runbook ended: an ask_land still waiting");
  assert.deepEqual(asks({ ...bound, slots: slot({ ...later, more: false }) }), [], "landed for good");
  assert.deepEqual(asks({ ...bound, slots: slot(later, null) }), [], "no issue");
  assert.deepEqual(asks({ ...templatesIn(SHIPPED), slots: slot(later) }), [], "nothing bound");
});

test("a Template a slot's Runbook still needs can't be removed; the user's copy of Coordinator's can, the Runbook then following Coordinator's", (t) => {
  const r = hubCalls(t, [
    templates({ save: "mine", template: { items: [{ id: "go", kind: "work", text: "Go." }] } }),
    user({ use: "mine" }),
    templates({ remove: "mine" }),
    templates({ apply: "change", op: { edit: "read", step: { id: "read", kind: "work", text: "Read it twice." } } }),
    templates({ remove: "change" }),
  ], { setup: SHIP });
  assert.deepEqual([r.results[2].code, r.results[2].stderr.trim()], [2, "mine is in use by demo@t1's Runbook, so it can't be removed."]);
  assert.equal(r.results[4].code, 0, "Coordinator's change stays for Runbooks using it");
});
