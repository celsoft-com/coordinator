// When the panel tells the user a slot's stage moved on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { MOD } from "./helpers.js";

const { stageNotices } = await import(join(MOD, "notices.js"));
const at = (stage) => [{ address: "t1", pane: "p1", slot: "demo@fix", stage }];

test("nothing for what a stage was when first seen", () => {
  assert.deepEqual(stageNotices({}, at("pr")).notes, []);
});

test("a PR opening and work landing are told, with a click to the agent", () => {
  let r = stageNotices({}, at("building"));
  r = stageNotices(r.next, at("pr"));
  assert.deepEqual(r.notes, [{ title: "demo@fix: PR open", level: "info", action: { name: "pane.focus", args: { pane: "p1" } } }]);
  r = stageNotices(r.next, at("landed"));
  assert.equal(r.notes[0].title, "demo@fix landed");
  assert.equal(r.notes[0].level, "success");
});

test("other moves, and staying put, aren't told", () => {
  const r = stageNotices({ t1: "planning" }, at("building"));
  assert.deepEqual(r.notes, []);
  assert.deepEqual(stageNotices({ t1: "pr" }, at("pr")).notes, []);
});

const { newForUser, lastSeenTimes } = await import(join(MOD, "hub-messages.js"));
const inbox = (slot, at, unread = 1) => ({ [slot]: { unread, last: { at, message: "hi" } } });

test("the user's messages in the hub's inbox: none told when all are seen, then each newer one, also from a slot new since", () => {
  const seen = lastSeenTimes(inbox("a@t", "1"));
  assert.deepEqual(seen, { "a@t": "1" });
  assert.deepEqual(newForUser(seen, inbox("a@t", "1")), []);
  assert.deepEqual(newForUser(seen, inbox("a@t", "2")), [{ slot: "a@t", message: { at: "2", message: "hi" } }]);
  assert.equal(newForUser(seen, { ...inbox("a@t", "1"), ...inbox("b@t", "1") })[0].slot, "b@t");
  assert.deepEqual(newForUser(seen, inbox("a@t", "2", 0)), [], "already seen elsewhere");
});
