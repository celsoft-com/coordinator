// Questions (shared/feature-questions.js, feature-questions.js): an agent's question to the user, a Wait of the
// Feature's own kind in its slot's Runbook, answered by the user with one of its choices or in their own words, the
// answer the task's result, told to the slot's agent whole, or kept for its next one when none runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { hubCalls, slotView, SLOT } from "./feature-helpers.js";
import runbookUi from "../mods/coordinator/feature-runbook.js";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";

const step = (body) => ["bus", "step", body];
const user = (change) => ["here", ["feature", "runbook", SLOT, "--change", JSON.stringify(change)]];
const ok = (r) => assert.equal(r.code, 0, r.stderr || r.error);
const said = (r) => r.stderr || r.error || "";
const work = (id, text) => step({ change: { add: { id, kind: "work", text } } });
const question = (id, text, choices) => ({ id, kind: "wait", text, with: { for: "answer", ...(choices ? { choices } : {}) } });
const STORES = question("store", "Which store should it use?", ["SQLite", "Plain files"]);
const NAME = question("name", "What should the page be called?");

test("an agent's question starts beside the task it's on; the user's answer, a choice or their own words, closes it as its result, told to the slot whole and kept for its next agent when none runs", (t) => {
  const words = "The ledger,\nnever the book: the team calls it that already.";
  const r = hubCalls(t, [
    work("build", "Build it."),
    step({ change: { add: STORES, now: true } }),
    step({ change: { add: NAME, now: true } }),
    step({}),
    user({ close: "store" }),
    user({ close: "store", result: "  " }),
    step({ change: { close: "store", result: "SQLite" } }),
    user({ close: "store", result: "SQLite" }),
    user({ close: "name", result: words }),
    work("after", "Use {store.result}."),
    step({ close: true }),
  ], { mail: true });
  const [first, asked, askedToo, now, empty, blank, own, chose, wrote, , next] = r.results;
  for (const x of [first, asked, askedToo, now, chose, wrote, next]) ok(x);
  assert.match(now.stdout, /^Your current Step, build:/, "asking holds nothing up");
  for (const x of [empty, blank]) assert.match(said(x), /answer/i, "never closed with no answer");
  assert.notEqual(own.code, 0, "the agent never answers its own question");
  const { states } = r.plugins.runbook;
  assert.deepEqual([states.store.state, states.store.result, states.store.by], ["done", "SQLite", null]);
  assert.deepEqual([states.name.state, states.name.result], ["done", words]);
  const told = r.sent.filter((m) => m.to === SLOT).map((m) => m.message);
  assert.ok(told.some((m) => m.includes("Which store should it use?") && m.includes("SQLite")), "the choice, with its question");
  assert.ok(told.some((m) => m.includes(words)), "the words, whole");
  for (const want of ["SQLite", words]) assert.ok(r.kept[SLOT].includes(want), "kept for the slot's next agent, none running");
  assert.match(next.stdout, /Your current Step, after:\nUse SQLite\./, "named by a later task");
});

test("a question put in the Runbook's order holds what follows until it's answered, in words even when it has choices; the agent takes one back, saying why; one that isn't well formed is refused", (t) => {
  const r = hubCalls(t, [
    work("build", "Build it."),
    step({ change: { add: STORES } }),
    work("after", "Use {store.result}."),
    step({ close: true }),
    user({ close: "store", result: "Neither: Postgres." }),
    step({ change: { add: NAME, now: true } }),
    step({ change: { skip: "name", why: "the issue says it" } }),
    ...[[], ["Only one", ""], "SQLite"].map((choices) => step({ change: { add: { ...question("bad", "Which?"), with: { for: "answer", choices } } } })),
  ], { mail: true });
  const [, , , waits, answered, asked, back, ...bad] = r.results;
  for (const x of [waits, answered, asked, back]) ok(x);
  assert.match(waits.stdout, /Nothing in your Runbook is yours to do now[^]*Which store should it use\?[^]*waits for the user to answer/);
  const { states } = r.plugins.runbook;
  assert.equal(states.after.state, "running", "handed over once it's answered");
  assert.ok(r.sent.some((m) => m.to === SLOT && m.message.includes("Neither: Postgres.") && m.message.includes("Your current Step, after:\nUse Neither: Postgres..")));
  assert.deepEqual([states.name.state, states.name.why], ["skipped", "the issue says it"]);
  for (const x of bad) assert.match(said(x), /for: "answer"/, "refused, naming the form");
});

const asking = (items) => ({ template: null, held: false, next: 1, sections: { "": items.map((add, i) => ({ add, after: items[i - 1]?.id ?? null, by: SLOT, at: "t" })) }, states: Object.fromEntries(items.map((x) => [x.id, { state: "running", at: "t1", by: null }])) });
const shipped = { hubPlugins: { hub: { plugins: { templates: { shipped: SHIPPED, yours: {} } } } } };
const closes = (calls) => calls.filter((c) => c[0] === "feature").map((c) => [c[1], JSON.parse(c[4])]);

test("a question is answered in its row, a button per choice, and in its task's popup, a choice or the user's own words; its notice and its slot's dot open that popup", async () => {
  const runbook = asking([STORES, NAME]);
  const v = await slotView({ runbook }, { state: shipped });
  const row = (id) => find(v.view.render(v.theme), `slot-step-store${id}`);
  assert.ok(textOf(row("")).includes("Which store should it use?"));
  assert.ok(textOf(row("-choice-0")).includes("SQLite") && textOf(row("-choice-1")).includes("Plain files"));
  assert.ok(!row("-done"), "no Done, which would answer nothing");
  row("-choice-1").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(closes(v.calls), [["runbook", { close: "store", result: "Plain files" }]], "answered from its row");

  row("-answer").handlers.on_click(null, v.cx);
  assert.deepEqual(v.fake.overlays.at(-1).props, { dialog: "slot-task", slot: SLOT, address: "store", after: null }, "Answer opens the task's popup");
  const task = v.popup(v.fake.overlays.at(-1).props);
  assert.ok(textOf(find(task.render(v.cx), "slot-task-choice-0")).includes("SQLite"));
  find(task.render(v.cx), "slot-task-choice-0").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(closes(v.calls).at(-1), ["runbook", { close: "store", result: "SQLite" }]);

  const open = v.popup({ dialog: "slot-task", slot: SLOT, address: "name", after: null });
  find(open.render(v.cx), "slot-task-answer").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.equal(closes(v.calls).length, 2, "nothing said, nothing sent");
  assert.ok(textOf(open.render(v.cx)).includes("Write your answer first"), "and says so");
  assert.ok(!find(open.render(v.cx), "slot-task-save"), "a question is answered there, never edited");
  open.shown.fields.words.set_value("The ledger,\nnot the book.");
  find(open.render(v.cx), "slot-task-answer").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(closes(v.calls).at(-1), ["runbook", { close: "name", result: "The ledger,\nnot the book." }]);
  assert.equal(v.fake.closed.length, 1, "answered, the popup closes");

  const state = { ...shipped, issues: {}, slots: { [SLOT]: { plugins: { runbook } } } };
  const notices = runbookUi.notices(state);
  assert.equal(notices.length, 2, "each asked once");
  assert.ok(notices[0].body.includes("Which store should it use?"));
  assert.equal(notices[0].action.overlay.props.address, "store");
  const [first] = runbookUi.waiting(state)[SLOT];
  assert.equal(first.what, "answer its question");
  assert.equal(first.overlay.props.address, "store");
});

test("choices too long for the row are in the popup alone, whole; a question's document is a chip in both, and an answered one is read with its answer", async () => {
  const long = ["Keep every version and prune by hand", "Keep the last ten and drop the rest"];
  const asked = { ...question("keep", "How many versions should it keep?", long), with: { for: "answer", choices: long, document: "versions" } };
  const runbook = asking([asked]);
  const v = await slotView({ runbook }, { state: shipped, record: { issue: "demo#work" } });
  const row = (id) => find(v.view.render(v.theme), `slot-step-keep${id}`);
  assert.ok(!row("-choice-0") && row("-answer"), "Answer alone beside a question");
  assert.ok(textOf(row("-read")).includes("versions"));
  const props = { dialog: "slot-task", slot: SLOT, address: "keep", after: null };
  const task = v.popup(props);
  long.forEach((choice, n) => assert.equal(textOf(find(task.render(v.cx), `slot-task-choice-${n}`)), choice));
  assert.ok(textOf(find(task.render(v.cx), "slot-task-read")).includes("versions"));

  const done = await slotView({ runbook: { ...runbook, states: { keep: { state: "done", at: "t2", by: null, result: long[1] } } } }, { state: shipped });
  const read = done.popup(props);
  assert.ok(textOf(read.render(done.cx)).includes(long[1]), "its answer kept");
  assert.ok(!find(read.render(done.cx), "slot-task-answer") && !find(read.render(done.cx), "slot-task-words"), "nothing more to answer");
});

test("agents are told the one way to ask: a question in the Runbook, a message only tells; Claude's own prompt is off, and a shipped skill used on the bus asks there too", async () => {
  const { brief } = await import("../mods/coordinator/shared/shared.js");
  const { AFTER_DONE } = await import("../mods/coordinator/shared/feature-runbook.js");
  const { TYPES } = await import("../mods/coordinator/hub/bus.js");
  const { readFileSync, globSync } = await import("node:fs");
  const told = brief("demo", "t1");
  assert.match(told, /A message to the user only tells them something/);
  assert.match(told, /Asking the user: a question for the user is a task in your Runbook, never a message or a prompt/);
  assert.ok(!/ask with your AskUserQuestion tool/.test(told));
  assert.match(TYPES.step.about, /for: "answer", choices\?/);
  assert.match(AFTER_DONE, /a question they answer/);
  assert.match(TYPES.message.about, /only tells/);
  const root = new URL("../../skills", import.meta.url).pathname;
  const asks = globSync(`${root}/{default,extra}/skills/*/SKILL.md`).map((f) => [f, readFileSync(f, "utf8")]).filter(([f, s]) => s.includes("AskUserQuestion") && !f.includes("/plan/"));
  assert.ok(asks.length, "skills that ask off the bus still do");
  asks.push(...["extra/skills/questions", "default/skills/plan"].map((d) => [d, readFileSync(`${root}/${d}/SKILL.md`, "utf8")]));
  for (const [f, s] of asks) assert.match(s, /question in your Runbook/, `${f} says where to ask on the bus`);
});
