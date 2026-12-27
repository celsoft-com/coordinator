// Runbook and Templates (shared/feature-runbook.js, shared/feature-templates.js, hub/feature-runbook.js): Templates kept
// in the hub's State from Coordinator's code as it starts, a slot's Runbook made from one, and its Work Steps handed to
// its agent one at a time, on a real hub through its API as the user's mod and the agent's bus ask.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { hubCalls, slotView, SLOT } from "./feature-helpers.js";
import { scratch, makeHub, makeRepo, placeOn, node } from "./helpers.js";
import { until } from "./until.js";
import { over, waitsOver, watcher } from "../mods/coordinator/hub/feature-runbook.js";
import runbookUi from "../mods/coordinator/feature-runbook.js";
import { tokenized, refLabel } from "../mods/coordinator/feature-templates.js";
const tokenizedRead = (text) => tokenized(text, refLabel, ["issue"]);
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";
import { treeOf } from "../mods/coordinator/shared/feature-runbook.js";

// A flat Runbook named change, as Coordinator's was: these tests are about the Feature, not Coordinator's own Runbooks.
const FLAT = {
  change: {
    items: [
      { id: "read", kind: "work", text: "Read your issue (`issue`) and the code it names, and check it still holds against the code as it is now and what landed since (`changes`). If it no longer holds, message the user why, then close this Step with a note saying so." },
      { id: "plan", kind: "work", text: "Plan the change: publish its plan page with `doc`, as your plan skill says. Then close this Step; the next waits for the user to approve it." },
      { id: "approve", kind: "wait", text: "Waits for the user to approve your plan.", with: { for: "user" } },
      { id: "test", kind: "work", text: "Write the test your issue's Tests line names. Run only that test, and see it fail without your change." },
      { id: "build", kind: "work", text: "Make the change, running that test until it passes. Commit each finished change as you go, staging only your own files." },
      { id: "check", kind: "work", text: "Rebase onto origin's default branch, then run the repo's whole test suite once and fix what fails." },
      { id: "errors", kind: "work", text: "Read `errors` since you started building, and fix each error your change made." },
      { id: "land", kind: "work", text: "Land your work with a summary of what changed: `ask_land` when your issue is gated, `land` when it's free. Then end your turn." },
    ],
  },
};
// Coordinator's Runbooks bound to no event, for tests about binding.
const UNBOUND = Object.fromEntries(Object.entries(SHIPPED).map(([k, { on: _on, ...t }]) => [k, t]));
const SHIP = `{ (await import(mod + "/worker/records.js")).changeFeature("hub", "templates", { ship: ${JSON.stringify(FLAT)} }, null); }`;
const SHIP_COORDINATORS = `{ const { shipFeatures } = await import(mod + "/hub/server.js"); shipFeatures((await import(mod + "/worker/hub-log.js")).hubLog()); }`;
const user = (change) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify(change), "--json"]];
const step = (body = {}) => ["bus", "step", body];
const out = (r) => r.stdout.trim();
const toAgent = (sent) => sent.filter((m) => m.to === SLOT).map((m) => m.message);

test("Coordinator's Templates are kept in State as the hub starts, once, so a Runbook resolves from State alone", (t) => {
  const twice = hubCalls(t, [["user", ["feature", "templates", "hub", "--change", "{}", "--json"]]], { setup: `${SHIP_COORDINATORS} ${SHIP_COORDINATORS}` });
  assert.deepEqual(JSON.parse(twice.results[0].stdout).shipped, SHIPPED);
  assert.equal(twice.seq, hubCalls(t, [], { setup: SHIP_COORDINATORS }).seq, "the second start writes nothing");
});

test("a Runbook started by the user hands its agent the first Step; closing each answers with the next, and nothing ahead is shown", (t) => {
  const r = hubCalls(t, [user({ use: "change" }), step(), step({ close: true, note: "It holds." }), step({ close: true })], { setup: SHIP });
  const [started, current, second, third] = r.results;
  assert.equal(started.code, 0, started.stderr);
  const told = toAgent(r.sent);
  assert.equal(told.length, 1, "told once, as it started");
  assert.match(told[0], /^Your current Step, change\/read:\nRead your issue/);
  assert.match(out(current), /^Your current Step, change\/read:/);
  assert.doesNotMatch(out(current), /Write the test/, "only the current Step");
  assert.match(out(second), /^Your current Step, change\/plan:\nPlan the change/);
  assert.match(out(third), /^Nothing in your Runbook is yours to do now\. Where it stands:\n- change\/.*approve.* waits for the user/, "the next Step waits for the plan's approval, and says so");
  assert.equal(toAgent(r.sent).length, 1, "its own closes are answered, never messaged");
  const { states } = r.plugins.runbook;
  assert.deepEqual([states["change/read"].state, states["change/read"].note, states["change/read"].by], ["done", "It holds.", SLOT]);
  assert.equal(states["change/approve"].state, "running");
});

test("the agent adds a task of its own, removes one of Coordinator's not started, and adds a Runbook after the rest", (t) => {
  const r = hubCalls(t, [
    user({ use: "change" }), step({ change: { add: { kind: "work", text: "Write the migration." }, after: "change/read" } }), step({ change: { remove: "change/land" } }), ["as", SLOT, ["feature", "runbook", SLOT, "--change", JSON.stringify({ use: "change" })]], step({ close: true }),
  ], { setup: SHIP });
  const [, added, removed, another, closed] = r.results;
  assert.match(out(added), /^Your current Step, change\/read:/);
  assert.equal(removed.code, 0, removed.stderr);
  assert.equal(another.code, 0, another.stderr);
  assert.match(out(closed), /^Your current Step, change\/s1:\nWrite the migration\./, "its own task comes next");
  assert.deepEqual(r.plugins.runbook.sections[""].map((o) => o.add.id), ["change", "change-2"], "the second after the first");
});

test("tasks the agent adds at once, with no Work Step running, begin one Work Step: the rest wait after it, in the order added", (t) => {
  const add = (text) => ["bus", "step", { change: { add: { kind: "work", text } } }];
  const r = hubCalls(t, [["together", [add("First."), add("Second.")]], add("Third.")]);
  assert.ok(r.results.flat().every((x) => x.code === 0), JSON.stringify(r.results));
  const { states, sections } = r.plugins.runbook;
  const running = Object.entries(states).filter(([, s]) => s.state === "running").map(([k]) => k);
  assert.deepEqual(running, [sections[""][0].add.id], "only the first added runs");
  sections[""].slice(1).forEach((op, i) => assert.equal(op.after, sections[""][i].add.id, "each after the one added before it"));
});

test("the user's edit to the Step its agent is on is told to it; a held Runbook hands nothing until the user releases it", (t) => {
  const r = hubCalls(t, [
    user({ use: "change" }), user({ edit: "change/read", step: { text: "Read the issue and its comments." } }),
    user({ hold: true }), step({ close: true }), user({ release: true }),
  ], { setup: SHIP });
  const told = toAgent(r.sent);
  assert.match(told[1], /^The user changed your current Step\.\nYour current Step, change\/read:\nRead the issue and its comments\./);
  assert.match(out(r.results[3]), /waits for the user to approve it: end your turn/);
  assert.equal(told.length, 3);
  assert.match(told[2], /^Your current Step, change\/plan:/, "released: the next Step is sent");
});

test("what the user adds behind the Step its agent is on is told to it once, as is what they add while its Runbook waits on them; what starts at once, a new agent's Runbook put next, and the agent's own are not", (t) => {
  const add = (text) => ({ add: { kind: "work", text } });
  const r = hubCalls(t, [
    user({ use: "change" }), user(add("Write the docs.\nEvery page.")), user({ use: "change" }), user({ add: { kind: "wait", text: "Look at it.", with: { for: "answer" } }, now: true }),
    user({ use: "change", next: true }), user({ remove: "s1" }), step({ change: add("Mine.") }), step({ change: { use: "change" } }),
  ], { setup: SHIP });
  assert.ok(r.results.every((x) => x.code === 0), JSON.stringify(r.results));
  assert.deepEqual(toAgent(r.sent).slice(1), [
    "Added to your Runbook: s1, Write the docs. It waits behind your current Step, change/read.",
    "Added to your Runbook: change-2. It waits behind your current Step, change/read.",
  ]);
  const waits = hubCalls(t, [user({ add: { kind: "wait", text: "Go ahead?", with: { for: "user" } } }), user(add("Then this."))]);
  assert.deepEqual(toAgent(waits.sent), ["Added to your Runbook: s2, Then this. It waits behind what your Runbook waits on now, s1."]);
});

test("a slot with no Runbook says so, and refuses any change but adding a Runbook or a task", (t) => {
  const r = hubCalls(t, [step(), step({ close: true }), user({ use: "nope" })], { setup: SHIP });
  assert.equal(out(r.results[0]), "Your slot isn't on a Runbook.");
  assert.deepEqual([r.results[1].code, r.results[1].stderr.trim()], [2, "demo@t1 isn't on a Runbook."]);
  assert.deepEqual([r.results[2].code, r.results[2].stderr.trim()], [2, "There's no Runbook nope."]);
});

const templatesIn = (shipped) => ({ hubPlugins: { hub: { plugins: { templates: { shipped, yours: {} } } } } });
const LANES = {
  ...SHIPPED,
  ...FLAT,
  checks: { items: [{ id: "both", lanes: [{ id: "lint", include: ["one"] }, { id: "types", include: ["one"] }] }, { id: "ship", kind: "work", text: "Ship it." }] },
  one: { items: [{ id: "run", kind: "script", text: "Run it.", with: { script: "x" } }] },
};

// A slot's Runbook holding the Runbooks named, in order, then tasks of its own.
const holding = (names, states = {}, tasks = []) => {
  const all = [...names.map((name) => ({ id: name, include: [name] })), ...tasks];
  return { template: null, held: false, next: tasks.length + 1, sections: { "": all.map((x, i) => ({ add: x, after: all[i - 1]?.id ?? null })) }, states };
};
const sentBy = (calls) => calls.filter((c) => c[0] === "feature").map((c) => [c[1], JSON.parse(c[4])]);
const settle = () => new Promise((r) => setTimeout(r, 0));

test("the Slot view's Runbooks show the slot's Runbooks and its own tasks as one tree in order, each Runbook with its progress, folded by a click; tasks with Done, Skip and Remove through the hub", async () => {
  const runbook = holding(["checks"], { "checks/both/lint/run": { state: "done", at: "t", by: null }, "checks/both/types/run": { state: "running", at: "t", by: null } }, [{ id: "s1", kind: "work", text: "Tell the docs slot." }]);
  const { view, cx, calls, theme } = await slotView({ runbook }, { state: templatesIn(LANES) });
  const tree = () => view.render(theme);
  find(tree(), "slot-runbook-show-done").handlers.on_click(null, cx);
  const text = textOf(tree());
  assert.ok(textOf(find(tree(), "slot-rb-checks")).includes("1 of 3"));
  assert.ok(textOf(find(tree(), "slot-rb-checks-both-lint")).includes("done"), "a Runbook whose tasks are all done");
  assert.ok(textOf(find(tree(), "slot-rb-checks-both-types")).includes("0 of 1"));
  assert.ok(text.includes("side by side"));
  assert.ok(text.indexOf("Run it.") < text.indexOf("Ship it.") && text.indexOf("Ship it.") < text.indexOf("Tell the docs slot."), "in order");
  assert.ok(textOf(find(tree(), "slot-step-s1")).includes("added here"));
  assert.ok(!textOf(find(tree(), "slot-step-checks-ship")).includes("added here"), "a Runbook's own task");
  assert.ok(!find(tree(), "slot-step-checks-both-lint-run-done"), "a finished task has no Done");
  assert.ok(find(tree(), "slot-step-checks-both-types-run-done") && !find(tree(), "slot-step-checks-both-types-run-skip"), "a running one has Done, not Skip");
  assert.ok(!find(tree(), "slot-step-checks-both-types-run-remove"), "nor Remove");
  find(tree(), "slot-rb-checks-both-lint").handlers.on_click(null, cx);
  assert.ok(!find(tree(), "slot-step-checks-both-lint-run"), "folded");
  find(tree(), "slot-rb-checks-both-lint").handlers.on_click(null, cx);
  assert.ok(find(tree(), "slot-step-checks-both-lint-run"), "unfolded");
  for (const id of ["slot-step-checks-both-types-run-done", "slot-step-checks-ship-skip", "slot-step-s1-remove", "slot-runbook-confirm-yes", "slot-runbook-hold"]) find(tree(), id).handlers.on_click(null, cx);
  await settle();
  assert.deepEqual(sentBy(calls).map((c) => c[1]), [{ close: "checks/both/types/run" }, { skip: "checks/ship" }, { remove: "s1" }, { hold: true }]);
  find(tree(), "slot-runbook-show-done").handlers.on_click(null, cx);
});

// Herdr interrupts a draw past 50ms, and resolving a slot's Runbook is the Slot view's dearest work, so it's resolved
// again only when what it's made from changed: an Event touching neither the slot's Runbook, the Runbooks it can use
// nor its facts leaves it as it was, and one changing any of them is drawn at once.
test("the Slot view resolves its slot's Runbook again only when the Runbook, its library or its facts changed", async () => {
  const runbook = holding(["checks"], {}, [{ id: "s1", kind: "work", text: "Work on {issue_title}." }]);
  const issue = { title: "First title", repos: ["demo"], body: "" };
  const { view, theme, event } = await slotView({ runbook }, { state: { ...templatesIn(LANES), issues: { demo: { work: issue } } }, record: { issue: "demo#work" } });
  const { hubState } = await import("../mods/coordinator/hub-state.js");
  // Reads of the Runbook's states, which resolving it makes and drawing a resolved one doesn't.
  let reads = 0;
  const kept = hubState().slots[SLOT].plugins.runbook;
  const states = kept.states;
  Object.defineProperty(kept, "states", { enumerable: true, get: () => (reads++, states) });
  assert.ok(textOf(view.render(theme)).includes("Work on First title."));
  // Resolved as State arrived (hub-state.js prepare) or for its first draw.
  const first = reads;
  await event({ type: "stats.read", machine: "mini", stats: { reading: { memory: { total: 8, available: 4 } } } });
  view.render(theme);
  view.render(theme);
  assert.equal(reads, first, "an Event touching none of it, and drawing again, resolve nothing");
  await event({ type: "issue.saved", repo: "demo", slug: "work", issue: { ...issue, title: "Second title" } });
  assert.ok(textOf(view.render(theme)).includes("Work on Second title."), "a fact changed is drawn at once");
  assert.ok(reads > first, "a fact changed resolves it again");
  await event({ type: "plugin.changed", feature: "templates", hub: "hub", change: { save: "one", template: { items: [{ id: "run", kind: "script", text: "Run it now.", with: { script: "x" } }] } } });
  assert.ok(textOf(view.render(theme)).includes("Run it now."), "a Runbook it can use changed is drawn at once");
});

test("done and skipped tasks, and a Runbook whose tasks are all finished, are hidden until the header's eye shows them; the eye hides them again, and is there only while something is finished", async () => {
  const runbook = holding(["checks"], {
    "checks/both/lint/run": { state: "done", at: "t", by: null },
    "checks/both/types/run": { state: "skipped", at: "t", by: null },
    s1: { state: "done", at: "t", by: null },
  }, [{ id: "s1", kind: "work", text: "Tell the docs slot." }, { id: "s2", kind: "work", text: "Tidy up." }]);
  const { view, cx, theme } = await slotView({ runbook }, { state: templatesIn(LANES) });
  const tree = () => view.render(theme);
  const hidden = () => !find(tree(), "slot-rb-checks-both-lint") && !find(tree(), "slot-step-checks-both-lint-run") && !find(tree(), "slot-step-checks-both-types-run") && !find(tree(), "slot-step-s1");
  assert.ok(hidden(), "finished Runbooks and tasks hidden");
  assert.ok(find(tree(), "slot-rb-checks") && find(tree(), "slot-step-checks-ship") && find(tree(), "slot-step-s2"), "what's left shown");
  assert.ok(textOf(find(tree(), "slot-rb-checks")).includes("2 of 3"), "a Runbook's count still counts every task");
  const eye = () => find(tree(), "slot-runbook-show-done");
  assert.equal(eye().tooltip, "Show done tasks");
  eye().handlers.on_click(null, cx);
  assert.ok(find(tree(), "slot-rb-checks-both-lint") && find(tree(), "slot-step-checks-both-types-run") && find(tree(), "slot-step-s1"), "shown");
  assert.equal(eye().tooltip, "Hide done tasks");
  eye().handlers.on_click(null, cx);
  assert.ok(hidden(), "hidden again");
  const none = await slotView({ runbook: holding(["checks"]) }, { state: templatesIn(LANES) });
  assert.ok(!find(none.view.render(none.theme), "slot-runbook-show-done"), "nothing finished: no eye");
});

test("a landing whose go's Option more is true is finished once landed: the Runbook it skips is counted and drawn as skipped, so the Goal is hidden with the finished tasks, never shown as a landing still to do", async () => {
  const done = (address) => [address, { state: "done", at: "t", by: null }];
  const runbook = holding(["land"], Object.fromEntries(["land/summary", "land/approve", "land/go"].map(done)), [{ id: "s1", kind: "work", text: "Tidy up." }]);
  runbook.sections.land = [{ choose: "go", option: "more", value: true }];
  const { view, cx, theme } = await slotView({ runbook }, { state: templatesIn(SHIPPED) });
  const tree = () => view.render(theme);
  assert.ok(!find(tree(), "slot-rb-land") && find(tree(), "slot-step-s1"), "hidden, with what's left shown");
  assert.ok(textOf(tree()).includes("Runbooks · 6 of 7"), "its skipped tasks counted finished");
  find(tree(), "slot-runbook-show-done").handlers.on_click(null, cx);
  const shown = tree();
  find(shown, "slot-runbook-show-done").handlers.on_click(null, cx);
  assert.ok(textOf(find(shown, "slot-rb-land")).includes("done") && textOf(find(shown, "slot-rb-land-landed")).includes("done"));
  const settle = find(shown, "slot-step-land-landed-settle");
  assert.ok(textOf(settle).includes("skipped"), textOf(settle));
  for (const b of ["done", "skip", "remove"]) assert.ok(!find(shown, `slot-step-land-landed-settle-${b}`), `no ${b} on a task that never runs`);
});

test("one Runbook in a slot more than once is told apart: each by what its agent said it's for, one added without a name by its number", async (t) => {
  const r = hubCalls(t, [step({ change: { use: "land", goal: "Remove the old web page" } }), step({ change: { use: "land", goal: "Fix the login" } }), step({ change: { use: "land" } }), step({ change: { use: "land", goal: 7 } })], { setup: SHIP_COORDINATORS });
  assert.deepEqual(r.results.map((x) => x.code), [0, 0, 0, 2], r.results.map((x) => x.stderr).join("\n"));
  assert.equal(r.results[3].stderr.trim(), "A Runbook's goal is a few words saying what it's for.");
  const { view, cx, theme } = await slotView({ runbook: r.plugins.runbook }, { state: templatesIn(SHIPPED) });
  const row = (id) => textOf(find(view.render(theme), `slot-rb-${id}`));
  assert.ok(row("land").includes("Remove the old web page") && /land · \d of/.test(row("land")), row("land"));
  assert.ok(row("land-2").includes("Fix the login") && /land 2 · \d of/.test(row("land-2")), row("land-2"));
  assert.ok(row("land-3").includes("land 3") && !row("land-3").includes("land 3 ·"), row("land-3"));
  find(view.render(theme), "slot-rb-land-3-remove").handlers.on_click(null, cx);
  assert.match(textOf(find(view.render(theme), "slot-runbook-confirm")), /Remove land 3\?/, "asked by the same name");
});

test("a slot whose Runbook is done draws its Runbooks as done, with no Hold or Approve", async () => {
  const runbook = holding([], { s1: { state: "done", at: "t", by: null } }, [{ id: "s1", kind: "work", text: "Tell the docs slot." }]);
  const { view, theme } = await slotView({ runbook }, { state: templatesIn(LANES) });
  const tree = view.render(theme);
  assert.ok(textOf(tree).includes("Runbooks · done"));
  assert.ok(textOf(tree).includes("All done.") && !find(tree, "slot-step-s1"), "a line instead of an empty section");
  assert.ok(!find(tree, "slot-runbook-hold") && !find(tree, "slot-runbook-release"));
});

test("Add puts a Runbook (once the user says so) or a task after the rest, and its menu is dismissed by Cancel; a Runbook's Edit opens it in the Runbooks popup and its Re-apply, once confirmed, puts it back as it is now", async () => {
  const { view, cx, calls, fake, theme, popup } = await slotView({ runbook: holding(["checks"], {}, [{ id: "s1", kind: "work", text: "Tell the docs slot." }]) }, { state: templatesIn(LANES) });
  const click = (id) => find(view.render(theme), id).handlers.on_click(null, cx);
  click("slot-runbook-add");
  assert.ok(find(view.render(theme), "slot-runbook-add-one") && find(view.render(theme), "slot-runbook-add-change"), "every Runbook offered");
  click("slot-runbook-add-cancel");
  assert.ok(!find(view.render(theme), "slot-runbook-menu"), "Cancel dismisses the menu");
  click("slot-runbook-add");
  click("slot-runbook-add-one");
  assert.ok(textOf(find(view.render(theme), "slot-runbook-confirm")).includes("Add one to this slot?"), "asked first");
  click("slot-runbook-confirm-no");
  assert.ok(!find(view.render(theme), "slot-runbook-confirm"), "Cancel adds nothing");
  click("slot-runbook-add");
  click("slot-runbook-add-one");
  click("slot-runbook-confirm-yes");
  click("slot-runbook-add");
  click("slot-runbook-add-task");
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "slot-task", slot: SLOT, address: null, after: "s1" }, "a task is written in a popup");
  const writing = popup(fake.overlays.at(-1).props);
  assert.ok(textOf(writing.render(cx)).includes(`New task for ${SLOT}`));
  writing.shown.text.set_value("Check the mockup.");
  find(writing.render(cx), "slot-task-save").handlers.on_click(null, cx);
  await settle();
  click("slot-rb-checks-reapply");
  click("slot-runbook-confirm-yes");
  click("slot-rb-checks-edit");
  await settle();
  assert.deepEqual(sentBy(calls), [["runbook", { use: "one" }], ["runbook", { add: { kind: "work", text: "Check the mockup." }, after: "s1" }], ["runbook", { reapply: "checks" }]]);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "runbooks", template: "checks" });
});

test("a slot with no Runbook says so and offers Add, which adds the first", async () => {
  const { view, cx, calls, theme } = await slotView({}, { state: templatesIn(LANES) });
  assert.ok(textOf(view.render(theme)).includes("No tasks yet"));
  find(view.render(theme), "slot-runbook-add").handlers.on_click(null, cx);
  find(view.render(theme), "slot-runbook-add-change").handlers.on_click(null, cx);
  await settle();
  assert.deepEqual(sentBy(calls), [], "nothing added before the user says so");
  find(view.render(theme), "slot-runbook-confirm-yes").handlers.on_click(null, cx);
  await settle();
  assert.deepEqual(sentBy(calls), [["runbook", { use: "change" }]]);
});

test("a task clicked opens in a popup of its own, read whole and edited there for this slot alone, Esc closing only the popup; one dragged by its grip moves within its Runbook", async () => {
  const runbook = holding(["change"], { "change/read": { state: "running", at: "t", by: null } });
  const { view, cx, calls, theme, fake, popup } = await slotView({ runbook }, { state: templatesIn({ ...SHIPPED, ...FLAT }) });
  const tree = () => view.render(theme);
  find(tree(), "slot-step-change-test").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "slot-task", slot: SLOT, address: "change/test", after: null }, "never edited inline");
  assert.ok(!find(tree(), "slot-step-change-test-edit"), "nothing edited in the row");
  const task = popup(fake.overlays.at(-1).props);
  const text = textOf(task.render(cx));
  for (const want of [`${SLOT}: change/test`, "What it says", "Type { for a reference"]) assert.ok(text.includes(want), `${want} in ${text}`);
  assert.equal(task.shown.text.value(), "Write the test your issue's Tests line names. Run only that test, and see it fail without your change.", "its whole text, to edit");
  task.shown.text.set_value("Write two tests.");
  find(task.render(cx), "slot-task-save").handlers.on_click(null, cx);
  await settle();
  assert.equal(fake.closed.length, 1, "saved, it closes");


  const ROW_H = 28;
  const ids = ["read", "plan", "approve", "test", "build", "check", "errors", "land"];
  const pointer = (y) => {
    const r = tree();
    ids.forEach((id, i) => {
      const top = 100 + i * ROW_H;
      find(r, `slot-step-change-${id}`).handlers.on_window_mouse_move?.({ position: { x: 150, y }, local_position: { x: 150, y: y - top }, bounds: { x: 0, y: top, width: 300, height: ROW_H }, pressed_button: "left" }, cx);
    });
  };
  find(tree(), "slot-step-change-land-grip").handlers.on_mouse_down_left(null, cx);
  pointer(100 + 7 * ROW_H + 14);
  pointer(100 + 3 * ROW_H + 14);
  find(tree(), "slot-runbook-tree").handlers.on_window_mouse_up_left({}, cx);
  await settle();
  assert.deepEqual(sentBy(calls).map((c) => c[1]), [{ edit: "change/test", step: { text: "Write two tests." } }, { move: "change/land", after: "change/approve" }], "dragged up onto test: where test was");

  const finished = await slotView({ runbook: holding(["change"], { "change/read": { state: "done", at: "t", by: null, note: "It still holds: the code is as the issue says.", result: "holds" } }) }, { state: templatesIn({ ...SHIPPED, ...FLAT }) });
  const done = finished.popup({ dialog: "slot-task", slot: SLOT, address: "change/read", after: null });
  const read = textOf(done.render(cx));
  for (const want of ["What it said", "It still holds: the code is as the issue says.", "Result", "holds"]) assert.ok(read.includes(want), `${want} in ${read}`);
  assert.ok(!find(done.render(cx), "slot-task-save"), "a finished task is only read");
  let stopped = false;
  done.render(cx).handlers.on_key_down({ key: "escape" }, { ...cx, stop_propagation: () => { stopped = true; } });
  assert.deepEqual([finished.fake.closed.length, stopped], [1, true], "Esc closes the popup and goes no further, never to the agent");
});

test("a task's popup draws a bus type it names as code and a {reference} as a pill, each saying on hover what it is", async () => {
  const runbook = holding(["change"]);
  const catalog = [{ type: "issue", about: "An issue as it stands now. More." }, { type: "changes", about: "What landed in a repo. More." }];
  const v = await slotView({ runbook }, { state: templatesIn({ ...SHIPPED, ...FLAT }), answer: (args) => (args[0] === "catalog" ? catalog : {}) });
  const task = v.popup({ dialog: "slot-task", slot: SLOT, address: "change/read", after: null });
  await v.cx.settle();
  assert.deepEqual(task.shown.text.tokens().map((x) => x.token.id), ["bus:issue", "bus:changes"], "the bus types it names, once the hub's catalog is read");
  task.shown.text.set_value(tokenizedRead("Read {issue} with `issue`."));
  const field = find(task.render(v.cx), "slot-task-text");
  const [ref, bus] = task.shown.text.tokens().map((tok) => field.kids[0].styles.token({ ...tok, selected: false }));
  assert.ok(bus.styles.font_family && !ref.styles.font_family, "code in mono, the reference a pill");
  assert.equal(bus.tooltip, "The bus type issue, which the agent sends: An issue as it stands now.");
  assert.equal(ref.tooltip, "{issue}: the issue it works on, repo#name, filled in as the task is handed out.");
});

test("a Lane handed to a slot of its own shows in the Slot view as where it went, never its tasks, which are that slot's", async () => {
  const templates = {
    lead: { items: [{ id: "split", lanes: [{ id: "part", include: ["part"], to: "slot" }, { id: "here", include: ["part"] }] }] },
    part: { items: [{ id: "do", kind: "work", text: "Do the part." }] },
  };
  const text = async (states) => { const v = await slotView({ runbook: holding(["lead"], states) }, { state: templatesIn(templates) }); return textOf(v.view.render(v.theme)); };
  const before = await text({});
  assert.ok(before.includes("part, for a slot of its own"));
  assert.ok(!before.includes("Do the part.") || before.indexOf("Do the part.") === before.lastIndexOf("Do the part."), "its tasks aren't this slot's: only the Lane kept here lists them");
  assert.ok((await text({ "lead/split/part": { state: "running", waiting: { slot: "demo@t1-part" } } })).includes("part, handed to demo@t1-part"));
  const done = await slotView({ runbook: holding(["lead"], { "lead/split/part": { state: "done" } }) }, { state: templatesIn(templates) });
  assert.ok(!textOf(done.view.render(done.theme)).includes("part, done"), "done: hidden with the finished tasks");
  find(done.view.render(done.theme), "slot-runbook-show-done").handlers.on_click(null, done.cx);
  assert.ok(textOf(done.view.render(done.theme)).includes("part, done"), "shown by the eye");
  find(done.view.render(done.theme), "slot-runbook-show-done").handlers.on_click(null, done.cx);
});

test("a Wait Step closed (the user's Approve, or the watcher once its wait is over) hands the agent its next Step as a message", (t) => {
  const r = hubCalls(t, [user({ use: "change" }), step({ close: true }), step({ close: true }), user({ close: "change/approve" })], { setup: SHIP });
  const told = toAgent(r.sent);
  assert.equal(told.length, 2);
  assert.match(told[1], /^Finished since your last Step:\n- change\/approve \(.*\) finished: the user closed it\nYour current Step, change\/test:/, "what the user finished, then the next Step");
  assert.equal(r.plugins.runbook.states["change/approve"].state, "done");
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

test("the watcher begins what's due once it stood unbegun for 30 seconds, asking again only after a minute; never a held Runbook, a slot Claude refuses or its machine's limit stops, one closed, the Error Watcher's, or one with nothing due", () => {
  const bound = templatesIn({ ...UNBOUND, two: { items: [{ id: "one", kind: "work", text: "One." }, { id: "two", kind: "work", text: "Two." }] } });
  const at = "2026-12-19T10:00:00.000Z";
  const runbook = (states, more = {}) => ({ template: "two", held: false, next: 1, sections: {}, states, ...more });
  const stalled = runbook({ one: { state: "done", at } });
  // What each look asked for: the slot's record, its agent and the rest of State, at each of `times` (seconds).
  const asks = (r, times, { agent = null, ...more } = {}) => {
    const asked = [];
    const watch = watcher(() => {}, (slot) => asked.push(slot));
    return times.map((s) => {
      watch({ state: { ...bound, slots: { "demo@a": r }, agents: agent ? { "demo@a": { machine: "mini", address: "t1", ...agent } } : {}, ...more }, now: Date.parse(at) + s * 1000 });
      return asked.splice(0).length;
    });
  };
  const times = [0, 20, 40, 70, 110];
  const on = (book, more = {}) => ({ machine: "mini", plugins: { runbook: book }, ...more });
  assert.deepEqual(asks(on(stalled), times), [0, 0, 1, 0, 1]);
  assert.deepEqual(asks(on(stalled), times, { agent: { status: "idle" } }), [0, 0, 1, 0, 1]);
  const none = [0, 0, 0, 0, 0];
  const limit = { hubPlugins: { hub: { plugins: { limit: { limits: { mini: { since: 0, said: "You've hit your 5-hour limit", tries: 0, next: Date.parse(at) + 3600_000 } } } } } } };
  assert.deepEqual(asks(on(runbook({ one: { state: "running", at } })), times), none, "begun already");
  assert.deepEqual(asks(on(runbook({ one: { state: "done", at }, two: { state: "done", at } })), times), none, "all done");
  assert.deepEqual(asks(on({ ...stalled, held: true }), times), none, "held");
  assert.deepEqual(asks(on(stalled), times, { agent: { status: "error", said: "You've hit your 5-hour limit" } }), none, "Claude refused its agent");
  assert.deepEqual(asks(on(stalled), times, limit), none, "its machine's account is limited, no agent running");
  assert.deepEqual(asks(on(stalled), times, { agent: { status: "idle" }, ...limit }), none, "its account is limited");
  assert.deepEqual(asks(on(stalled, { closed: at }), times), none, "closed");
  assert.deepEqual(asks(on(stalled), times, { errorWatch: { slot: "demo@a" } }), none, "the Error Watcher's");
  const owed = runbook({ one: { state: "running", at, owed: true } }, { owes: true });
  assert.deepEqual(asks(on(owed), times), [0, 0, 1, 0, 1], "begun, its agent never told");
  assert.deepEqual(asks(on(owed), times, { errorWatch: { slot: "demo@a" } }), [0, 0, 1, 0, 1], "the Error Watcher's too, whose passes tell only what they begin");
  assert.deepEqual(asks(on(owed), times, { agent: { status: "error", said: "You've hit your 5-hour limit" } }), none, "told once Claude answers its agent");
});

test("a Step waiting for the user shows Approve, and is posted as a notice once per time it began", async () => {
  const runbook = waiting("you");
  const { view, theme } = await slotView({ runbook }, { state: templatesIn(WAITS) });
  assert.ok(textOf(find(view.render(theme), "slot-step-you-done")).includes("Approve"));
  const notices = runbookUi.notices(stateWith({ "demo@t1": { plugins: { runbook } } }));
  assert.deepEqual(notices.map((n) => [n.key, n.title]), [["runbook-wait:demo@t1:you:2026-12-19T10:00:00.000Z", "demo@t1 waits for you"]]);
  assert.deepEqual(runbookUi.notices(stateWith({ "demo@t1": { plugins: { runbook: waiting("plan") } } })), [], "a wait on the plan is the plan's own notice");
});

test("a Wait on a document posts a notice once per time it began, opening its task's popup, whose Open reads the document on its page", async () => {
  const docGate = { ...SHIPPED, review: { items: [{ id: "map", kind: "wait", text: "Approve the map", with: { for: "document", document: "runbooks-map" } }] } };
  const runbook = { template: "review", held: false, next: 1, sections: {}, states: { map: { state: "running", at: "2026-12-19T10:00:00.000Z" } } };
  const notices = runbookUi.notices({ ...templatesIn(docGate), issues: {}, slots: { [SLOT]: { plugins: { runbook } } } });
  assert.deepEqual(notices.map((n) => [n.key, n.title, n.action]), [[`runbook-doc:${SLOT}:map:2026-12-19T10:00:00.000Z`, `${SLOT}: runbooks-map waits for your review`, { overlay: { mod: "coordinator", kind: "dialog", width: 720, height: 0.7, props: { dialog: "slot-task", slot: SLOT, address: "map", after: null } } }]]);
  const v = await slotView({ runbook }, { state: templatesIn(docGate), record: { issue: "demo#work" } });
  const task = v.popup(notices[0].action.overlay.props);
  assert.ok(textOf(find(task.render(v.cx), "slot-task-open")).includes("runbooks-map"), "a chip of the document, to approve on its page");
});

test("a Wait for the user naming a document shows Read beside its button, in its row and its popup, so what's decided is readable", async () => {
  const gate = { ...SHIPPED, ask: { items: [{ id: "ok", kind: "wait", text: "Confirm the map", with: { for: "user", label: "Confirm", document: "runbooks-map" } }] } };
  const runbook = { template: "ask", held: false, next: 1, sections: {}, states: { ok: { state: "running", at: "2026-12-19T10:00:00.000Z" } } };
  const v = await slotView({ runbook }, { state: templatesIn(gate), record: { issue: "demo#work" } });
  assert.ok(textOf(find(v.view.render(v.theme), "slot-step-ok-read")).includes("runbooks-map"));
  assert.ok(textOf(find(v.view.render(v.theme), "slot-step-ok-done")).includes("Confirm"));
  const task = v.popup({ dialog: "slot-task", slot: SLOT, address: "ok", after: null });
  assert.ok(textOf(find(task.render(v.cx), "slot-task-read")).includes("runbooks-map"));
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
  assert.deepEqual([r.results[5].code, r.results[5].stderr.trim()], [2, "An event is one of start, created, agent, replaced, lead, error, rescue."]);
  assert.equal(r.results[6].code, 2, "an agent can't change Templates");
  assert.deepEqual([r.results[7].code, r.results[7].stderr.trim()], [2, "There's no Runbook nope."]);
});

test("an event for an issue adds every Runbook bound to it to the slot, for that issue, never one it holds unfinished for it; created's say where it came from, {source}; nothing bound, nothing", async () => {
  const { default: feature } = await import("../mods/coordinator/shared/feature-runbook.js");
  const work = (id) => ({ items: [{ id, kind: "work", text: "Do {issue}, {issue_title}, leash {leash}." }] });
  const state = { ...templatesIn({ ...UNBOUND, b: { on: ["start"], ...work("b") }, a: { on: ["start"], ...work("a") }, c: { on: ["created"], items: [{ id: "c", kind: "work", text: "Do {issue}, from {source}." }, { id: "fb", kind: "work", text: "Thank them.", if: "{source}=feedback" }] } }), issues: { demo: { x: { title: "The x", leash: "free" }, y: { title: "The y" } } }, slots: { [SLOT]: { issue: "demo#y" } } };
  const refuse = (why) => { throw new Error(why); };
  const ctx = { at: "t", by: null, state, slot: SLOT, refuse };
  let runbook = feature.change(feature.empty(), { event: "start", for: "demo#x" }, ctx);
  const goals = () => runbook.sections[""].map((o) => [o.add.id, o.add.include[0], o.add.issue]);
  assert.deepEqual(goals(), [["a", "a", "x"], ["b", "b", "x"]], "every Runbook bound to start, by name, for x");
  runbook = feature.change(runbook, { event: "start", for: "demo#x" }, ctx);
  assert.equal(goals().length, 2, "never one it holds unfinished for that issue");
  assert.throws(() => feature.change(runbook, { event: "created", for: "demo#y" }, ctx), /Say where the issue was created: source feedback or new/);
  runbook = feature.change(runbook, { event: "created", for: "demo#y", source: "new" }, ctx);
  assert.deepEqual(goals().at(-1), ["c", "c", "y"]);
  // A Goal's tasks are filled with its own issue's facts, never the slot's issue now.
  const tree = treeOf(runbook, { ...state, slots: { [SLOT]: { issue: "demo#y", plugins: { runbook } } } }, SLOT);
  assert.equal(tree.items[0].items[0].text, "Do demo#x, The x, leash free.");
  assert.deepEqual(tree.items[2].items.map((x) => [x.text, x.state ?? null]), [["Do demo#y, from new.", null], ["Thank them.", "skipped"]], "{source} fills its tasks and its if");
  assert.throws(() => feature.change(runbook, { event: "agent", for: "demo#x" }, ctx), /An event is lead, or for an issue start, created, error, rescue/);
  assert.equal(feature.change(feature.empty(), { event: "start", for: "demo#x" }, { ...ctx, state: { ...templatesIn(UNBOUND), issues: state.issues, slots: {} } }).template, null, "nothing bound: nothing added");
});

test("a slot made lead has every Runbook bound to lead put next, ahead of what it hasn't finished, never one it holds unfinished", async () => {
  const { default: feature } = await import("../mods/coordinator/shared/feature-runbook.js");
  const state = { ...templatesIn({ ...UNBOUND, lead: { on: ["lead"], items: [{ id: "tasks", kind: "work", text: "Lead {group}." }] }, mine: { items: [{ id: "a", kind: "work", text: "Mine." }] } }), issues: {}, slots: { [SLOT]: {} } };
  const ctx = { at: "t", by: null, state, slot: SLOT, refuse: (why) => { throw new Error(why); } };
  let runbook = feature.change(feature.empty(), { use: "mine" }, ctx);
  runbook = feature.change(runbook, { event: "lead" }, ctx);
  const goals = () => treeOf(runbook, { ...state, slots: { [SLOT]: { plugins: { runbook } } } }, SLOT).items.map((x) => x.address);
  assert.deepEqual(goals(), ["lead", "mine"], "put next");
  runbook = feature.change(runbook, { event: "lead" }, ctx);
  assert.deepEqual(goals(), ["lead", "mine"], "never twice while it's unfinished");
});

test("the watcher adds nothing as a slot's issue changes: Runbooks for an issue are added as a slot takes it on (work.js workOnIssue), never by watching", () => {
  const bound = templatesIn(SHIPPED);
  const asked = [];
  const watch = watcher((s, change) => asked.push([s, change]));
  watch({ state: { ...bound, slots: { "demo@t1": { issue: "demo#x" } } }, now: 0 });
  watch({ state: { ...bound, slots: { "demo@t1": { issue: "demo#y" }, "demo@t2": { issue: "demo#z" } } }, now: 600_000 });
  assert.deepEqual(asked, []);
});

test("a Runbook added for an issue is a Goal named for the issue's title; the Slot view names each Goal, with its Runbook and issue beside it, and its × removes it", async () => {
  const { default: feature } = await import("../mods/coordinator/shared/feature-runbook.js");
  const state = { ...templatesIn(SHIPPED), issues: { demo: { x: { title: "Add the login form", state: "held" } } } };
  const refuse = (why) => { throw new Error(why); };
  const runbook = feature.change(feature.empty(), { use: "change", for: "demo#x" }, { at: "t", by: null, state, slot: SLOT, refuse });
  const { view, cx, calls, theme } = await slotView({ runbook }, { state });
  const row = find(view.render(theme), "slot-rb-change");
  assert.ok(textOf(row).includes("Add the login form") && textOf(row).includes("x · change"), textOf(row));
  find(view.render(theme), "slot-rb-change-remove").handlers.on_click(null, cx);
  assert.match(textOf(find(view.render(theme), "slot-runbook-confirm")), /Remove Add the login form\?.*of its tasks go from this slot/);
  await settle();
  assert.deepEqual(sentBy(calls), [], "asked first");
  find(view.render(theme), "slot-runbook-confirm-yes").handlers.on_click(null, cx);
  await settle();
  assert.deepEqual(sentBy(calls).map((c) => c[1]), [{ remove: "change" }]);
});

test("the watcher puts the Runbook run when an agent starts next in a slot whose agent starts while it watches; never one running as it began, one with that Runbook unfinished, or with nothing bound", () => {
  const bound = templatesIn({ ...UNBOUND, orient: { on: ["agent"], items: [{ id: "look", kind: "work", text: "Look around." }] } });
  const asks = (passes) => {
    const asked = [];
    const watch = watcher((slot, change) => asked.push([slot, change]));
    passes.forEach((p, now) => watch({ state: { ...p.templates ?? bound, slots: p.slots ?? {}, agents: p.agents }, now }));
    return asked;
  };
  const running = { "demo@a": { machine: "mini", address: "t1", status: "working" } };
  assert.deepEqual(asks([{ agents: running }, { agents: running }]), [], "running as watching began");
  assert.deepEqual(asks([{ agents: {} }, { agents: running }]), [["demo@a", { use: "orient", next: true }]]);
  assert.deepEqual(asks([{ agents: running }, { agents: { "demo@a": { ...running["demo@a"], address: "t9" } } }]), [["demo@a", { use: "orient", next: true }]], "a new agent in its place");
  const holding = { "demo@a": { plugins: { runbook: { template: null, sections: { "": [{ add: { id: "orient", include: ["orient"] } }] }, states: {} } } } };
  assert.deepEqual(asks([{ agents: {}, slots: holding }, { agents: running, slots: holding }]), [], "orient not finished yet");
  assert.deepEqual(asks([{ agents: {}, templates: templatesIn(UNBOUND) }, { agents: running, templates: templatesIn(UNBOUND) }]), [], "nothing bound");
});

test("the watcher runs every Runbook bound to an agent starting, and to one replaced, by name", () => {
  const work = (id) => ({ items: [{ id, kind: "work", text: "Do it." }] });
  const templates = templatesIn({ ...UNBOUND, b: { on: ["start"], ...work("b") }, o: { on: ["agent"], ...work("o") }, r: { on: ["replaced"], ...work("r") } });
  const slots = { "demo@f": { issue: "demo#x" } };
  const agents = (address) => ({ "demo@f": { machine: "mini", address, status: "idle" } });
  const asked = [];
  const watch = watcher((slot, change) => asked.push([slot, change]));
  watch({ state: { ...templates, slots, agents: {} }, now: 0 });
  watch({ state: { ...templates, slots, agents: agents("t1") }, now: 1 });
  assert.deepEqual(asked.splice(0), [["demo@f", { use: "o", next: true }]], "a fresh start is no replacement");
  watch({ state: { ...templates, slots, agents: agents("t2") }, now: 2 });
  assert.deepEqual(asked.splice(0), [["demo@f", { use: "o", next: true }], ["demo@f", { use: "r", next: true }]], "a new agent in the old one's place");
});

test("the Runbooks popup offers every event, none from before (handed, taken); binding one to an event leaves the others bound to it", async () => {
  const state = templatesIn({ ...UNBOUND, orient: { on: ["agent"], items: [{ id: "look", kind: "work", text: "Look around." }] }, other: { on: ["start"], items: [{ id: "x", kind: "work", text: "X." }] } });
  const v = await slotView({}, { state });
  const p = v.popup({ dialog: "runbooks" });
  const text = textOf(p.render(v.cx));
  for (const w of ["Runs when an agent starts", "Runs when a slot takes on an issue"]) assert.ok(text.includes(w), w);
  assert.ok(text.indexOf("Runs when an agent starts") < text.indexOf("orient"));
  assert.ok(find(p.render(v.cx), "tpl-on-agent").selected);
  for (const ev of ["created", "replaced"]) assert.ok(find(p.render(v.cx), `tpl-on-${ev}`), ev);
  for (const ev of ["handed", "taken"]) assert.ok(!find(p.render(v.cx), `tpl-on-${ev}`), ev);
  find(p.render(v.cx), "tpl-on-start").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(v.calls.filter((c) => c[0] === "feature").map((c) => JSON.parse(c[4])), [{ bind: "orient", on: ["agent", "start"] }], "other stays bound to start");
});

test("a Runbook a slot uses can be removed: the slot keeps its own copy", (t) => {
  const r = hubCalls(t, [
    templates({ save: "mine", template: { items: [{ id: "go", kind: "work", text: "Go." }] } }),
    user({ use: "mine" }),
    templates({ remove: "mine" }),
    user({}),
  ], { setup: SHIP });
  assert.equal(r.results[2].code, 0, r.results[2].stderr);
  assert.match(r.results[3].stdout, /Go\./, "its task still there");
});

test("a hub's slots' Runbooks are copied into them once as the hub opens its log, so a Runbook's edit after changes none of them", async () => {
  const { apply } = await import("../mods/coordinator/shared/state.js");
  const { resolve, itemAt } = await import("../mods/coordinator/shared/runbook.js");
  const { libraryOf } = await import("../mods/coordinator/shared/feature-templates.js");
  const templates = { one: { items: [{ id: "go", kind: "work", text: "Go." }] } };
  const state = (t) => ({ hubPlugins: { hub: { plugins: { templates: { shipped: t, yours: {} } } } } });
  const runbook = { template: null, held: false, next: 1, sections: { "": [{ add: { id: "one", include: ["one"] }, after: null }] }, states: {} };
  let s = { seq: 0, ...state(templates), slots: { [SLOT]: { plugins: { runbook } } } };
  s = apply(s, { type: "runbooks.copied", seq: 1, at: "t" });
  assert.ok(s.imported.includes("runbooks-copied"));
  const edited = { ...s, ...state({ one: { items: [{ id: "go", kind: "work", text: "Go now." }] } }) };
  assert.equal(itemAt(resolve(edited.slots[SLOT].plugins.runbook, libraryOf(edited)), "one/go").text, "Go.");
  assert.deepEqual(apply(s, { type: "runbooks.copied", seq: 2, at: "t" }).slots, s.slots, "once");
});

test("a repo keeps Runbooks of its own in .coordinator/runbooks on its default branch, read by the hub with its settings; a broken one is named, the rest kept", async (t) => {
  const { scratch, makeHub, makeRepo, coord, node, sh } = await import("./helpers.js");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo", "push");
  coord(home, ["repos", "add", "org/demo"]);
  mkdirSync(`${checkout}/.coordinator/runbooks`, { recursive: true });
  writeFileSync(`${checkout}/.coordinator/runbooks/deploy.json`, JSON.stringify({ on: ["start"], items: [{ id: "ship", kind: "work", text: "Ship {repo}." }] }));
  writeFileSync(`${checkout}/.coordinator/runbooks/bad.json`, JSON.stringify({ items: [{ id: "Bad Id", kind: "work", text: "x" }] }));
  sh(home, "git add .coordinator && git commit -q -m runbooks && git push -q", checkout);
  coord(home, ["repos", "read"]);
  const own = node(home, `const { hubState } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubState().repoOwn["org/demo"]));`);
  assert.deepEqual(Object.keys(own.runbooks), ["deploy"]);
  assert.match(own.runbookErrors[0], /^\.coordinator\/runbooks\/bad\.json: An item's id is lowercase words/);
  assert.deepEqual(own.settings, { land: "push" }, "its settings untouched by a broken Runbook");
  coord(home, ["hub", "settings", "--set", JSON.stringify({ runbooks_repo: "org/demo" })]);
  const hub = () => node(home, `const { hubState } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubState().hub.runbooks_repo ?? null));`);
  assert.equal(hub(), "org/demo", "the Runbooks repo set");
  assert.notEqual(coord(home, ["hub", "settings", "--set", JSON.stringify({ runbooks_repo: "org/nope" })]).code, 0, "only a repo on the hub's list");
});

test("a slot's Runbooks come from its repo's own, then the Runbooks repo the hub names for every slot, then yours, then Coordinator's; each scope's events run in the slots it reaches", async () => {
  const { default: feature } = await import("../mods/coordinator/shared/feature-runbook.js");
  const { libraryOf } = await import("../mods/coordinator/shared/feature-templates.js");
  const { bound } = await import("../mods/coordinator/shared/runbook.js");
  const work = (text, on) => ({ ...(on ? { on } : {}), items: [{ id: "go", kind: "work", text }] });
  const base = templatesIn({ ...SHIPPED, deploy: work("Coordinator's deploy.") });
  base.hubPlugins.hub.plugins.templates.yours = { deploy: work("Your deploy.") };
  const state = { ...base, repos: ["org/demo", "org/team", "org/other"], repoOwn: { "org/demo": { runbooks: { deploy: work("Demo's deploy.", ["start"]) } }, "org/team": { runbooks: { review: work("The team's review.") } } } };
  const refuse = (why) => { throw new Error(why); };
  const text = (s, slot, name) => feature.change(feature.empty(), { use: name }, { at: "t", by: null, state: s, slot, refuse }).copies[name].items[0].text;
  assert.equal(text(state, "demo@t1", "deploy"), "Demo's deploy.");
  assert.equal(text(state, "other@t1", "deploy"), "Your deploy.");
  assert.throws(() => text(state, "other@t1", "review"), /There's no Runbook review/);
  const shared = { ...state, hub: { runbooks_repo: "org/team" } };
  assert.equal(text(shared, "other@t1", "review"), "The team's review.");
  assert.ok(bound(libraryOf(state, "demo@t1"), "start").includes("deploy"));
  assert.ok(!bound(libraryOf(state, "other@t1"), "start").includes("deploy"), "a repo's events reach only its slots");
});

test("the Runbooks popup lists each repo's own Runbooks under it, read-only but for Duplicate, and picks the Runbooks repo for every slot", async () => {
  const state = { ...templatesIn(SHIPPED), repos: ["org/demo", "org/team"], repoOwn: { "org/demo": { runbooks: { deploy: { items: [{ id: "ship", kind: "work", text: "Ship it." }] } }, runbookErrors: [".coordinator/runbooks/bad.json: broken"] } } };
  const v = await slotView({}, { state });
  const p = v.popup({ dialog: "runbooks", template: "org/demo:deploy" });
  const text = textOf(p.render(v.cx));
  assert.ok(text.includes("In demo") && text.includes("Ship it.") && text.includes("Kept in org/demo"), text);
  assert.ok(text.includes(".coordinator/runbooks/bad.json: broken"));
  assert.ok(!find(p.render(v.cx), "tpl-add-step") && !find(p.render(v.cx), "tpl-step-ship-remove") && !find(p.render(v.cx), "tpl-on-start"), "read-only");
  find(p.render(v.cx), "tpl-duplicate").handlers.on_click(null, v.cx);
  find(p.render(v.cx), "runbooks-repo").handlers.on_click(null, v.cx);
  const listed = textOf(find(p.render(v.cx), "runbooks-repo-pick-frame"));
  assert.ok(listed.includes("org") && listed.indexOf("demo") < listed.indexOf("team") && listed.includes("1 Runbook") && listed.includes("no Runbooks"), `by org, those with Runbooks first, each counted: ${listed}`);
  for (const k of ["t", "e", "a"]) find(p.render(v.cx), "runbooks-repo-pick-frame").handlers.on_key_down({ key: k, key_char: k, modifiers: {} }, v.cx);
  assert.ok(!find(p.render(v.cx), "runbooks-repo-pick-org-demo") && find(p.render(v.cx), "runbooks-repo-pick-org-team"), "searched as typed");
  find(p.render(v.cx), "runbooks-repo-pick-frame").handlers.on_key_down({ key: "enter", modifiers: {} }, v.cx);
  await v.cx.settle();
  const sent = v.calls.map((c) => c.join(" "));
  assert.ok(sent.some((c) => c.includes(`feature templates hub --change ${JSON.stringify({ save: "deploy-copy", template: { items: [{ id: "ship", kind: "work", text: "Ship it." }] } })}`)), JSON.stringify(sent));
  assert.ok(sent.some((c) => c.includes(`hub settings --set ${JSON.stringify({ runbooks_repo: "org/team" })}`)), JSON.stringify(sent));
});

test("a finished task in the Slot view shows what it closed with and its result, so the values passed along are seen", async () => {
  const runbook = holding(["checks"], { "checks/both/lint/run": { state: "done", at: "t", by: null, note: "It succeeded: clean.", result: "0 problems\nmore" } });
  const { view, cx, theme } = await slotView({ runbook }, { state: templatesIn(LANES) });
  find(view.render(theme), "slot-runbook-show-done").handlers.on_click(null, cx);
  const row = textOf(find(view.render(theme), "slot-step-checks-both-lint-run"));
  assert.ok(row.includes("It succeeded: clean.") && row.includes("result: 0 problems") && !row.includes("more"), row);
  find(view.render(theme), "slot-runbook-show-done").handlers.on_click(null, cx);
});

test("the Runbooks popup's editor names a Script Step's script from the approved ones and its arguments, and keeps the rest of what a task is given, so an edit never loses it", async () => {
  const state = { ...templatesIn({ ...SHIPPED, ops: { items: [{ id: "go", kind: "script", text: "Deploy.", with: { script: "demo/deploy", args: ["prod", "{ask.result}"] } }, { id: "w", kind: "wait", text: "Wait on b.", with: { for: "step", slot: "demo@b", step: "read" } }] } }),
    repoPlugins: { demo: { plugins: { scripts: { items: [{ name: "deploy", approved: { path: "d.sh", hash: "d".repeat(64), content: "#!/bin/sh\n", description: "Deploys", args: "<env> <tag>", at: "t" } }, { name: "lint", approved: { path: "l.sh", hash: "e".repeat(64), content: "#!/bin/sh\n", description: null, args: null, at: "t" } }] } } } } };
  const v = await slotView({}, { state });
  const p = v.popup({ dialog: "runbooks", template: "ops" });
  find(p.render(v.cx), "tpl-step-go").handlers.on_click(null, v.cx);
  await v.cx.settle();
  const text = textOf(p.render(v.cx));
  assert.ok(text.includes("Arguments") && text.includes("takes <env> <tag>") && text.includes("demo/deploy"), text);
  assert.equal(p.shown.fields.args.value(), "prod {ask.result}");
  assert.deepEqual(p.shown.fields.args.tokens().map((x) => x.token.label), ["ask result"], "a reference is a pill");
  find(p.render(v.cx), "tpl-script").handlers.on_click(null, v.cx);
  assert.ok(textOf(find(p.render(v.cx), "tpl-pick-script-frame")).includes("Deploys"), "each with what it does");
  find(p.render(v.cx), "tpl-pick-script-demo-lint").handlers.on_click(null, v.cx);
  assert.ok(textOf(p.render(v.cx)).includes("demo/lint takes none"));
  p.shown.fields.args.set_value("a  b");
  find(p.render(v.cx), "tpl-step-save").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(JSON.parse(v.calls.at(-1)[4]).op.step.with, { script: "demo/lint", args: ["a", "b"] });
  find(p.render(v.cx), "tpl-step-w").handlers.on_click(null, v.cx);
  assert.ok(find(p.render(v.cx), "tpl-wait-for-step").selected ?? true);
  assert.equal(p.shown.fields.slot.value(), "demo@b");
  assert.equal(p.shown.fields.step.value(), "read");
  find(p.render(v.cx), "tpl-step-save").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(JSON.parse(v.calls.at(-1)[4]).op.step.with, { for: "step", slot: "demo@b", step: "read" }, "kept whole");
});

test("Runbooks always drive a slot's work: Coordinator's change runs as an issue starts and orient as an agent starts, in every repo, unless the repo binds its own", async () => {
  const { libraryOf } = await import("../mods/coordinator/shared/feature-templates.js");
  const { bound } = await import("../mods/coordinator/shared/runbook.js");
  const state = { ...templatesIn(SHIPPED), repos: ["org/demo", "org/other"], repoPlugins: { demo: { plugins: { "repo-runbooks": { runbooks: { mine: { on: ["start"], items: [{ id: "go", kind: "work", text: "Go." }] } } } } } } };
  assert.deepEqual(bound(libraryOf(state, "other@t1"), "start"), ["change"]);
  assert.deepEqual(bound(libraryOf(state, "other@t1"), "agent"), ["orient"]);
  assert.deepEqual(bound(libraryOf(state, "demo@t1"), "start"), ["mine"], "a repo's own replaces it");  const { default: templates } = await import("../mods/coordinator/shared/feature-templates.js");
  const data = state.hubPlugins.hub.plugins.templates;
  const refuse = (why) => { throw new Error(why); };
  assert.throws(() => templates.change(data, { bind: "change", on: [] }, { at: "t", by: null, refuse }), /A Runbook always runs when a slot takes on an issue: bind another to it first/, "never turned off");
  const other = templates.change(data, { save: "mine", template: { on: ["start"], items: [{ id: "go", kind: "work", text: "Go." }] } }, { at: "t", by: null, refuse });
  assert.deepEqual(templates.change(other, { bind: "change", on: [] }, { at: "t", by: null, refuse }).yours.change.on, [], "replaced by another, it can be unbound");
  // Coordinator's own processes, each a Runbook: the Error Watcher's errors and a stuck checkout's rescue always run
  // one; lead only when one is bound.
  assert.deepEqual(["error", "rescue", "lead"].map((ev) => bound(libraryOf(state, "other@t1"), ev)), [["error"], ["rescue"], ["lead"]]);
  assert.throws(() => templates.change(data, { bind: "error", on: [] }, { at: "t", by: null, refuse }), /A Runbook always runs when the Error Watcher opens an issue for an error: bind another to it first/);
  assert.throws(() => templates.change(data, { bind: "rescue", on: [] }, { at: "t", by: null, refuse }), /A Runbook always runs when a stuck main checkout's issue starts: bind another to it first/);
  assert.equal(templates.change(data, { bind: "lead", on: [] }, { at: "t", by: null, refuse }).yours.lead.on.length, 0, "a lead with no lead Runbook is the user's choice");
});

test("a Wait on a document shows Open in the Slot view, which opens the document to approve on its page; it has no Approve or Done of its own", async () => {
  const { default: feature } = await import("../mods/coordinator/shared/feature-runbook.js");
  const state = { ...templatesIn(SHIPPED), issues: { demo: { x: { title: "The work", state: "held", leash: "gated" } } } };
  const refuse = (why) => { throw new Error(why); };
  const made = feature.change(feature.empty(), { use: "plan", for: "demo#x" }, { at: "t", by: null, state: { ...state, slots: { [SLOT]: { issue: "demo#x" } } }, slot: SLOT, refuse });
  const runbook = { ...made, states: { "plan/write": { state: "done", result: "store-design", at: "t", by: SLOT }, "plan/approve": { state: "running", at: "t", by: null } } };
  const { view, cx, theme, fake } = await slotView({ runbook }, { state, record: { issue: "demo#x" } });
  const tree = view.render(theme);
  assert.ok(find(tree, "slot-step-plan-approve-open"), textOf(tree));
  assert.ok(!find(tree, "slot-step-plan-approve-done"), "no Approve or Done here");
  const opened = [];
  const answer = fake.exec;
  fake.exec = (cmd, args, opts) => (cmd === "open" || cmd === "xdg-open" ? (opened.push(args[0]), { code: 0, stdout: "", stderr: "" }) : answer(cmd, args, opts));
  find(tree, "slot-step-plan-approve-open").handlers.on_click(null, cx);
  await until(() => opened.length, "the document opened");
  fake.exec = answer;
  assert.match(opened[0] ?? "", /\/docs\/demo%23x\/store-design\/$/, "the document's own page, where it's approved");
});

test("a Wait on a document is for the issue its Goal was added for, or its slot worked on as it was added by hand, never the slot's issue now: it begins, closes and opens there", async () => {
  const { default: feature } = await import("../mods/coordinator/shared/feature-runbook.js");
  const issues = (approvedOn) => ({ demo: Object.fromEntries(["x", "y"].map((k) => [k, { title: k, state: "held", leash: "gated", plans: ["store-design", "map"].map((target) => ({ name: target, target, approved: approvedOn === k ? { at: "2026-12-19T11:00:00.000Z" } : null })) }])) });
  const refuse = (why) => { throw new Error(why); };
  const base = { ...templatesIn(SHIPPED), issues: issues(null) };
  const onX = { ...base, slots: { [SLOT]: { issue: "demo#x" } } };
  // A Goal for x, and a task added by hand while the slot worked on x.
  let runbook = feature.change(feature.empty(), { use: "plan", for: "demo#x" }, { at: "t", by: null, state: onX, slot: SLOT, refuse });
  runbook = feature.change(runbook, { add: { id: "map", kind: "wait", text: "Approve the map", with: { for: "document", document: "map" } }, after: "plan" }, { at: "t", by: SLOT, state: onX, slot: SLOT, refuse });
  const at = (address) => ({ [address]: { state: "running", at: "2026-12-19T10:00:00.000Z", by: null } });
  const written = { "plan/write": { state: "done", result: "store-design", at: "t", by: SLOT } };
  const goal = { ...runbook, states: { ...written, ...at("plan/approve") } };
  const byHand = { ...runbook, states: { ...written, "plan/approve": { state: "done", at: "t", by: null }, ...at("map") } };
  // The slot works on y now.
  const now = (r, approvedOn) => ({ ...base, issues: issues(approvedOn), slots: { [SLOT]: { issue: "demo#y", plugins: { runbook: r } } } });
  for (const r of [goal, byHand]) assert.deepEqual(waitsOver(now(r, "y")), [], "an approval on the slot's issue now closes neither");
  assert.deepEqual(waitsOver(now(goal, "x")).map(([, a]) => a), ["plan/approve"], "x's approval closes its Goal's Wait");
  assert.deepEqual(waitsOver(now(byHand, "x")).map(([, a]) => a), ["map"], "and the task added while the slot worked on x");
  runbook = { ...runbook, states: { ...written, ...at("plan/approve"), ...at("map") } };
  const { view, cx, theme, fake } = await slotView({ runbook }, { state: base, record: { issue: "demo#y" } });
  const tree = view.render(theme);
  const opened = [];
  const answer = fake.exec;
  fake.exec = (cmd, args, opts) => (cmd === "open" || cmd === "xdg-open" ? (opened.push(args[0]), { code: 0, stdout: "", stderr: "" }) : answer(cmd, args, opts));
  find(tree, "slot-step-plan-approve-open").handlers.on_click(null, cx);
  find(tree, "slot-step-map-open").handlers.on_click(null, cx);
  await until(() => opened.length >= 2, "both documents opened");
  fake.exec = answer;
  assert.deepEqual(opened.map((u) => u.replace(/^.*\/docs\//, "")), ["demo%23x/store-design/", "demo%23x/map/"], "each opened on x");
});

test("a Runbook sets the word on the user's button for a Wait for them: its label (Land on Coordinator's land Runbook), Approve when none; a label that isn't words is refused", async () => {
  const labelled = { ...WAITS, gate: { items: [{ id: "you", kind: "wait", text: "Land t1: Adds it.", with: { for: "user", label: "Land" } }] } };
  const { view, theme } = await slotView({ runbook: waiting("you") }, { state: templatesIn(labelled) });
  assert.equal(textOf(find(view.render(theme), "slot-step-you-done")).trim(), "Land");
  const [notice] = runbookUi.notices({ ...templatesIn(labelled), slots: { "demo@t1": { plugins: { runbook: waiting("you") } } } });
  assert.match(notice.body, /Land it in its Slot view's Runbooks\./);
  assert.deepEqual(SHIPPED.land.items.find((x) => x.id === "approve").with, { for: "user", label: "Land" }, "Coordinator's land Runbook asks to Land");
  const { checkTemplate } = await import("../mods/coordinator/shared/runbook.js");
  assert.throws(() => checkTemplate("gate", { items: [{ id: "you", kind: "wait", text: "t", with: { for: "user", label: 3 } }] }, { strict: true }), /label is the word on the user's button/);
});

test("a document the agent publishes while a Work Step runs is the Step's: noted on it once, by the hub alone, and answered with its link", (t) => {
  const ISSUE = `${SHIP} { const i = await import(mod + "/worker/issues.js"); i.create({ slug: "t1", title: "Do it", repos: ["demo"] }); i.workOn(${JSON.stringify(SLOT)}, "demo#t1"); }`;
  const r = hubCalls(t, [
    user({ use: "change" }),
    ["bus", "doc", { html: "<p>model</p>", name: "model" }],
    ["bus", "doc", { html: "<p>model, again</p>", name: "model" }],
    step({ change: { published: "model" } }),
    ["bus", "docs", {}],
    ["bus", "issue", {}],
  ], { setup: ISSUE });
  const [, published, again, refused, docs, issue] = r.results;
  assert.equal(published.code, 0, published.stderr);
  assert.match(published.stdout, /Published model on demo#t1, version 1: https?:\/\/[^\s]+\/docs\/demo%23t1\/model\/\./);
  assert.equal(again.code, 0, again.stderr);
  assert.notEqual(refused.code, 0, "an agent never notes a document on a Step itself");
  assert.deepEqual(r.plugins.runbook.states["change/read"].docs, ["model"], "noted once, on the Step that ran as it was published");
  assert.match(JSON.parse(docs.stdout)[0].url, /\/docs\/demo%23t1\/model\/$/);
  assert.match(JSON.parse(issue.stdout).docs.find((d) => d.name === "model").url, /\/docs\/demo%23t1\/model\/$/);
});

test("a finished Wait still shows the document it named, Open in its row and its task popup, so each document shows under its Step", async () => {
  const { default: feature } = await import("../mods/coordinator/shared/feature-runbook.js");
  const state = { ...templatesIn(SHIPPED), issues: { demo: { x: { title: "The work", state: "held", leash: "gated" } } } };
  const refuse = (why) => { throw new Error(why); };
  const made = feature.change(feature.empty(), { use: "plan", for: "demo#x" }, { at: "t", by: null, state: { ...state, slots: { [SLOT]: { issue: "demo#x" } } }, slot: SLOT, refuse });
  const runbook = { ...made, states: { "plan/write": { state: "done", result: "model", at: "t", by: SLOT }, "plan/approve": { state: "done", at: "t", by: null } } };
  const { view, cx, theme } = await slotView({ runbook }, { state, record: { issue: "demo#x" } });
  // Finished tasks shown.
  find(view.render(theme), "slot-runbook-show-done").handlers.on_click(null, cx);
  const tree = view.render(theme);
  assert.ok(find(tree, "slot-step-plan-approve-named"), "model on the finished Wait");
  assert.ok(textOf(find(tree, "slot-step-plan-approve-named")).includes("model"));
});

test("a task with documents shows Open for each in the Slot view, while it runs and after, opening it on the hub", async () => {
  const { default: feature } = await import("../mods/coordinator/shared/feature-runbook.js");
  const state = { ...templatesIn(SHIPPED), issues: { demo: { x: { title: "The work", state: "held", leash: "gated" } } } };
  const refuse = (why) => { throw new Error(why); };
  const made = feature.change(feature.empty(), { use: "plan", for: "demo#x" }, { at: "t", by: null, state: { ...state, slots: { [SLOT]: { issue: "demo#x" } } }, slot: SLOT, refuse });
  const runbook = { ...made, states: { "plan/write": { state: "running", docs: ["model", "notes"], at: "t", by: null } } };
  const { view, cx, theme, fake } = await slotView({ runbook }, { state, record: { issue: "demo#x" } });
  const tree = view.render(theme);
  const text = textOf(tree);
  for (const want of ["model", "notes"]) assert.ok(text.includes(want), want);
  // Each a chip: the document's glyph and its name, the one control every document's open is drawn with.
  const { docChip } = await import("../mods/coordinator/ui.js");
  const chip = find(tree, "slot-step-plan-write-doc-0");
  assert.deepEqual(Object.keys(chip.styles ?? {}).sort(), Object.keys(docChip(theme, "x", "model", () => {}).styles ?? {}).sort(), "drawn by docChip");
  assert.ok(JSON.stringify(chip).includes("mods/files/file.svg"), "the document's glyph");
  const opened = [];
  const answer = fake.exec;
  fake.exec = (cmd, args, opts) => (cmd === "open" || cmd === "xdg-open" ? (opened.push(args[0]), { code: 0, stdout: "", stderr: "" }) : answer(cmd, args, opts));
  find(tree, "slot-step-plan-write-doc-0").handlers.on_click(null, cx);
  await until(() => opened.length, "the document opened");
  fake.exec = answer;
  assert.match(opened[0] ?? "", /\/docs\/demo%23x\/model\/$/);
});

test("a task the user moves to another slot leaves the first, unstarted, and is the other's with its text, author and history, told to its agent as any task the user adds; the user's alone", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  makeRepo(home, "other");
  const a = placeOn(home, "demo", "t1");
  const b = placeOn(home, "other", "t2");
  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const sent = []; const methods = { send: (m) => sent.push(m) };
    const run = (slot, args, input, as = null) => runHere(["feature", "runbook", slot, ...args], { input, as, methods });
    const change = (slot, c, as) => run(slot, ["--change", JSON.stringify(c)], undefined, as);
    const move = (body, as) => run(${JSON.stringify(a)}, ["--action", "move"], JSON.stringify(body), as);
    const results = [];
    results.push(await change(${JSON.stringify(a)}, { add: { kind: "work", text: "Keep busy." } }));
    results.push(await change(${JSON.stringify(a)}, { add: { kind: "work", text: "Write the migration." } }, ${JSON.stringify(a)}));
    results.push(await change(${JSON.stringify(a)}, { add: { kind: "work", text: "Show group name." } }));
    results.push(await change(${JSON.stringify(a)}, { edit: "s3", step: { text: "Show the group name." } }));
    const before = sent.length;
    results.push(await move({ address: "s3", to: ${JSON.stringify(b)} }));
    results.push(await move({ address: "s1", to: ${JSON.stringify(b)} }));
    results.push(await move({ address: "s2", to: ${JSON.stringify(b)} }, ${JSON.stringify(a)}));
    results.push(await move({ address: "s2", to: ${JSON.stringify(a)} }));
    results.push(await move({ address: "s2", to: "other@nowhere" }));
    results.push(await move({ address: "s2", to: ${JSON.stringify(b)} }));
    const state = hubLog().state();
    console.log(JSON.stringify({ results, sent: sent.slice(before), a: state.slots[${JSON.stringify(a)}].plugins?.runbook, b: state.slots[${JSON.stringify(b)}].plugins?.runbook }));`);
  const [, , , , moved, running, asAgent, same, nowhere, agents] = r.results;
  assert.equal(moved.code, 0, moved.stderr);
  const flat = (runbook) => runbook.sections[""].filter((o) => o.add).map((o) => o.add.id).filter((id) => !runbook.sections[""].some((o) => o.remove === id));
  assert.deepEqual(flat(r.a), ["s1"], "both gone from the first slot");
  const ops = r.b.sections[""];
  assert.equal(ops.length, 2);
  const [first, second] = ops;
  assert.equal(first.add.text, "Show the group name.", "its text as the user last edited it");
  assert.equal(first.by, null, "the user's, as they added it");
  assert.equal(first.moved.from, a, "where it came from");
  assert.equal(first.moved.address, "s3");
  assert.equal(first.moved.added, r.a.sections[""].find((o) => o.add?.id === "s3").at, "when it was added there");
  assert.deepEqual(first.moved.edits.map((e) => e.step.text), ["Show the group name."], "its edits there");
  assert.equal(agents.code, 0, agents.stderr);
  assert.equal(second.add.text, "Write the migration.");
  assert.equal(second.add.by, a, "an agent's task stays its agent's");
  assert.deepEqual(r.sent.filter((m) => m.to === b).map((m) => m.message.split("\n").slice(0, 2).join("\n")), ["Your current Step, s1:\nShow the group name.", "Added to your Runbook: s2, Write the migration. It waits behind your current Step, s1."], "told to its agent as any task the user adds: handed as its Step when it's between tasks, else that it waits");
  assert.equal(r.sent.filter((m) => m.to === a).length, 0, "the first slot's agent is busy on another task: nothing to tell");
  assert.deepEqual([running.code, running.stderr.trim()], [2, "s1 has started, so it can't be moved to another slot."]);
  assert.match(asAgent.stderr, /Only the user can run runbook's move\./);
  assert.match(same.stderr, /s2 is in demo@t1 already\./);
  assert.match(nowhere.stderr, /other@nowhere isn't a slot the hub has\./);
});

test("a task's popup moves an unstarted task to another slot the user picks, closing once moved; a started one has no Move to", async () => {
  const runbook = holding(["change"], { "change/read": { state: "running", at: "t", by: null } });
  const others = { "other@t2": { machine: "mini", properties: [], badges: [], plugins: {} }, "third@t3": { machine: "mini", properties: [], badges: [], plugins: {} } };
  const { cx, calls, fake, popup } = await slotView({ runbook }, { state: { ...templatesIn({ ...SHIPPED, ...FLAT }), slots: others } });
  const task = popup({ dialog: "slot-task", slot: SLOT, address: "change/test", after: null });
  assert.ok(!find(task.render(cx), "slot-task-to-other@t2"), "its slots listed only once Move to is clicked");
  find(task.render(cx), "slot-task-move").handlers.on_click(null, cx);
  const listed = textOf(task.render(cx));
  assert.ok(listed.includes("other@t2") && listed.includes("third@t3"), listed);
  assert.ok(!find(task.render(cx), `slot-task-to-${SLOT}`), "never the slot it's in");
  find(task.render(cx), "slot-task-to-other@t2").handlers.on_click(null, cx);
  await settle();
  const moved = calls.find((c) => c.join(" ").includes("--action move"));
  assert.deepEqual(moved.slice(0, 5), ["feature", "runbook", SLOT, "--action", "move"]);
  assert.deepEqual(JSON.parse(moved.input), { address: "change/test", to: "other@t2" });
  assert.equal(fake.closed.length, 1, "moved, it closes");
  const running = popup({ dialog: "slot-task", slot: SLOT, address: "change/read", after: null });
  assert.ok(!find(running.render(cx), "slot-task-move"), "a started task stays");
});
