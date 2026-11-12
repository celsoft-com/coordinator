// The throttle's rules: readings, levels that rise and fall steadily, and what it does at each.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { MOD } from "./helpers.js";

const t = await import(join(MOD, "throttle.js"));
const GB = 1024 ** 3;
const at = (available, swap = 0) => ({ total: 16 * GB, available: available * GB, swap: swap * GB });

test("a sample reads ok, soft or hard by available memory or swap", () => {
  assert.equal(t.reading(at(8)), "ok");
  assert.equal(t.reading(at(2)), "soft");
  assert.equal(t.reading(at(8, 9)), "soft");
  assert.equal(t.reading(at(0.5)), "hard");
  assert.equal(t.reading(at(8, 13)), "hard");
});

test("a level rises after two readings in a row, and falls only after a minute below", () => {
  let s = t.level({}, "soft", 0);
  assert.equal(s.level, "ok", "one reading isn't enough");
  s = t.level(s, "soft", 5000);
  assert.equal(s.level, "soft");
  s = t.level(s, "ok", 10000);
  assert.equal(s.level, "soft", "just below");
  s = t.level(s, "ok", 69999);
  assert.equal(s.level, "soft");
  s = t.level(s, "ok", 70000);
  assert.equal(s.level, "ok");
});

const agents = [
  { slot: "a@t", address: "t1", status: "idle", idleSince: 100, memory: 1 },
  { slot: "b@t", address: "t2", status: "idle", idleSince: 50, memory: 1 },
  { slot: "c@t", address: "t3", status: "working", memory: 5 },
  { slot: "d@t", address: "t4", status: "working", memory: 9 },
  { slot: "e@t", address: "t5", status: "blocked", memory: 9 },
];

test("short: the longest idle agent is closed first, never one that needs the user; one action per pace", () => {
  assert.deepEqual(t.plan({ level: "soft" }, agents, 100000), { act: "close", slot: "b@t", address: "t2", why: "idle" });
  assert.equal(t.plan({ level: "soft", last: 90000 }, agents, 100000).act, "none");
  assert.equal(t.plan({ level: "soft" }, agents.filter((a) => a.status !== "idle"), 100000).act, "none", "working and blocked agents stay at soft");
});

test("nearly out: once nothing is idle, the biggest working agent is asked, then closed if it hasn't stopped in time", () => {
  const busy = agents.filter((a) => a.status !== "idle");
  assert.deepEqual(t.plan({ level: "hard" }, busy, 100000), { act: "ask", slot: "d@t", address: "t4" });
  const asked = { "d@t": { at: 100000, address: "t4" } };
  assert.deepEqual(t.plan({ level: "hard", asked, last: 100000 }, busy, 140000), { act: "ask", slot: "c@t", address: "t3" });
  assert.deepEqual(t.plan({ level: "hard", asked, last: 140000 }, busy, 100000 + t.PAUSE_MS), { act: "force", slot: "d@t", address: "t4" });
});

test("easing off: paused agents come back first, one a minute; closed ones and held starts only once it's clear", () => {
  const away = [{ slot: "x@t", why: "idle", at: 1 }, { slot: "y@t", why: "paused", at: 2 }, { slot: "z@t", why: "held", at: 3 }];
  assert.deepEqual(t.plan({ level: "soft", away }, [], 100000), { act: "return", slot: "y@t" });
  assert.equal(t.plan({ level: "soft", away: away.filter((a) => a.why !== "paused") }, [], 100000).act, "none", "not while short");
  assert.deepEqual(t.plan({ level: "ok", away: away.filter((a) => a.why !== "paused") }, [], 100000), { act: "return", slot: "x@t" });
  assert.equal(t.plan({ level: "ok", away, lastReturn: 90000 }, [], 100000).act, "none", "one a minute");
  assert.equal(t.plan({ level: "hard", away }, [], 100000).act, "none");
});

test("the throttle closes an idle agent through herdr-core, asks a working one by message, and holds starts while short", () => {
  const calls = [];
  const told = [];
  let mem = at(8);
  const th = new t.Throttle({}, {
    hc: (...a) => calls.push(a.join(" ")), tell: (slot, text) => told.push(slot), user: (text) => told.push("user: " + text),
    agents: () => [{ slot: "a@t", address: "t1", status: "idle", idleSince: 1 }, { slot: "c@t", address: "t3", status: "working", pid: 7 }],
    memoryOf: () => GB, sample: () => mem, on: () => true, save: () => {},
  });
  assert.deepEqual(th.admit({ slot: "n@t" }), { held: false });
  mem = at(0.5);
  th.tick(0);
  th.tick(5000);
  assert.equal(th.status().level, "hard");
  assert.ok(calls.includes("label coordinator coord.throttle=hard"));
  assert.match(told.find((x) => x.startsWith("user:")), /nearly out/);
  assert.ok(calls.includes("send t1 /exit"), "the idle one closed first");
  assert.deepEqual(th.admit({ slot: "n@t", issue: "n" }).held, true);
  th.tick(5000 + t.PACE_MS);
  assert.ok(told.includes("c@t"), "the working one asked");
  th.paused("c@t", "t3");
  assert.deepEqual(th.status().away.map((x) => [x.slot, x.why]), [["a@t", "idle"], ["n@t", "held"], ["c@t", "paused"]]);
});

test("switched off, the throttle holds and closes nothing", () => {
  const calls = [];
  const th = new t.Throttle({}, { hc: (...a) => calls.push(a.join(" ")), tell: () => {}, user: () => {}, agents: () => [{ slot: "a@t", address: "t1", status: "idle" }], memoryOf: () => 0, sample: () => at(0.1), on: () => false, save: () => {} });
  th.tick(0);
  th.tick(5000);
  assert.equal(th.status().level, "ok");
  assert.deepEqual(calls, []);
  assert.deepEqual(th.admit({ slot: "n@t" }), { held: false });
});

test("this machine's own sample is real: some memory available, within its total", () => {
  const s = t.sample();
  assert.ok(s.total > 0);
  assert.ok(s.available > 0 && s.available <= s.total, `available ${s.available} of ${s.total}`);
  assert.ok(s.swap >= 0);
});

test("switched off while it's acting, it stops at once: level ok, nothing asked, anything away still comes back", () => {
  const calls = [];
  let on = true;
  const th = new t.Throttle({ level: "hard", asked: { "c@t": { at: 0, address: "t3" } }, away: [{ slot: "a@t", why: "idle", at: 0 }] }, {
    hc: (...a) => calls.push(a.join(" ")), tell: () => calls.push("tell"), user: () => {}, agents: () => [{ slot: "c@t", address: "t3", status: "working" }],
    memoryOf: () => 0, sample: () => at(0.1), on: () => on, save: () => {},
  });
  on = false;
  const p = th.tick(10 * t.PAUSE_MS);
  assert.equal(th.status().level, "ok");
  assert.deepEqual(th.status().asked, []);
  assert.ok(!calls.some((c) => c.startsWith("keys") || c === "tell"), "never forces or asks once off");
  assert.deepEqual(p, { act: "return", slot: "a@t" });
});

test("a hub's server counts only its own machine's terminals, never those of machines its herdr-core reaches", async () => {
  const { ownTerminal } = await import(join(MOD, "server.js"));
  assert.equal(ownTerminal({ address: "t7" }), true);
  assert.equal(ownTerminal({ address: "seans-mac-mini/t2" }), false);
});
