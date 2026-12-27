// A slot with no agent whose Runbook has a Work Step due for one: the hub starts it to do that Step, whatever put it
// there (hub/feature-runbook.js watcher, hub/work.js dueStart), and the slot's landing keeps its Turn while that agent
// starts. On a real hub with a real repo, its server's own pieces run in one process and herdr-core's stand-in below.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { hubRun, onHub, resetFake, workHub } from "./work-helpers.js";
import { node, placeOn, sh, startSlot } from "./helpers.js";

beforeEach(resetFake);

const SLOT = "demo@t1";

// A hub whose slot demo@t1 has worked on demo#t1 on machine m, its agent shut down for resting with a handoff.
function rested(t, { worked = false } = {}) {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  const tree = worked ? startSlot(home, "demo", "t1") : (placeOn(home, "demo", "t1"), null);
  node(home, `const { writeSlot, changeFeature } = await import(mod + "/worker/records.js");
    (await import(mod + "/worker/issues.js")).workOn("${SLOT}", "demo#t1");
    writeSlot("${SLOT}", { machine: "m" });
    changeFeature("${SLOT}", "rest", { text: "Done: the tests." }, "${SLOT}"); changeFeature("${SLOT}", "rest", { rested: true }, null); console.log("{}");`);
  return { home, tree };
}

// The hub's server in this process (onHub: its messages and agent keeper) with the Runbook's watcher on each read of
// the agents, each Step it launches and each slot it starts run as their processes run them, answered by its own
// methods. For `code`: go(args, as) runs coord, change(slot, change, as) a Runbook's change, tick() one read of the
// agents, Claude having come up in each agent's terminal unless `claude` is false; till(ok) ticks until ok; agents(slot),
// its agents' terminals; states, each state demo@t1's landing went through; userTold(), what the user was told.
const hub = (home, code) => onHub(home, `
  const { runHere } = await import(mod + "/worker/coord.js");
  const runbook = await import(mod + "/hub/feature-runbook.js");
  const work = await import(mod + "/hub/work.js");
  const { writeSlot, changeFeature } = await import(mod + "/worker/records.js");
  const { isAgentStart } = await import(mod + "/shared/shared.js");
  const { execSync } = await import("node:child_process");
  let admit = () => ({ held: false });
  const admits = [], starts = [], states = [], failed = [];
  const methods = { send: (p) => mail.send(p), peek: (p) => mail.peek(p), take: (p) => mail.take(p), ls: () => inSlots(JSON.parse(hc()).terminals), admit: (s) => (admits.push(s), admit(s)) };
  const go = async (args, as = null, input = undefined) => {
    const r = await runHere(args, { as, input, methods });
    if (r.code) failed.push(r.stderr.trim());
    return r;
  };
  const change = (slot, c, as = null) => go(["feature", "runbook", slot, "--change", JSON.stringify(c)], as);
  runbook.setLaunch((slot, address) => void go(["feature", "runbook", slot, "--action", "run"], null, JSON.stringify({ address })));
  runbook.setStart((slot) => { starts.push(slot); void go(["slot", "wake", slot, "--step"]); });
  let ahead = 0;
  const watch = runbook.watcher(change);
  hooks.push(() => watch({ state: hubLog().state(), now: Date.now() + ahead }));
  let claude = true;
  const agents = (slot) => JSON.parse(listed()).terminals.filter((x) => x.labels["coord.slot"] === slot && isAgentStart(x.argv));
  const tick = async () => {
    if (claude) hcEdit((k) => k.terminals.forEach((x) => { if (isAgentStart(x.argv)) x.status ??= "idle"; }));
    keep();
    const l = hubLog().state().slots["${SLOT}"]?.landing?.state;
    if (l && l !== states.at(-1)) states.push(l);
    await new Promise((d) => setTimeout(d, 50));
  };
  const till = async (ok) => {
    for (let i = 0; i < 300; i++) { if (ok()) return; await tick(); }
    throw new Error("Waited for " + ok + ": " + JSON.stringify({ failed, starts, states, runbook: hubLog().state().slots["${SLOT}"]?.plugins?.runbook?.states }));
  };
  const ticks = async (n) => { for (let i = 0; i < n; i++) await tick(); };
  const step = (a) => hubLog().state().slots["${SLOT}"].plugins.runbook.states[a]?.state;
  const current = () => { const s = hubLog().state(); return currentOf(s.slots["${SLOT}"].plugins.runbook, s, "${SLOT}")?.address ?? null; };
  const { currentOf } = await import(mod + "/shared/feature-runbook.js");
  const first = () => JSON.parse(readFileSync(process.env.HOME + "/.local/state/coordinator/launch/demo/t1/launch.json", "utf8")).first;
  const userTold = () => hubLog().state().messages.filter((m) => m.to === "user").map((m) => m.message);
  const queue = () => hubLog().state().queues?.demo ?? null;
  // The Turn held for as long as this many minutes.
  const heldFor = (minutes) => hubLog().append({ type: "watch.put", kind: "queues", key: "demo", value: { ...queue(), turn: { ...queue().turn, since: new Date(Date.now() - minutes * 60_000).toISOString() } } });
  ${code}`, { COORD_START_WAIT_MS: "20000" });

test("a rested slot given a task is started to do it, opening with its handoff and that task, and does it", (t) => {
  const { home } = rested(t);
  const r = hub(home, `
    await change("${SLOT}", { add: { kind: "work", text: "Rebase it." } });
    const task = current();
    await till(() => hubLog().state().agents?.["${SLOT}"] && !hubLog().state().pending["${SLOT}"]);
    const opened = first();
    await change("${SLOT}", { close: task }, "${SLOT}");
    await ticks(5);
    console.log(JSON.stringify({ opened, done: step(task), agents: agents("${SLOT}").length, starts, failed, told: userTold() }));`);
  assert.match(r.opened, /^Your handoff, from before you rested:\n\nDone: the tests\.\n\nYour current Step, [\w-]+:\nRebase it\./);
  assert.equal(r.done, "done");
  assert.deepEqual([r.agents, r.starts, r.failed, r.told], [1, [SLOT], [], []], "started once, nothing said to the user");
});

test("the user's Land on a rested slot whose branch is behind: its agent is started to rebase, keeping its Turn, and the landing completes, never lost", (t) => {
  const { home, tree } = rested(t, { worked: true });
  sh(home, "echo work > work.txt && git add work.txt && git commit -q -m work", tree);
  sh(home, "echo other > other.txt && git add other.txt && git commit -q -m other && git push -q origin main", join(home, "Development/repos/org/demo"));
  const r = hub(home, `
    await change("${SLOT}", { use: "land" });
    await change("${SLOT}", { close: "land/summary", result: "Adds work.txt." }, "${SLOT}");
    hubLog().append({ type: "message.taken", slot: "${SLOT}" });
    claude = false;
    await change("${SLOT}", { close: "land/approve" });
    await till(() => step("land/fix-1") === "running" && agents("${SLOT}").length);
    // Its agent still starting minutes on, the minute's watch leaves it its Turn.
    heldFor(5);
    await go(["landings", "watch"]);
    const starting = { turn: queue()?.turn, running: "${SLOT}" in (hubLog().state().agents ?? {}) };
    claude = true;
    await till(() => hubLog().state().agents?.["${SLOT}"]);
    await go(["landings", "watch"]);
    const up = queue()?.turn;
    execSync("git fetch -q origin && git rebase -q origin/main", { cwd: ${JSON.stringify(tree)} });
    await change("${SLOT}", { close: "land/fix-1" }, "${SLOT}");
    // A new agent orients itself first.
    if (current() === "orient/look") await change("${SLOT}", { close: "orient/look" }, "${SLOT}");
    await till(() => step("land/landed/settle") === "done");
    await tick();
    console.log(JSON.stringify({ starting, up, states, agents: agents("${SLOT}").length, queue: queue(), opened: first(), told: userTold() }));`);
  assert.deepEqual([r.starting.turn?.slot, r.starting.turn?.step, r.starting.running], [SLOT, "rebase", false], "kept while its agent starts");
  assert.equal(r.up?.slot, SLOT, "and once it runs");
  assert.match(r.opened, /Your current Step, land\/fix-1:\nland\/go failed: .*origin\/main has moved on/);
  assert.equal(r.states.at(-1), "landed");
  assert.ok(!r.states.includes("lost"), JSON.stringify(r.states));
  assert.deepEqual([r.agents, r.queue, r.told], [1, null, []]);
  assert.match(sh(home, "git ls-tree --name-only origin/main", join(home, "Development/repos/org/demo")), /work\.txt/);
});

test("a start that fails for a due task is told to the user once, shown on the slot, not tried again until there's something new, and its Turn goes to the next", (t) => {
  const { home } = rested(t);
  const r = hub(home, `
    process.env.HC_RUN_REFUSE = "cannot start";
    await change("${SLOT}", { add: { kind: "work", text: "Rebase it." } });
    hubLog().append({ type: "watch.put", kind: "queues", key: "demo", value: { turn: { slot: "${SLOT}", since: new Date().toISOString(), step: "rebase", pid: null, land: {} }, waiting: [] } });
    // The Turn just taken to rebase, its Step not handed yet, is left alone.
    const before = (await go(["landings", "watch"]), queue()?.turn?.slot);
    await till(() => hubLog().state().slots["${SLOT}"].failed);
    for (ahead of [120_000, 240_000, 360_000]) await ticks(3);
    const once = { starts: starts.length, told: userTold(), why: hubLog().state().slots["${SLOT}"].failed.why };
    heldFor(5);
    await go(["landings", "watch"]);
    const lost = { queue: queue(), state: hubLog().state().slots["${SLOT}"].landing.state };
    // The next task tries again.
    delete process.env.HC_RUN_REFUSE;
    await change("${SLOT}", { close: current() }, "${SLOT}");
    await change("${SLOT}", { add: { kind: "work", text: "Another." } });
    ahead = 600_000;
    await till(() => hubLog().state().agents?.["${SLOT}"]);
    console.log(JSON.stringify({ before, once, lost }));`);
  assert.equal(r.before, SLOT);
  assert.equal(r.once.starts, 1);
  assert.match(r.once.why, /cannot start/);
  assert.equal(r.once.told.length, 1);
  assert.match(r.once.told[0], /^Couldn't start demo@t1 for its current Step: .*cannot start/);
  assert.deepEqual(r.lost, { queue: null, state: "lost" });
});

test("what only waits its turn, a held Runbook, the Error Watcher's slot and a slot closed under its PR start nothing", (t) => {
  const { home } = rested(t);
  const r = hub(home, `
    await change("${SLOT}", { add: { kind: "wait", text: "Say so." } });
    await change("${SLOT}", { add: { kind: "work", text: "After it." } });
    mail.send({ from: { name: "coordinator" }, to: "${SLOT}", message: "Something to know." });
    ahead = 120_000;
    await ticks(5);
    const queued = starts.length;
    await change("${SLOT}", { hold: true });
    await change("${SLOT}", { close: "s1" });
    ahead = 240_000;
    await ticks(5);
    const held = starts.length;
    const at = async (fields, watch = null) => {
      writeSlot("${SLOT}", fields);
      hubLog().append({ type: "errorWatch.set", change: { slot: watch } });
      ahead += 120_000;
      await ticks(3);
      return starts.length;
    };
    writeSlot("${SLOT}", { closed: "t" });
    await change("${SLOT}", { release: true });
    const closed = await at({ closed: "t" });
    const watcher = await at({ closed: null }, "${SLOT}");
    const free = await at({ closed: null });
    console.log(JSON.stringify({ queued, held, closed, watcher, free }));`);
  assert.deepEqual(r, { queued: 0, held: 0, closed: 0, watcher: 0, free: 1 });
});

test("a due task waits for memory: held by the throttle as any start is, its slot brought back once it clears", (t) => {
  const { home } = rested(t);
  const r = hub(home, `
    const away = (m) => hubLog().append({ type: "throttle.saved", throttle: { machines: { m } } });
    admit = (s) => (away({ level: "soft", asked: {}, away: [{ slot: s.slot, why: "held", at: 1, start: s }], ready: [] }), { held: true });
    await change("${SLOT}", { add: { kind: "work", text: "Rebase it." } });
    await till(() => starts.length);
    ahead = 120_000;
    await ticks(5);
    const held = { starts: starts.length, agents: agents("${SLOT}").length, admits };
    away({ level: "ok", asked: {}, away: [], ready: [{ slot: "${SLOT}", why: "held", at: 1, start: admits[0] }] });
    const bringing = go(["throttle", "bring", "${SLOT}"]);
    await till(() => hubLog().state().agents?.["${SLOT}"]);
    await bringing;
    const goals = hubLog().state().slots["${SLOT}"].plugins.runbook.sections[""].map((o) => o.add?.include ?? o.add?.kind);
    console.log(JSON.stringify({ held, goals, opened: first(), failed }));`);
  assert.deepEqual([r.held.starts, r.held.agents, r.held.admits.map((s) => [s.slot, s.on])], [1, 0, [[SLOT, "m"]]]);
  assert.match(r.opened, /Rebase it\./);
  assert.ok(!r.goals.flat().includes("change"), "brought back for what it holds, no Runbook added");
  assert.deepEqual(r.failed, []);
});

test("a slot whose issue has closed but whose Runbooks have tasks left is started for a message, for a task due and when its agent is lost, and may rest", (t) => {
  const { home } = rested(t);
  const r = hub(home, `
    const { restable } = await import(mod + "/hub/feature-rest.js");
    hubLog().append({ type: "agents.read", agents: { "${SLOT}": { machine: "m", address: "t99", status: "idle" } } });
    await go(["issue", "close", "demo#t1"]);
    hubLog().append({ type: "agents.read", agents: {} });
    const none = { wake: work.wakeFor("${SLOT}"), rest: restable(hubLog().state(), "${SLOT}"), lost: await work.recover("${SLOT}", "t99", { kept: {}, admit: () => ({}), say: () => {} }) };
    changeFeature("${SLOT}", "runbook", { add: { kind: "work", text: "Hand on what's left." } }, null);
    const left = { wake: work.wakeFor("${SLOT}"), rest: restable(hubLog().state(), "${SLOT}") };
    const back = work.recover("${SLOT}", "t99", { kept: { peek: () => "", take: () => {} }, admit: () => ({ held: false }), say: () => {} });
    await till(() => hubLog().state().agents?.["${SLOT}"]);
    console.log(JSON.stringify({ none, left, back: (await back).said }));`);
  assert.deepEqual(r.none, { wake: null, rest: false, lost: null });
  assert.deepEqual(r.left, { wake: { how: "resume", on: "m" }, rest: true });
  assert.match(r.back, /^(resumed|started)/);
});

test("starts of one slot at once open one agent, and a message that comes as it starts reaches it", (t) => {
  const { home } = rested(t);
  const r = hub(home, `
    claude = false;
    await change("${SLOT}", { add: { kind: "work", text: "Rebase it." } });
    const resumed = go(["slot", "resume", "${SLOT}"]);
    const woken = go(["slot", "wake", "${SLOT}"]);
    await till(() => agents("${SLOT}").length);
    ahead = 120_000;
    await ticks(10);
    const late = mail.send({ from: { name: "the user" }, to: "${SLOT}", message: "One more thing." }).state;
    claude = true;
    await till(() => typed().length);
    await Promise.all([resumed, woken]);
    await ticks(5);
    console.log(JSON.stringify({ late, agents: agents("${SLOT}").length, typed: typed(), opened: first(), pending: hubLog().state().pending, failed }));`);
  assert.equal(r.late, "queued", "sent before its Claude was up");
  assert.equal(r.agents, 1);
  assert.deepEqual(r.typed, ["From the user: One more thing."], "typed in once, and nothing it opened with again");
  assert.ok(!r.opened.includes("One more thing."));
  assert.deepEqual([r.pending, r.failed], [{}, []]);
});

test("a slot never started, given a task, starts for what its Runbooks hold, its issue's start Runbooks not added", (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  placeOn(home, "demo", "t1");
  const r = hub(home, `
    await change("${SLOT}", { use: "land", for: "demo#t1" });
    await till(() => hubLog().state().agents?.["${SLOT}"]);
    console.log(JSON.stringify({ goals: hubLog().state().slots["${SLOT}"].plugins.runbook.sections[""].map((o) => o.add.include), machine: hubLog().state().slots["${SLOT}"].machine }));`);
  assert.deepEqual(r.goals.flat().filter((x) => x === "change"), []);
  assert.equal(r.machine, "m");
});
