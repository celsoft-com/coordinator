// The Error Watcher (hub/watcher.js): a standing slot on the hub's computer whose tab reads every machine's errors.log,
// opens one issue per new error, and adds Coordinator's error Runbook to the slot for each: its agent handed them in
// turn, the Runbook clearing it in between (feature-runbook-run.test.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, standIns, setHub, putMachine, coord, node, env, fakeTerminals, slotRecord, panesIn, MOD } from "./helpers.js";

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
// The time of the next error a test logs: after anything logged for real so far (the mod's reports, an issue closed) and
// every time given before, however long the tests have run.
let last = 0;
const next = () => new Date((last = Math.max(last, Date.now()) + 1000)).toISOString();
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

// One pass of the Watcher's loop, as its tab runs it, with the hub's server's methods (a message kept for a slot, as
// the server keeps one for a slot with no agent): what it printed and sent.
const pass = (home) => node(home, `const { runHere } = await import(mod + "/worker/coord.js");
  const sent = [];
  const out = await runHere(["errors", "watch", "--once"], { methods: { send: (p) => (sent.push(p), { state: "delivered" }), admit: () => ({ held: false }), peek: ({ slot }) => sent.filter((m) => m.to === slot).map((m) => m.message).join("\\n\\n"), take: () => {} } });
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
  // One that ended, which herdr-core's listing leaves out, is removed, and a new one opened in the same space.
  terminal(home, "t1", { state: "finished" });
  assert.match(coord(home, ["errors", "keep"]).out, /\(t2\)/);
  assert.deepEqual(fakeTerminals(home, { all: true }).map((x) => [x.address, x.labels["herdr.space"]]), [["t2", tab.labels["herdr.space"]]]);
  // Switched off, or with no Mod sync to say which repo is Coordinator's: it doesn't run, saying why.
  setHub(home, { error_watch: false });
  const off = coord(home, ["errors", "keep"]);
  assert.equal(off.code, 3);
  assert.match(off.err, /switched off/);
  setHub(home, { error_watch: null, mod_sync: null });
  assert.match(coord(home, ["errors", "keep"]).err, /Mod sync doesn't sync from a repo/);
});

test("the Watcher is the lower pane of its slot's one tab, its Claude agent above it at three quarters of the height, whichever starts first", async (t) => {
  const tab = (home) => {
    const live = fakeTerminals(home);
    const watcher = live.find((x) => x.labels["coord.watcher"]);
    const agent = live.find((x) => x.labels["coord.slot"] === SLOT && !x.labels["coord.watcher"]);
    assert.deepEqual(live.filter((x) => x.labels["coord.shell"]), [], "the Watcher is its lower pane, so no shell");
    assert.deepEqual(panesIn(home, watcher.labels["herdr.space"]), [[
      { terminal: agent.address, left: 0, top: 0, width: 100, height: 75 },
      { terminal: watcher.address, left: 0, top: 75, width: 100, height: 25 },
    ]]);
    return { watcher: watcher.address, agent: agent.address };
  };
  const startAgent = (home) => node(home, `const { startSlot } = await import(mod + "/hub/work.js");
    console.log(JSON.stringify(await startSlot("coordinator", "error-watch", "m", { kept: { peek: () => "", take: () => {} } })));`, { COORD_START_WAIT_MS: "100" });
  const home = watcherHub(t);
  assert.equal(coord(home, ["errors", "keep"]).code, 0);
  startAgent(home);
  const first = tab(home);
  // The Watcher ended and opened again under the running agent.
  terminal(home, first.agent, { status: "idle" });
  terminal(home, first.watcher, { state: "finished" });
  assert.equal(coord(home, ["errors", "keep"]).code, 0);
  const again = tab(home);
  assert.equal(again.agent, first.agent);
  assert.notEqual(again.watcher, first.watcher);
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

test("the Watcher's loop stops cleanly once the hub's log holds an Event only newer code knows, logging no error, so the hub opens it again on that code", { timeout: 120_000 }, async (t) => {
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
  // Numbered and written under the log's lock: the watcher's first pass may still be appending, and an Event whose
  // number it took first is skipped as already applied, so the watcher would never see it.
  node(home, `const { appendFileSync } = await import("node:fs"); const { hubLog } = await import(mod + "/worker/hub-log.js"); const log = hubLog();
    log.locked(() => appendFileSync(${JSON.stringify(join(home, ".local/state/coordinator/log/events.jsonl"))}, JSON.stringify({ seq: log.state().seq + 1, at: new Date().toISOString(), type: "groups.newer", schema: 99 }) + "\\n"));`);
  const code = await exited;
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
  // Errors reported by the mod, in the hub's own log (twice), and in box's (its stats say its log changed).
  const added = coord(home, ["errors", "add"], home, JSON.stringify({ source: "panel: draw", message: "mod broke", stack: null, version: "9-abc" }));
  assert.equal(added.code, 0, added.err);
  const seen = next();
  write(join(home, LOG), line(seen, "hub", "hub00001", "hub broke"), line(next(), "hub", "hub00001", "hub broke"));
  const modKey = added.out.match(/Logged (\w+)/)[1];
  const onBox = next();
  write(join(home, "m/box", LOG), line(onBox, "coord", "box00001", "box broke", "coord step work"));
  append(home, { type: "stats.read", machine: "box", stats: { errors: onBox } });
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
  assert.ok(hub.body.includes(`hub on m (version 9-abc), in agents, first seen ${seen}:`));
  assert.match(hub.body, /Error key: `hub00001`/);
  assert.match(hub.body, /\nTests: /);
  assert.match(s.issues.coordinator["error-box00001"].body, /coord on box/);
  assert.match(s.issues.coordinator[`error-${modKey}`].body, /mod on the user's computer/);
  // Each a Goal of the slot's, Coordinator's error Runbook, the oldest (the mod's) first and its fix Step handed to the
  // slot's agent: none ran, so a fresh one started in the slot's space with it.
  const goals = s.slots[SLOT].plugins.runbook.sections[""].map((x) => [x.add.include[0], x.add.issue]);
  assert.equal(goals.length, 3);
  assert.deepEqual(goals[0], ["error", `error-${modKey}`]);
  assert.ok(goals.every(([name]) => name === "error"));
  assert.equal(s.errorWatch.queue, undefined, "the slot's Runbook is its queue");
  assert.equal(slotRecord(home, SLOT).issue, `coordinator#error-${modKey}`);
  const agent = fakeTerminals(home).find((x) => !x.labels["coord.watcher"]);
  assert.equal(agent.argv.join(" "), AGENT, "a fresh conversation, not the last one carried on");
  assert.equal(agent.labels["herdr.space"], fakeTerminals(home)[0].labels["herdr.space"], "a second tab of the Watcher's space");
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/coordinator/error-watch/launch.json"), "utf8"));
  assert.match(JSON.stringify(launch), new RegExp(`Your current Step, error/fix:\\\\nA new error from Coordinator's error logs is yours: coordinator#error-${modKey}`));
  assert.match(second.stdout, /error\/fix handed to coordinator@error-watch: resumed\n/);
  assert.deepEqual(second.sent.filter((m) => m.to === "user"), [], "issues handed to the Watcher's agent need nothing of the user");
  // The same errors again, and nothing new: nothing opened or handed.
  const repeat = next();
  write(join(home, LOG), line(repeat, "hub", "hub00001", "hub broke again"));
  const third = pass(home);
  assert.equal(third.code, 0, third.stderr);
  assert.deepEqual(state(home).errorWatch.since.m, repeat, "read, and found a repeat");
  assert.equal(Object.keys(state(home).issues.coordinator).filter((k) => k.startsWith("error-")).length, 3);
  assert.deepEqual(third.sent, []);
  // An error an open issue already names (by its key) is commented there instead.
  node(home, `const issues = await import(mod + "/worker/issues.js"); issues.create({ slug: "flaky-land", title: "Landing flakes", body: "Seen as error key nam00001.", repos: ["coordinator"] }); console.log("{}");`);
  const flaked = next();
  write(join(home, LOG), line(flaked, "hub", "nam00001", "land flaked", "coord land"));
  const named = pass(home);
  assert.equal(named.code, 0, named.stderr);
  const after = state(home);
  assert.ok(!after.issues.coordinator["error-nam00001"], "no issue of its own");
  assert.match(named.stdout, /nam00001: already on coordinator#flaky-land, commented there/);
  assert.equal(after.issues.coordinator["flaky-land"].comments.at(-1).text, `Logged again: hub on m (version 9-abc), in coord land, at ${flaked}, error key \`nam00001\`: land flaked`);
  assert.equal(after.issues.coordinator["flaky-land"].comments.at(-1).by, "the error watcher");
  assert.equal(after.errorWatch.errors.nam00001.issue, "coordinator#flaky-land");
  write(join(home, LOG), line(next(), "hub", "nam00001", "land flaked"));
  pass(home);
  assert.equal(state(home).issues.coordinator["flaky-land"].comments.length, 1, "commented once per error");
});

test("errors queued before Runbooks drove the Watcher become its slot's Goals once, ahead of new ones; one handed then keeps its own; an error seen again after its fix closed opens a new issue", (t) => {
  const home = watcherHub(t);
  coord(home, ["errors", "keep"]);
  pass(home);
  node(home, `const issues = await import(mod + "/worker/issues.js");
    for (const slug of ["old-handed", "old-queued", "old-fixed"]) issues.create({ slug, title: slug, body: "x", repos: ["coordinator"] });
    issues.close("old-fixed", { how: "landed" }); console.log("{}");`);
  append(home, { type: "errorWatch.set", change: { current: "coordinator#old-handed", handed: "coordinator#old-handed", queue: ["coordinator#old-queued", "coordinator#old-fixed"] } });
  write(join(home, LOG), line(next(), "hub", "aaaa0001", "first"));
  pass(home);
  const issueOfGoals = () => state(home).slots[SLOT].plugins.runbook.sections[""].map((x) => x.add.issue);
  assert.deepEqual(issueOfGoals(), ["old-queued", "error-aaaa0001"], "the queued one first; one closed since dropped");
  const w = state(home).errorWatch;
  assert.ok(!("queue" in w) && !("current" in w) && !("handed" in w), "nothing left of the queue");
  pass(home);
  assert.deepEqual(issueOfGoals(), ["old-queued", "error-aaaa0001"], "once");
  // The first's fix landed (its issue closed); the same error logged after that is new again, a Goal of its own.
  node(home, `const issues = await import(mod + "/worker/issues.js"); issues.close("error-aaaa0001", { how: "landed" }); console.log("{}");`);
  write(join(home, LOG), line(next(), "hub", "aaaa0001", "first"));
  pass(home);
  const again = state(home).issues.coordinator["error-aaaa0001-2"];
  assert.ok(again, "a new issue for it");
  assert.match(again.body, /Seen again after error-aaaa0001 closed/);
  assert.deepEqual(issueOfGoals(), ["old-queued", "error-aaaa0001", "error-aaaa0001-2"]);
  assert.equal(state(home).errorWatch.errors.aaaa0001.issue, "coordinator#error-aaaa0001-2");
});

test("each machine's stats say when its errors.log last changed, kept in State only as it changes, so the Watcher reads a log only after", (t) => {
  const home = realpathSync(scratch(t));
  assert.equal(node(home, `const { stats } = await import(mod + "/worker/throttle.js"); console.log(JSON.stringify(stats([])));`).errors, null, "no log, nothing said");
  write(join(home, LOG), line(next(), "coord", "cccc0001", "broke"));
  const at = node(home, `const { stats } = await import(mod + "/worker/throttle.js"); console.log(JSON.stringify(stats([])));`).errors;
  assert.match(at, /^\d{4}-\d\d-\d\dT/);
  const shown = node(home, `const { machineStats } = await import(mod + "/hub/server.js");
    console.log(JSON.stringify(machineStats(["box"], { box: { sample: { total: 100, available: 50, swap: 0 }, errors: ${JSON.stringify(at)} } })));`);
  assert.equal(shown.box.errors, at);
});
