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

const { fake } = await import("herdr");
const { post, notices, markRead, markAllRead, age, NOTICES } = await import(join(MOD, "notices.js"));
const { readdirSync, readFileSync } = await import("node:fs");

test("no file of the mod pops up a notification: Herdr's notify is never imported", () => {
  const files = readdirSync(MOD).filter((f) => f.endsWith(".js"));
  const popping = files.filter((f) => /import \{[^}]*\bnotify\b[^}]*\} from "herdr"/.test(readFileSync(join(MOD, f), "utf8")));
  assert.deepEqual(popping, []);
});

test("notices are kept newest first, each its own time, the oldest dropped past 100; marking read clears them", () => {
  fake.shared = {};
  for (let n = 0; n < 102; n++) post({ title: `n${n}`, body: n % 2 ? "odd" : "" });
  const list = notices();
  assert.equal(list.length, 100);
  assert.equal(list[0].title, "n101");
  assert.equal(list.at(-1).title, "n2");
  assert.deepEqual(list[0], { at: list[0].at, title: "n101", body: "odd", level: "info" });
  assert.ok(list.every((n, i) => i === 0 || n.at < list[i - 1].at), "each its own time, even in one millisecond");
  markRead(list[1].at);
  assert.deepEqual(notices().slice(0, 2).map((n) => n.title), ["n101", "n99"]);
  const before = fake.shared[NOTICES];
  markRead(12345);
  assert.equal(fake.shared[NOTICES], before, "nothing written for one already gone");
  markAllRead();
  assert.deepEqual(notices(), []);
});

test("a notice's age, as the list shows it", () => {
  const now = 10 * 86400000;
  assert.deepEqual([now - 1000, now - 5 * 60000, now - 3 * 3600000, now - 2 * 86400000].map((at) => age(at, now)), ["now", "5m", "3h", "2d"]);
});
