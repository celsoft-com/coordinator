// What a slot waits for the user on can always be decided: its buttons in sight in the task's popup however long its
// text is, and all of them in its Slot view row however narrow the panel, whatever the slot's agent is doing. Laid out
// by real Chrome (layout.js), skipped where it isn't installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { find } from "gpui-kit";
import { slotView, SLOT } from "./feature-helpers.js";
import { chrome, chromePath } from "./chrome.js";
import { laidOut } from "./layout.js";
import runbookUi from "../mods/coordinator/feature-runbook.js";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";

const skip = chromePath() ? false : "Chrome isn't installed";
const PARAGRAPHS = Array.from({ length: 9 }, (_, n) => `${n + 1}. ${"The kit's next version changes how a nested list folds, and every app that takes it follows. ".repeat(2)}`.trim());
const LONG = PARAGRAPHS.join("\n\n");
const DOC = "service-dark-change";
const CHOICES = ["Publish it", "Don't publish it"];
const ASKED = { id: "ok", kind: "wait", text: LONG, with: { for: "answer", choices: CHOICES, document: DOC } };

const waitingOn = (step, state = {}) => ({ template: null, held: false, next: 1, sections: { "": [{ add: step, after: null, by: SLOT, at: "t" }] }, states: { [step.id]: { state: "running", at: "t1", by: null, ...state } } });
const STATE = {
  hubPlugins: { hub: { plugins: { templates: { shipped: SHIPPED, yours: {} } } } },
  docs: { demo: { work: { [DOC]: { versions: [{ n: 1, at: "t", plan: true }] } } } },
  repoPlugins: { demo: { plugins: { scripts: { next: 1, items: [{ name: "report", proposed: { path: "report.sh", content: "#!/bin/sh\necho hi\n", hash: "1".repeat(64), description: "Reports.", args: null, by: SLOT, at: "t" } }] } } } },
};
const drawn = (step, { state = {}, record = {}, running = {} } = {}) => slotView({ runbook: waitingOn(step, running) }, { state: { ...STATE, ...state }, record: { issue: "demo#work", ...record } });
const closes = (calls) => calls.filter((c) => c[0] === "feature").map((c) => JSON.parse(c[4]));

// Herdr's window heights, from as small as it's used to a full screen, and a side panel's widths.
const WINDOWS = [500, 640, 900];
const PANELS = [260, 320, 420];

async function browser(t) {
  const page = await chrome();
  t.after(() => page.close());
  return page;
}

test("a question of nine paragraphs with two choices and a document: every button in sight in its popup, opened from its row, its notice or the slot's dot, at small windows, its text and the answer's field scrolled to", { skip }, async (t) => {
  const page = await browser(t);
  assert.ok(LONG.length > 1600, "as long as the one the user couldn't answer");
  const v = await drawn(ASKED);
  find(v.view.render(v.theme), "slot-step-ok-answer").handlers.on_click(null, v.cx);
  const state = { ...STATE, issues: {}, slots: { [SLOT]: { issue: "demo#work", plugins: { runbook: waitingOn(ASKED) } } } };
  const ways = { row: v.fake.overlays.at(-1), notice: runbookUi.notices(state)[0].action.overlay, dot: runbookUi.waiting(state)[SLOT][0].overlay };
  for (const [way, overlay] of Object.entries(ways))
    for (const window of WINDOWS) {
      const { sees } = await laidOut(page, v.popup(overlay.props).render(v.theme), { width: overlay.width, height: overlay.height * window });
      for (const id of ["read", "choice-0", "choice-1", "answer", "cancel"]) assert.ok(await sees(`slot-task-${id}`), `${id} in sight from the ${way}, the window ${window} high`);
      assert.ok(await sees("slot-task-words", true), `their own words can be written from the ${way}, the window ${window} high`);
    }
});

test("a task's popup keeps its buttons in sight whatever it holds: a long note and result, and every slot it can move to", { skip }, async (t) => {
  const page = await browser(t);
  const size = { width: 720, height: 0.7 * WINDOWS[0] };
  const props = { dialog: "slot-task", slot: SLOT, address: "ok", after: null };
  const done = await drawn(ASKED, { running: { state: "done", note: LONG, result: LONG } });
  assert.ok(await (await laidOut(page, done.popup(props).render(done.theme), size)).sees("slot-task-cancel"), "Close, under a finished one");

  const others = Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`demo@other-${n}`, { machine: "mini", properties: [], badges: [], plugins: {} }]));
  const v = await drawn({ id: "ok", kind: "work", text: LONG }, { state: { slots: others }, running: { state: undefined } });
  const popup = v.popup(props);
  find(popup.render(v.theme), "slot-task-move").handlers.on_click(null, v.cx);
  const { sees } = await laidOut(page, popup.render(v.theme), size);
  for (const id of ["slot-task-move", "slot-task-save", "slot-task-cancel"]) assert.ok(await sees(id), `${id} in sight`);
  assert.ok(await sees("slot-task-to-demo@other-9", true), "a slot far down the list is scrolled to");
});

test("each kind of Wait has every button of its row reachable in a narrow panel: a question, Land, a plan's approval and a script's review", { skip }, async (t) => {
  const page = await browser(t);
  const kinds = {
    question: [ASKED, ["read", "choice-0", "choice-1", "answer"]],
    land: [{ id: "ok", kind: "wait", text: LONG, with: { for: "user", label: "Land", document: DOC } }, ["read", "changes", "done"]],
    plan: [{ id: "ok", kind: "wait", text: LONG, with: { for: "document", document: DOC } }, ["open", "changes"]],
    script: [{ id: "ok", kind: "wait", text: LONG, with: { for: "script", script: "demo/report", args: [] } }, ["review"]],
  };
  for (const [kind, [step, ids]] of Object.entries(kinds)) {
    const v = await drawn(step);
    for (const width of PANELS) {
      const { sees } = await laidOut(page, v.view.render(v.theme), { width, height: 600 });
      for (const id of ids) assert.ok(await sees(`slot-step-ok-${id}`, true), `${kind}: ${id} in a panel ${width} wide`);
    }
  }
});

test("asking for a plan's changes keeps Send in sight in a small window", { skip }, async (t) => {
  const page = await browser(t);
  const v = await drawn({ id: "ok", kind: "wait", text: "Approve it.", with: { for: "document", document: DOC } });
  find(v.view.render(v.theme), "slot-step-ok-changes").handlers.on_click(null, v.cx);
  const { props, width, height } = v.fake.overlays.at(-1);
  const { sees } = await laidOut(page, v.popup(props).render(v.theme), { width, height: height * WINDOWS[0] });
  for (const id of ["plan-feedback-cancel", "plan-feedback-send"]) assert.ok(await sees(id), `${id} in sight`);
  assert.ok(await sees("plan-feedback-text", true), "the field scrolled to");
});

test("a question stays answerable whatever the slot's agent does: working, resting, blocked, none, rested by the hub, replaced by another, or its start failed", { skip }, async (t) => {
  const page = await browser(t);
  const agent = (status, address = "mini/t2") => ({ state: { agents: { [SLOT]: { machine: "mini", address, status, turn: 4 } } } });
  const agents = {
    working: agent("working"), idle: agent("idle"), done: agent("done"), blocked: agent("blocked"), none: {},
    rested: { record: { rested: { at: "t" } } }, replaced: agent("working", "mini/t9"), failed: { record: { failed: { machine: "mini", why: "it ended", at: "t" } } },
  };
  for (const [doing, extra] of Object.entries(agents)) {
    const v = await drawn(ASKED, extra);
    const row = await laidOut(page, v.view.render(v.theme), { width: PANELS[0], height: 600 });
    for (const id of ["choice-0", "choice-1", "answer"]) assert.ok(await row.sees(`slot-step-ok-${id}`, true), `${id} in the row, its agent ${doing}`);
    const popup = v.popup({ dialog: "slot-task", slot: SLOT, address: "ok", after: null });
    const { sees } = await laidOut(page, popup.render(v.theme), { width: 720, height: 0.7 * WINDOWS[0] });
    for (const id of ["choice-0", "choice-1", "answer"]) assert.ok(await sees(`slot-task-${id}`), `${id} in the popup, its agent ${doing}`);
    find(popup.render(v.theme), "slot-task-choice-1").handlers.on_click(null, v.cx);
    await v.cx.settle();
    assert.deepEqual(closes(v.calls), [{ close: "ok", result: CHOICES[1] }], `answered, its agent ${doing}`);
  }
});
