// The throttle's rules: readings, levels that rise and fall steadily, and what it does at each.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { MOD } from "./helpers.js";

const t = await import(join(MOD, "worker/throttle.js"));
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

test("each machine has its own throttle: one short of memory closes its idle agent, asks its working one, and holds starts there, while starts on another go ahead", () => {
  const calls = [];
  const told = [];
  const readings = { box: { sample: at(8), memory: { "box/t3": GB } }, other: { sample: at(8), memory: {} } };
  const saved = [];
  const th = new t.Throttles({}, {
    hc: (...a) => calls.push(a.join(" ")), tell: (slot, text) => told.push(slot + ": " + text), user: (text) => told.push("user: " + text),
    agents: () => [{ slot: "a@t", address: "box/t1", status: "idle", idleSince: 1, machine: "box" }, { slot: "c@t", address: "box/t3", status: "working", machine: "box" }, { slot: "d@t", address: "t9", status: "idle", idleSince: 0, machine: "other" }],
    readings: () => readings, on: () => true, save: (all) => saved.push(all),
  });
  assert.deepEqual(th.admit({ slot: "n@t", on: "box" }), { held: false });
  readings.box.sample = at(0.5);
  th.tick(0);
  th.tick(5000);
  assert.equal(th.status().level, "hard");
  assert.equal(th.status().machines.box.level, "hard");
  assert.equal(th.status().machines.other.level, "ok");
  assert.ok(calls.includes("label coordinator coord.throttle=hard"), "the worst level, for the mod");
  assert.match(told.find((x) => x.startsWith("user:")), /nearly out on box/);
  assert.ok(calls.includes("send box/t1 /exit"), "box's idle one closed first");
  assert.ok(!calls.includes("send t9 /exit"), "never another machine's");
  assert.equal(th.admit({ slot: "n@t", issue: "n", on: "box" }).held, true);
  assert.equal(th.admit({ slot: "m@t", issue: "m", on: "other" }).held, false);
  th.tick(5000 + t.PACE_MS);
  assert.ok(told.some((x) => x.startsWith("c@t: Memory is nearly out on box")), "box's working one asked");
  th.paused("c@t", "box/t3");
  assert.deepEqual(th.status().away.map((x) => [x.slot, x.why]), [["a@t", "idle"], ["n@t", "held"], ["c@t", "paused"]]);
  assert.ok(saved.at(-1).machines.box, "kept per machine");
  // Memory clearing is routine: the user is told nothing as it does.
  const toldUser = told.filter((x) => x.startsWith("user:")).length;
  readings.box.sample = at(8);
  for (let n = 0; n < 20 && th.status().machines.box.level !== "ok"; n++) th.tick(10000 + n * t.PACE_MS);
  assert.equal(th.status().machines.box.level, "ok");
  assert.equal(told.filter((x) => x.startsWith("user:")).length, toldUser);
});

test("a throttle kept before there was one per machine loads as the hub's own computer's and is saved so once; never under an empty name", () => {
  const saved = [];
  const deps = { self: "hub-box", hc: () => {}, tell: () => {}, user: () => {}, on: () => true, readings: () => ({}), agents: () => [], save: (all) => saved.push(all) };
  const th = new t.Throttles({ level: "soft", asked: {}, away: [{ slot: "a@t", why: "idle", at: 1 }], ready: [] }, deps);
  assert.deepEqual(Object.keys(th.status().machines), ["hub-box"]);
  assert.equal(th.status().machines["hub-box"].level, "soft");
  assert.deepEqual(th.status().machines["hub-box"].away.map((x) => x.slot), ["a@t"]);
  assert.equal(saved.length, 1, "saved once, per machine");
  assert.deepEqual(Object.keys(saved[0].machines), ["hub-box"]);
  // Kept per machine already: loaded as it is, nothing saved.
  const again = new t.Throttles(saved[0], deps);
  assert.deepEqual(Object.keys(again.status().machines), ["hub-box"]);
  assert.equal(saved.length, 1);
  // A start or a pause naming no machine is refused, and nothing is kept under "".
  assert.throws(() => again.admit({ slot: "n@t", issue: "n" }), /machine's name/);
  assert.throws(() => again.paused("z@t", null), /no agent running/);
  // The hub's own computer before it knows its name: its reading isn't ticked, and nothing is converted yet.
  const unnamed = new t.Throttles({ level: "ok", asked: {}, away: [], ready: [] }, { ...deps, self: "", readings: () => ({ "": { sample: at(0.5), memory: {} } }) });
  unnamed.tick(0);
  assert.deepEqual(Object.keys(unnamed.status().machines), []);
  assert.ok(!saved.some((x) => "" in x.machines), "never saved under an empty name");
});

test("coord stats: this machine's memory, and each of its own agents' by terminal", () => {
  const r = t.stats([{ address: "t1", pid: process.pid }, { address: "far/t2", pid: process.pid }, { address: "t3" }]);
  assert.ok(r.sample.total > 0);
  assert.deepEqual(Object.keys(r.memory), ["t1"]);
  assert.ok(r.memory.t1 > 0);
});

test("switched off, the throttle holds and closes nothing", () => {
  const calls = [];
  const th = new t.Throttle({}, { hc: (...a) => calls.push(a.join(" ")), tell: () => {}, user: () => {}, agents: () => [{ slot: "a@t", address: "t1", status: "idle" }], sample: () => at(0.1), on: () => false, save: () => {} });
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
    sample: () => at(0.1), on: () => on, save: () => {},
  });
  on = false;
  const p = th.tick(10 * t.PAUSE_MS);
  assert.equal(th.status().level, "ok");
  assert.deepEqual(th.status().asked, []);
  assert.ok(!calls.some((c) => c.startsWith("keys") || c === "tell"), "never forces or asks once off");
  assert.deepEqual(p, { act: "return", slot: "a@t" });
});

test("a hub's server counts only its own machine's terminals, never those of machines its herdr-core reaches", async () => {
  const { ownTerminal } = await import(join(MOD, "hub/server.js"));
  assert.equal(ownTerminal({ address: "t7" }), true);
  assert.equal(ownTerminal({ address: "seans-mac-mini/t2" }), false);
});

test("coord stats on a machine gives its memory, and for the Machines panel its disk and load", async (t) => {
  const { hubHome, json } = await import("./helpers.js");
  const r = json(hubHome(t), ["stats"]);
  assert.ok(r.sample.total > 0 && r.sample.available >= 0, "memory");
  assert.ok(r.disk.total > 0 && r.disk.free >= 0 && r.disk.free <= r.disk.total, "the disk holding its home");
  assert.ok(r.load.cores > 0 && r.load.now >= 0, "the last minute's load, and its cores");
  const { readFileSync } = await import("node:fs");
  assert.deepEqual(r.code, JSON.parse(readFileSync(join(MOD, "shared/version.json"), "utf8")), "the code coord runs there: its version.json");
});

test("coord stats says whether its macOS login still serves it: false once `id -un` gives only the uid", async (t) => {
  const { hubHome, json } = await import("./helpers.js");
  const { writeFileSync, chmodSync } = await import("node:fs");
  const home = hubHome(t);
  assert.equal(json(home, ["stats"]).login, true);
  writeFileSync(join(home, ".test-bin/id"), "#!/bin/sh\nexec /usr/bin/id -u\n");
  chmodSync(join(home, ".test-bin/id"), 0o755);
  assert.equal(json(home, ["stats"]).login, false);
});

test("coord stats gives each of this machine's agents' memory by its terminal's process, as herdr-core lists it", async (t) => {
  const { hubHome, json, putTerminal } = await import("./helpers.js");
  const home = hubHome(t);
  putTerminal(home, { address: "t4", pid: process.pid, status: { state: "working" }, turn: 2 });
  putTerminal(home, { address: "far/t5", pid: process.pid });
  const r = json(home, ["stats"]);
  assert.deepEqual(Object.keys(r.memory), ["t4"]);
  assert.ok(r.memory.t4 > 0);
});

test("the Machines panel's readings come from the hub, as its throttle last read each machine: memory, swap, disk and load, or why not", async (t) => {
  const { hubHome, node } = await import("./helpers.js");
  const home = hubHome(t);
  const r = node(home, `const { machineStats } = await import(mod + "/hub/server.js");
    const { stats } = await import(mod + "/worker/throttle.js");
    const mine = stats([]);
    console.log(JSON.stringify(machineStats(["hub", "far", "new"], { hub: mine }, { far: "ssh: connect to host far: refused" })));`);
  assert.ok(r.hub.reading.memory.total > 0 && r.hub.reading.disk.total > 0 && r.hub.reading.load.cores > 0, "memory, disk and load");
  assert.ok(r.hub.reading.swap >= 0);
  assert.equal(r.hub.home, home, "its home, for a slot's {worktree} fact");
  assert.deepEqual(r.far, { error: "ssh: connect to host far: refused" });
  assert.deepEqual(r.new, { error: "not read yet" });
});

test("the hub keeps each machine's reading in State, rounded as the Machines panel shows it, appending only when what's shown changed", async (t) => {
  const { hubHome, node, setHub } = await import("./helpers.js");
  const home = hubHome(t);
  setHub(home, { machines: ["box", "far"] });
  const GB = 1024 ** 3;
  const r = node(home, `const { recordStats } = await import(mod + "/hub/server.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const log = hubLog();
    const read = (available, now, version) => ({ box: { sample: { total: 16 * ${GB}, available, swap: 0 }, disk: { free: 41 * ${GB}, total: 228 * ${GB} }, load: { now, cores: 8 }, code: { version, hashes: { shared: "s" + version } } } });
    const seqs = [];
    for (const [available, now, version] of [[1.9 * ${GB}, 6.41, 33], [1.9 * ${GB} + 1000, 6.44, 33], [3.2 * ${GB}, 6.44, 33], [3.2 * ${GB}, 6.44, 34], [3.2 * ${GB}, 6.44, 34]]) {
      recordStats(log, ["box", "far"], read(available, now, version), { far: "out of reach" });
      seqs.push(log.state().seq);
    }
    console.log(JSON.stringify({ seqs, stats: log.state().stats }));`);
  assert.equal(r.seqs[1], r.seqs[0], "a change too small to show: nothing appended");
  assert.equal(r.seqs[2], r.seqs[1] + 1, "a change that shows: one Event, for that machine");
  assert.equal(r.seqs[3], r.seqs[2] + 1, "new code there: one Event");
  assert.equal(r.seqs[4], r.seqs[3], "the same code read again: nothing appended");
  assert.deepEqual(r.stats.box.code, { version: 34, hashes: { shared: "s34" } });
  assert.equal(r.stats.box.reading.load.now, 6.4);
  assert.equal(r.stats.box.reading.memory.available, (20 * 16 * GB) / 100);
  assert.deepEqual(r.stats.far, { error: "out of reach" });
});
