// A lead told as a follower needs it (shared/feature-led.js, hub/feature-led.js): which one and why, each thing once,
// several together, once the lead rests; none of it once its followers are closed. The hub's own watcher on a real hub's
// State, the clock and its agents' status given.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { node } from "./helpers.js";
import { resetFake } from "./work-helpers.js";
import { LEAD, group, change, work, wait, steps, texts } from "./led-helpers.js";

beforeEach(resetFake);

test("a resting lead is told within seconds which follower stopped and what it waits for, once, never while it works", (t) => {
  const home = group(t, ["a"]);
  change(home, ["demo@a", work("build")], ["demo@a", wait("sites", { label: "Update sites" })], ["demo@a", { close: "build" }]);
  const agents = { [LEAD]: "idle", "demo@a": "done" };
  const r = steps(home, [
    { at: 0, agents: { ...agents, [LEAD]: "working" } },
    { at: 20 },
    { at: 30, agents },
    { at: 40 },
    { at: 200 },
    { at: 400, agents: { ...agents, "demo@a": "working" } },
    { at: 410, agents: { ...agents, "demo@a": ["done", 2] } },
    { at: 430 },
  ]);
  assert.deepEqual(r.map((x) => x.sent.length), [0, 0, 1, 0, 0, 0, 0, 0], "held while the lead works, then told once, its follower's next turns no news");
  const [m] = r[2].sent;
  assert.deepEqual([m.from, m.to, m.state], ["coordinator", LEAD, "delivered"]);
  assert.match(m.text, /^A follower needs you:\n- demo@a \(demo#a\): waits for the user to press Update sites: sites \(Update sites\.\)\n/);
  assert.match(m.text, /set no wake-up/);
});

test("several followers that need a lead go in one message; what comes later is told on its own", (t) => {
  const home = group(t, ["a", "b", "c", "d"]);
  change(home, ...["b", "d"].map((s) => [`demo@${s}`, work("build")]));
  change(home, ["demo@a", wait("sites")], ["demo@c", work("build")], ["demo@c", { hold: true }]);
  const agents = { [LEAD]: "done", "demo@a": "idle", "demo@b": "blocked", "demo@c": "idle", "demo@d": "working" };
  const r = texts(steps(home, [{ at: 0, agents }, { at: 10 }, { at: 20 }, { at: 30, agents: { ...agents, "demo@d": ["blocked", 2] } }, { at: 40 }]));
  assert.deepEqual(r.map((x) => x.length), [0, 1, 0, 0, 1]);
  assert.match(r[1][0], /^Followers need you:/);
  assert.match(r[1][0], /- demo@a \(demo#a\): waits for the user to press Approve: sites \(Update sites\.\)/);
  assert.match(r[1][0], /- demo@b \(demo#b\): its agent is blocked on a prompt in its terminal/);
  assert.match(r[1][0], /- demo@c \(demo#c\): waits for the user to approve its Runbook/);
  assert.doesNotMatch(r[1][0], /demo@d/);
  assert.match(r[4][0], /^A follower needs you:\n- demo@d /);
});

test("a follower resting on its task is told once, after 15 minutes with nothing of its own running, and again only after another turn left it so as long", (t) => {
  const home = group(t, ["a"]);
  change(home, ["demo@a", work("one")]);
  const at = (s, turn) => ({ [LEAD]: "idle", "demo@a": [s, turn] });
  const r = texts(steps(home, [
    { at: 0, agents: at("done", 1) }, { at: 60 }, { at: 890 }, { at: 900 }, { at: 2000 }, { at: 9000 },
    { at: 9010, agents: at("working", 1) }, { at: 9020, agents: at("done", 2) }, { at: 9900 }, { at: 9920 }, { at: 20000 },
  ]));
  assert.deepEqual(r.map((x) => x.length), [0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]);
  assert.match(r[3][0], /^A follower needs you:\n- demo@a \(demo#a\): its agent stopped with its task unfinished: one \(Do one\.\)\n/);
});

test("a follower resting while its own command still runs isn't told, nor as the command ends and wakes it; one whose command never ends is told after an hour", (t) => {
  const home = group(t, ["a"]);
  change(home, ["demo@a", work("one")]);
  const at = (...a) => ({ [LEAD]: "idle", "demo@a": a });
  const r = texts(steps(home, [
    { at: 0, agents: at("done", 1, true) }, { at: 1200 }, { at: 2400 },
    { at: 2410, agents: at("done", 1) }, { at: 2420 }, { at: 2430, agents: at("working", 1) },
    { at: 2440, agents: at("done", 2, true) }, { at: 6000 }, { at: 6050 }, { at: 9000 },
  ]));
  assert.deepEqual(r.map((x) => x.length), [0, 0, 0, 0, 0, 0, 0, 0, 1, 0]);
  assert.match(r[8][0], /its agent stopped with its task unfinished, a program it started still running: one /);
});

test("what's told at once of a follower leaves its resting for later, and what it was told before isn't told again", (t) => {
  const home = group(t, ["a"]);
  // Failed as the hub fails it, with no landing really run.
  const failed = [["demo@a", { add: { id: "go", kind: "action", text: "Land it.", with: { action: "land" } } }], ["demo@a", { begin: "go" }], ["demo@a", { fail: "go", why: "2 tests fail" }], ["demo@a", { begin: "fix-2" }]];
  const r = texts(steps(home, [{ at: 0, before: failed, agents: { [LEAD]: "idle", "demo@a": "done" } }, { at: 10 }, { at: 100 }, { at: 910 }, { at: 2000 }]));
  assert.deepEqual(r.map((x) => x.length), [0, 1, 0, 1, 0]);
  assert.match(r[1][0], /- demo@a \(demo#a\): its landing failed: 2 tests fail\n/);
  assert.match(r[3][0], /- demo@a \(demo#a\): its agent stopped with its task unfinished: fix-2 /);
});

test("a landing that failed is told with why; one waiting its turn, a rebase, a follower whose agent is starting, or one out of reach isn't", (t) => {
  const home = group(t, ["a", "b", "c"]);
  // Failed as the hub fails it, with no landing really run.
  const failed = (slot) => [[slot, { add: { id: "go", kind: "action", text: "Land it.", with: { action: "land" } } }], [slot, { begin: "go" }], [slot, { fail: "go", why: "2 tests fail" }]];
  change(home, ["demo@c", work("build")]);
  const landing = (state) => ({ method: "push", state, at: "2026-12-27T00:00:00.000Z" });
  const r = texts(steps(home, [
    { at: 0, before: [...failed("demo@a"), ...failed("demo@b")], landing: ["demo@b", landing("rebase")], agents: { [LEAD]: "idle", "demo@a": "working", "demo@b": "working" } },
    { at: 10 },
    { at: 60, agents: { [LEAD]: "idle", "demo@a": "working", "demo@b": "working", "demo@c": "unreachable" } },
    { at: 400 },
    { at: 410, agents: { [LEAD]: "idle", "demo@a": "working", "demo@b": "working" } },
    { at: 420 },
    { at: 600 },
  ]));
  assert.deepEqual(r.map((x) => x.length), [0, 1, 0, 0, 0, 0, 1]);
  assert.match(r[1][0], /^A follower needs you:\n- demo@a \(demo#a\): its landing failed: 2 tests fail\n/);
  assert.match(r[6][0], /- demo@c \(demo#c\): no agent runs for its task: build/, "one that never came up is told in the end");
});

test("a lead whose followers are all closed, or that leads none, is left to rest; a new lead is told what the last one was", (t) => {
  const home = group(t, ["a", "b"]);
  change(home, ...["a", "b"].map((s) => [`demo@${s}`, work("build")]));
  const agents = { [LEAD]: "idle", "demo@a": "blocked", "demo@b": "idle" };
  const lead = (slot) => `log.append({ type: "group.saved", name: "team", group: { ...log.state().groups.team, lead: ${JSON.stringify(slot)} } });`;
  const r = steps(home, [{ at: 0, agents }, { at: 10 }, { at: 20, js: lead("demo@b") }, { at: 30 }, { at: 40, js: lead(null) }, { at: 60 }]);
  assert.deepEqual(r.map((x) => x.sent.map((m) => m.to)), [[], [LEAD], [], ["demo@b"], [], []]);
  assert.match(r[3].sent[0].text, /- demo@a /);
  const gone = group(t, ["a"]);
  change(gone, ["demo@a", work("build")]);
  const { rested, text } = node(gone, `
    const { dropSlot } = await import(mod + "/worker/groups.js"); dropSlot("demo@a");
    const { hubLog } = await import(mod + "/worker/hub-log.js"); const { startable } = await import(mod + "/hub/work.js");
    const issues = await import(mod + "/worker/issues.js"); for (const i of ["demo#lead", "demo#a"]) issues.close(i, {});
    const { stepText } = await import(mod + "/shared/feature-runbook.js");
    console.log(JSON.stringify({ rested: startable("${LEAD}"), text: stepText({ template: null, held: false, sections: { "": [{ add: { id: "x", kind: "work", text: "x" }, after: null }] }, states: { x: { state: "done" } }, next: 1 }, hubLog().state(), "${LEAD}") }));`);
  assert.equal(rested, false);
  assert.match(text, /With nothing left, end your turn\.$/);
  assert.deepEqual(steps(gone, [{ at: 0, agents: { [LEAD]: "idle" } }, { at: 60 }]).flatMap((x) => [...x.sent, ...x.started]), []);
});

const issue = (slug, more = "") => `const i = await import(mod + "/worker/issues.js"); i.create({ slug: "${slug}", title: "Issue ${slug}", repos: ["demo"] }); ${more}`;

test("a lead with no follower is told once of an open issue in its repo no slot has been on for 15 minutes, and started for it when it has rested, its own work done or not", (t) => {
  const home = group(t, []);
  node(home, `(await import(mod + "/worker/issues.js")).close("demo#lead", {}); console.log("{}");`);
  const r = steps(home, [
    { at: 0, agents: { [LEAD]: "idle" } },
    { at: 3300, before: [[LEAD, { ask: "rested 55 minutes" }, "rest"], [LEAD, { rested: true }, "rest"]], agents: {} },
    { at: 3310, js: issue("lost") },
    { at: 4000 },
    { at: 4220 },
    { at: 4230 }, { at: 4400 }, { at: 9000, before: [[LEAD, { given: true }, "rest"]], agents: { [LEAD]: "idle" } }, { at: 20000 },
    { at: 20010, js: issue("later") }, { at: 21000 }, { at: 30000 },
  ]);
  assert.deepEqual(r.map((x) => x.sent.map((m) => [m.to, m.state])), [[], [], [], [], [[LEAD, "queued"]], [], [], [], [], [], [[LEAD, "delivered"]], []]);
  assert.match(r[4].sent[0].text, /^An open issue has no slot working on it:\n- demo#lost: Issue lost\nDecide for each: `start` it/);
  assert.match(r[10].sent[0].text, /:\n- demo#later: Issue later\n/, "only the one it wasn't told of");
  assert.deepEqual(r[6].started, [[LEAD, false]], "tried again by itself when it didn't come up");
  assert.deepEqual(node(home, `const { wakeFor } = await import(mod + "/hub/work.js"); const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(wakeFor("${LEAD}", { ...hubLog().state(), agents: {} })));`), { how: "resume", on: "m" }, "the message starts it, once told too");
});

test("an issue that waits on another, or one a slot is on or holds for later, aren't told; one its slot's closing left is, once, though it had a slot since, to one lead of the repo's alone", (t) => {
  const home = group(t, ["a", "b"]);
  change(home, ["demo@a", work("build")], ["demo@b", work("build")]);
  const agents = { [LEAD]: "idle", "demo@a": "working", "demo@b": "working" };
  const drop = (slot) => `(await import(mod + "/worker/groups.js")).dropSlot("${slot}");`;
  node(home, `const groups = await import(mod + "/worker/groups.js"); const { hubLog } = await import(mod + "/worker/hub-log.js"); const { placeSlot } = await import(mod + "/hub/work.js");
    groups.create({ name: "zeta" }); const lead = placeSlot("demo", "zeta", "z");
    hubLog().append({ type: "group.saved", name: "zeta", group: { ...hubLog().state().groups.zeta, lead } }); console.log("{}");`);
  const r = steps(home, [
    { at: 0, agents, js: issue("waits", 'i.block("demo#waits", "demo#a");') },
    { at: 1, js: issue("queued"), before: [["demo@a", { use: "change", for: "queued" }]] },
    { at: 5000 },
    { at: 5010, js: drop("demo@b"), agents: { [LEAD]: "idle", "demo@a": "working" } },
    { at: 5800 }, { at: 5920 },
    { at: 5930, js: 'const { placeSlot } = await import(mod + "/hub/work.js"); const { writeSlot } = await import(mod + "/worker/records.js"); const s = placeSlot("demo", "team", "b2"); (await import(mod + "/worker/issues.js")).workOn(s, "demo#b"); writeSlot(s, { machine: "m" });' },
    { at: 5940, js: drop("demo@b2") },
    { at: 9000 },
  ]);
  assert.deepEqual(r.map((x) => x.sent.map((m) => m.to)), [[], [], [], [], [], [LEAD], [], [], []]);
  assert.match(r[5].sent[0].text, /^An open issue has no slot working on it:\n- demo#b: Issue b\n/);
});

test("an issue a follower holds a task of its own for, behind another issue's Goal, isn't told as one no slot is on until that task is done", (t) => {
  const home = group(t, ["a"]);
  node(home, `${issue("mine", 'i.close("demo#a", {});')} i.create({ slug: "next", title: "Issue next", repos: ["demo"] }); console.log("{}");`);
  change(home, ["demo@a", { use: "orient", for: "mine" }], ["demo@a", { close: "orient/look" }], ["demo@a", work("one")], ["demo@a", work("two")], ["demo@a", { use: "change", for: "next", next: true }], ["demo@a", { close: "one" }]);
  assert.equal(node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state().slots["demo@a"].issue));`), "demo#next", "its record moved on");
  const r = steps(home, [{ at: 0, agents: { [LEAD]: "idle", "demo@a": "working" } }, { at: 1000 }, { at: 1010, before: [["demo@a", { skip: "two", why: "Not needed." }]] }, { at: 2000 }]);
  assert.deepEqual(r.map((x) => x.sent.length), [0, 0, 0, 1]);
  assert.match(r[3].sent[0].text, /^An open issue has no slot working on it:\n- demo#mine: Issue mine\n/);
});
