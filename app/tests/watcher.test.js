// The Error Watcher (hub/watcher.js): a standing slot on the hub's computer whose tab reads every machine's errors.log,
// opens one issue per new error, and hands each to the slot's agent in turn, clearing it in between.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, standIns, setHub, putMachine, putTerminal, coord, node, env, fakeTerminals, slotRecord, MOD } from "./helpers.js";

const LOG = ".local/state/coordinator/errors.log";
const SLOT = "coordinator@error-watch";
const AGENT = (await import(join(MOD, "shared/shared.js"))).agentArgv().join(" ");

// A hub on m whose Mod sync syncs from the coordinator repo, with `machines` running agents.
function watcherHub(t, machines = ["m"]) {
  const home = realpathSync(scratch(t));
  makeHub(home);
  makeRepo(home, "coordinator");
  standIns(home);
  for (const m of machines.filter((m) => m !== "m")) putMachine(home, m);
  setHub(home, { self: "m", machines, mod_sync: { machine: "m", folder: "~/Development/repos/org/coordinator/app/mods" } });
  return home;
}

const state = (home) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state()));`);
const append = (home, event) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append(${JSON.stringify(event)}); console.log("{}");`);
// A time `n` seconds into a minute from now: after anything the test logs for real (the mod's reports).
const BASE = Date.now() + 60_000;
const T = (n) => new Date(BASE + n * 1000).toISOString();
const line = (at, place, key, message, source = "agents") => ({ at, place, machine: null, version: "9-abc", source, message, stack: `Error: ${message}\n    at x (y.js:1)`, key });
const write = (file, ...lines) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(""), { flag: "a" });
};
const terminal = (home, address, change) => {
  const file = join(home, ".fake-hc.json");
  const s = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(s.terminals.find((x) => x.address === address), change);
  writeFileSync(file, JSON.stringify(s));
};

// One pass of the Watcher's loop, as its tab runs it, with the hub's server's methods: what it printed and sent.
const pass = (home) => node(home, `const { runHere } = await import(mod + "/worker/coord.js");
  const sent = [];
  const out = await runHere(["errors", "watch", "--once"], { methods: { send: (p) => (sent.push(p), { state: "delivered" }), admit: () => ({ held: false }), peek: () => "", take: () => {} } });
  console.log(JSON.stringify({ ...out, sent }));`);

test("the hub keeps the Error Watcher's tab running in its slot's space on the hub's computer, in the repo Mod sync syncs from; switched off, it doesn't run", (t) => {
  const home = watcherHub(t);
  const r = coord(home, ["errors", "keep"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /The error watcher runs in coordinator@error-watch's space \(t1\)/);
  const [tab] = fakeTerminals(home);
  assert.equal(tab.cwd, join(home, ".herdr/worktrees/coordinator/error-watch"), "in the slot's worktree");
  assert.deepEqual(tab.argv.slice(-3), ["hub/hub-run.js", "errors", "watch"].map((a, i) => (i ? a : tab.argv.at(-3))));
  assert.match(tab.argv.at(-3), /hub\/hub-run\.js$/);
  assert.equal(tab.labels["coord.watcher"], SLOT);
  assert.equal(tab.labels["coord.slot"], SLOT);
  assert.match(tab.labels["herdr.space"], /^sp/);
  const s = state(home);
  assert.equal(s.errorWatch.slot, SLOT);
  assert.deepEqual(s.groups["error-watch"].repos, ["coordinator"]);
  assert.equal(slotRecord(home, SLOT).machine, "m");
  // Running already: nothing more.
  assert.match(coord(home, ["errors", "keep"]).out, /runs in coordinator@error-watch's space already/);
  assert.equal(fakeTerminals(home).length, 1);
  // One that ended is closed, and a new one opened in the same space.
  terminal(home, "t1", { state: "finished" });
  assert.match(coord(home, ["errors", "keep"]).out, /\(t2\)/);
  assert.deepEqual(fakeTerminals(home).map((x) => [x.address, x.labels["herdr.space"]]), [["t2", tab.labels["herdr.space"]]]);
  // Switched off, or with no Mod sync to say which repo is Coordinator's: it doesn't run, saying why.
  setHub(home, { error_watch: false });
  const off = coord(home, ["errors", "keep"]);
  assert.equal(off.code, 3);
  assert.match(off.err, /switched off/);
  setHub(home, { error_watch: null, mod_sync: null });
  assert.match(coord(home, ["errors", "keep"]).err, /Mod sync doesn't sync from a repo/);
});

test("the Watcher shares one tab with its slot's Claude agent, a pane below it: opened into the agent's tab, or moved there by its loop once an agent starts after it", async (t) => {
  const home = watcherHub(t);
  const worktree = join(home, ".herdr/worktrees/coordinator/error-watch");
  // The agent runs first: the Watcher opens in its tab.
  putTerminal(home, { address: "t9", cwd: worktree, argv: ["claude"], status: "idle", labels: { "coord.slot": SLOT, "coord.agent": "1", "herdr.space": "spw", "herdr.tab": "tbclaude" } });
  assert.equal(coord(home, ["errors", "keep"]).code, 0);
  const opened = fakeTerminals(home).find((x) => x.labels["coord.watcher"]);
  assert.deepEqual([opened.labels["herdr.space"], opened.labels["herdr.tab"]], ["spw", "tbclaude"]);
  // The Watcher first, alone in a tab of its own; then an agent starts in a tab of its own, and the next pass moves
  // the Watcher into the agent's tab.
  const fresh = watcherHub(t);
  assert.equal(coord(fresh, ["errors", "keep"]).code, 0);
  const [watcher] = fakeTerminals(fresh);
  assert.match(watcher.labels["herdr.tab"], /^tb[0-9a-f]{32}$/);
  const space = watcher.labels["herdr.space"];
  putTerminal(fresh, { address: "t5", cwd: join(fresh, ".herdr/worktrees/coordinator/error-watch"), argv: ["claude"], status: "idle", labels: { "coord.slot": SLOT, "coord.agent": "1", "herdr.space": space, "herdr.tab": "tbagent" } });
  assert.equal(pass(fresh).code, 0);
  assert.deepEqual(fakeTerminals(fresh).find((x) => x.address === watcher.address).labels["herdr.tab"], watcher.labels["herdr.tab"], "no agent in State yet: left alone");
  append(fresh, { type: "agents.read", agents: { [SLOT]: { machine: "m", address: "t5", status: "idle" } } });
  const moved = pass(fresh);
  assert.equal(moved.code, 0, moved.stderr);
  const now = fakeTerminals(fresh).find((x) => x.address === watcher.address).labels;
  assert.deepEqual([now["herdr.space"], now["herdr.tab"], now["coord.watcher"]], [space, "tbagent", SLOT]);
  // The loop joins each agent terminal once, so a pane the user moves afterwards stays where they put it.
  const joins = node(fresh, `const w = await import(mod + "/hub/watcher.js"); const calls = []; const joined = {};
    const join = (...a) => calls.push(a[1]);
    await w.keepBelow({ slot: ${JSON.stringify(SLOT)}, machine: "m" }, joined, join);
    await w.keepBelow({ slot: ${JSON.stringify(SLOT)}, machine: "m" }, joined, join);
    console.log(JSON.stringify(calls));`);
  assert.deepEqual(joins, ["t5"]);
});

test("the hub's server starts the Watcher's tab when none runs and it can, at most once a minute while it's missing", async () => {
  const { watcherKeeper } = await import(join(MOD, "hub/server.js"));
  let started = 0;
  const keep = watcherKeeper(() => started++, 50);
  keep(true, true);
  keep(false, false);
  assert.equal(started, 0, "running, or unable: nothing");
  keep(false, true);
  keep(false, true);
  assert.equal(started, 1, "once while it's missing");
  await new Promise((r) => setTimeout(r, 60));
  keep(false, true);
  assert.equal(started, 2, "again after the wait");
});

test("the Watcher's loop stops cleanly once the hub's log holds an Event only newer code knows, logging no error, so the hub opens it again on that code", async (t) => {
  const home = watcherHub(t);
  const child = spawn(process.execPath, [join(MOD, "hub/hub-run.js"), "errors", "watch"], { cwd: home, env: env(home), stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  let out = "";
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  await new Promise((resolve, reject) => {
    child.stdout.on("data", (d) => ((out += d), /Watching Coordinator's error logs/.test(out) && resolve()));
    exited.then(() => reject(new Error(`exited first: ${out}${err}`)));
  });
  const { seq } = state(home);
  writeFileSync(join(home, ".local/state/coordinator/log/events.jsonl"), `${JSON.stringify({ seq: seq + 1, at: new Date().toISOString(), type: "groups.newer", schema: 99 })}\n`, { flag: "a" });
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r("still running"), 8000))]);
  assert.equal(code, 0, out + err);
  assert.match(out, /Newer code is current: the watcher stops here/);
  const logged = existsSync(join(home, LOG)) ? readFileSync(join(home, LOG), "utf8") : "";
  assert.doesNotMatch(logged, /groups\.newer/, "no error logged");
});

test("the Watcher's loop stops before a pass once newer code is current", (t) => {
  const home = watcherHub(t);
  const r = node(home, `const w = await import(mod + "/hub/watcher.js"); const printed = [];
    await w.watch({ print: (l) => printed.push(l), send: () => {}, start: () => {}, report: (e) => printed.push("reported " + e.message), fresh: () => false });
    console.log(JSON.stringify(printed));`);
  assert.deepEqual(r, ["Newer code is current: the watcher stops here, and the hub opens it again on that code."]);
});

test("an error in any log becomes one issue handed to the Watcher's agent within one pass; repeats open nothing; one already on an open issue is commented there", (t) => {
  const home = watcherHub(t, ["m", "box"]);
  assert.equal(coord(home, ["errors", "keep"]).code, 0);
  // An error from before the Watcher came on box isn't new: it starts at its newest line.
  write(join(home, "m/box", LOG), line("2026-01-01T00:00:00.000Z", "coord", "old00000", "from before"));
  append(home, { type: "stats.read", machine: "box", stats: { errors: "2026-01-01T00:00:00.000Z" } });
  const first = pass(home);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /Watching Coordinator's error logs for coordinator@error-watch/);
  assert.match(first.stdout, /box: watching its log from 2026-01-01T00:00:00.000Z/);
  assert.deepEqual(state(home).errorWatch.since, { m: "0", box: "2026-01-01T00:00:00.000Z" });
  // Errors in the hub's own log (twice), reported by the mod, and in box's (its stats say its log changed).
  write(join(home, LOG), line(T(1), "hub", "hub00001", "hub broke"), line(T(2), "hub", "hub00001", "hub broke"));
  const added = coord(home, ["errors", "add"], home, JSON.stringify({ source: "panel: draw", message: "mod broke", stack: null, version: "9-abc" }));
  assert.equal(added.code, 0, added.err);
  const modKey = added.out.match(/Logged (\w+)/)[1];
  write(join(home, "m/box", LOG), line(T(3), "coord", "box00001", "box broke", "coord step work"));
  append(home, { type: "stats.read", machine: "box", stats: { errors: T(3) } });
  const second = pass(home);
  assert.equal(second.code, 0, second.stderr);
  const s = state(home);
  const slugs = Object.keys(s.issues.coordinator).filter((k) => k.startsWith("error-")).sort();
  assert.deepEqual(slugs, ["error-box00001", "error-hub00001", `error-${modKey}`].sort(), "one issue per error, the repeat none");
  const hub = s.issues.coordinator["error-hub00001"];
  assert.equal(hub.title, "Error in agents: hub broke");
  assert.equal(hub.type, "bug");
  assert.equal(hub.priority, 2);
  assert.equal(hub.leash, "free");
  assert.ok(hub.body.includes(`hub on m (version 9-abc), in agents, first seen ${T(1)}:`));
  assert.match(hub.body, /Error key: `hub00001`/);
  assert.match(hub.body, /\nTests: /);
  assert.match(s.issues.coordinator["error-box00001"].body, /coord on box/);
  assert.match(s.issues.coordinator[`error-${modKey}`].body, /mod on the user's computer/);
  // The oldest (the mod's) handed to the slot's agent: none ran, so a fresh one started in the slot's space with it.
  assert.equal(s.errorWatch.current, `coordinator#error-${modKey}`);
  assert.equal(s.errorWatch.queue.length, 2);
  assert.equal(slotRecord(home, SLOT).issue, `coordinator#error-${modKey}`);
  const agent = fakeTerminals(home).find((x) => !x.labels["coord.watcher"]);
  assert.equal(agent.argv.join(" "), AGENT, "a fresh conversation, not the last one carried on");
  assert.equal(agent.labels["herdr.space"], fakeTerminals(home)[0].labels["herdr.space"], "a second tab of the Watcher's space");
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/coordinator/error-watch/launch.json"), "utf8"));
  assert.match(JSON.stringify(launch), new RegExp(`A new error from Coordinator's error logs is yours: coordinator#error-${modKey}`));
  assert.match(second.stdout, new RegExp(`coordinator#error-${modKey} handed to coordinator@error-watch, started fresh; 2 more waiting`));
  const told = second.sent.filter((m) => m.to === "user");
  assert.equal(told.length, 1, "the user told once of the pass's new issues");
  assert.match(told[0].message, /^The error watcher opened 3 issues for new errors, handed to coordinator@error-watch to fix: /);
  assert.ok(told[0].message.includes("coordinator#error-hub00001 (Error in agents: hub broke)"), told[0].message);
  // The same errors again, and nothing new: nothing opened or handed.
  write(join(home, LOG), line(T(5), "hub", "hub00001", "hub broke again"));
  const third = pass(home);
  assert.equal(third.code, 0, third.stderr);
  assert.deepEqual(state(home).errorWatch.since.m, T(5), "read, and found a repeat");
  assert.equal(Object.keys(state(home).issues.coordinator).filter((k) => k.startsWith("error-")).length, 3);
  assert.deepEqual(third.sent, []);
  // An error an open issue already names (by its key) is commented there instead.
  node(home, `const issues = await import(mod + "/worker/issues.js"); issues.create({ slug: "flaky-land", title: "Landing flakes", body: "Seen as error key nam00001.", repos: ["coordinator"] }); console.log("{}");`);
  write(join(home, LOG), line(T(6), "hub", "nam00001", "land flaked", "coord land"));
  const named = pass(home);
  assert.equal(named.code, 0, named.stderr);
  const after = state(home);
  assert.ok(!after.issues.coordinator["error-nam00001"], "no issue of its own");
  assert.match(named.stdout, /nam00001: already on coordinator#flaky-land, commented there/);
  assert.equal(after.issues.coordinator["flaky-land"].comments.at(-1).text, `Logged again: hub on m (version 9-abc), in coord land, at ${T(6)}, error key \`nam00001\`: land flaked`);
  assert.equal(after.issues.coordinator["flaky-land"].comments.at(-1).by, "the error watcher");
  assert.equal(after.errorWatch.errors.nam00001.issue, "coordinator#flaky-land");
  write(join(home, LOG), line(T(7), "hub", "nam00001", "land flaked"));
  pass(home);
  assert.equal(state(home).issues.coordinator["flaky-land"].comments.length, 1, "commented once per error");
});

test("the agent's next error waits until it's done with this one, then its conversation is cleared before it's handed; an error seen again after its fix closed opens a new issue", (t) => {
  const home = watcherHub(t);
  coord(home, ["errors", "keep"]);
  pass(home);
  write(join(home, LOG), line(T(1), "hub", "aaaa0001", "first"), line(T(2), "hub", "bbbb0002", "second"));
  pass(home);
  assert.equal(state(home).errorWatch.current, "coordinator#error-aaaa0001");
  const agent = fakeTerminals(home).find((x) => !x.labels["coord.watcher"]).address;
  // Its agent runs, at work on the first: the second waits.
  terminal(home, agent, { status: "working" });
  append(home, { type: "agents.read", agents: { [SLOT]: { machine: "m", address: agent, status: "working" } } });
  const waiting = pass(home);
  assert.deepEqual(waiting.sent, []);
  assert.match(waiting.stdout, /coordinator@error-watch works on coordinator#error-aaaa0001/);
  // It says it's done but still works: cleared only once its turn ends.
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); writeSlot(${JSON.stringify(SLOT)}, { stage: { name: "done", text: null, at: new Date().toISOString() } }); console.log("{}");`);
  assert.match(pass(home).stdout, /done with coordinator#error-aaaa0001; clearing it once its turn ends/);
  assert.deepEqual(fakeTerminals(home).find((x) => x.address === agent).typed ?? [], []);
  // Its turn over: /clear typed in, then the second handed to it as a message from the coordinator.
  terminal(home, agent, { status: "done" });
  append(home, { type: "agents.read", agents: { [SLOT]: { machine: "m", address: agent, status: "done" } } });
  const handed = pass(home);
  assert.deepEqual(fakeTerminals(home).find((x) => x.address === agent).typed, ["/clear"]);
  assert.equal(handed.sent.length, 1);
  assert.equal(handed.sent[0].to, SLOT);
  assert.equal(handed.sent[0].about, "coordinator#error-bbbb0002");
  assert.match(handed.sent[0].message, /error-bbbb0002, Error in agents: second/);
  assert.match(handed.sent[0].message, /set your stage to `done`/);
  const s = state(home);
  assert.equal(s.errorWatch.current, "coordinator#error-bbbb0002");
  assert.deepEqual(s.errorWatch.queue, []);
  assert.equal(slotRecord(home, SLOT).issue, "coordinator#error-bbbb0002");
  // The stage from before doesn't count for the new one.
  assert.deepEqual(pass(home).sent, []);
  assert.equal(state(home).errorWatch.current, "coordinator#error-bbbb0002");
  // The first's fix landed (its issue closed); the same error logged after that is new again.
  node(home, `const issues = await import(mod + "/worker/issues.js"); issues.close("error-aaaa0001", { how: "landed" }); console.log("{}");`);
  write(join(home, LOG), line(T(10), "hub", "aaaa0001", "first"));
  pass(home);
  const again = state(home).issues.coordinator["error-aaaa0001-2"];
  assert.ok(again, "a new issue for it");
  assert.match(again.body, /Seen again after error-aaaa0001 closed/);
  assert.deepEqual(state(home).errorWatch.queue, ["coordinator#error-aaaa0001-2"]);
  assert.equal(state(home).errorWatch.errors.aaaa0001.issue, "coordinator#error-aaaa0001-2");
});

test("each machine's stats say when its errors.log last changed, kept in State only as it changes, so the Watcher reads a log only after", (t) => {
  const home = realpathSync(scratch(t));
  assert.equal(node(home, `const { stats } = await import(mod + "/worker/throttle.js"); console.log(JSON.stringify(stats([])));`).errors, null, "no log, nothing said");
  write(join(home, LOG), line(T(1), "coord", "cccc0001", "broke"));
  const at = node(home, `const { stats } = await import(mod + "/worker/throttle.js"); console.log(JSON.stringify(stats([])));`).errors;
  assert.match(at, /^\d{4}-\d\d-\d\dT/);
  const shown = node(home, `const { machineStats } = await import(mod + "/hub/server.js");
    console.log(JSON.stringify(machineStats(["box"], { box: { sample: { total: 100, available: 50, swap: 0 }, errors: ${JSON.stringify(at)} } })));`);
  assert.equal(shown.box.errors, at);
});
