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
  change(home, ...["a", "b", "d"].map((s) => [`demo@${s}`, work("build")]));
  change(home, ["demo@c", work("build")], ["demo@c", { hold: true }]);
  const agents = { [LEAD]: "done", "demo@a": "idle", "demo@b": "blocked", "demo@c": "idle", "demo@d": "working" };
  const r = texts(steps(home, [{ at: 0, agents }, { at: 10 }, { at: 20 }, { at: 30, agents: { ...agents, "demo@d": ["idle", 2] } }, { at: 40 }]));
  assert.deepEqual(r.map((x) => x.length), [0, 1, 0, 0, 1]);
  assert.match(r[1][0], /^Followers need you:/);
  assert.match(r[1][0], /- demo@a \(demo#a\): its agent stopped with its task unfinished: build \(Do build\.\)/);
  assert.match(r[1][0], /- demo@b \(demo#b\): its agent is blocked on a prompt in its terminal/);
  assert.match(r[1][0], /- demo@c \(demo#c\): waits for the user to approve its Runbook/);
  assert.doesNotMatch(r[1][0], /demo@d/);
  assert.match(r[4][0], /^A follower needs you:\n- demo@d /);
});

test("a follower that rests on the same task again is told only once it has stood a while; on its next task, at once", (t) => {
  const home = group(t, ["a"]);
  change(home, ["demo@a", work("one")], ["demo@a", work("two")]);
  const at = (s, turn) => ({ [LEAD]: "idle", "demo@a": [s, turn] });
  const r = texts(steps(home, [
    { at: 0, agents: at("done", 1) }, { at: 10 },
    { at: 20, agents: at("working", 1) }, { at: 30, agents: at("done", 2) }, { at: 60 }, { at: 640 },
    { at: 650, agents: at("working", 2) }, { at: 660, before: [["demo@a", { close: "one" }], ["demo@a", { begin: "two" }]], agents: at("done", 3) }, { at: 670 },
  ]));
  assert.deepEqual(r.map((x) => x.length), [0, 1, 0, 0, 0, 1, 0, 0, 1]);
  assert.match(r[8][0], /two \(Do two\.\)/);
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
  const agents = { [LEAD]: "idle", "demo@a": "idle", "demo@b": "idle" };
  const lead = (slot) => `log.append({ type: "group.saved", name: "team", group: { ...log.state().groups.team, lead: ${JSON.stringify(slot)} } });`;
  const r = steps(home, [{ at: 0, agents }, { at: 10 }, { at: 20, js: lead("demo@b") }, { at: 30 }, { at: 40, js: lead(null) }, { at: 60 }]);
  assert.deepEqual(r.map((x) => x.sent.map((m) => m.to)), [[], [LEAD], [], ["demo@b"], [], []]);
  assert.match(r[3].sent[0].text, /- demo@a /);
  const gone = group(t, ["a"]);
  change(gone, ["demo@a", work("build")]);
  const { rested, text } = node(gone, `
    const { dropSlot } = await import(mod + "/worker/groups.js"); dropSlot("demo@a");
    const { hubLog } = await import(mod + "/worker/hub-log.js"); const { startable } = await import(mod + "/hub/work.js");
    (await import(mod + "/worker/issues.js")).close("demo#lead", {});
    const { stepText } = await import(mod + "/shared/feature-runbook.js");
    console.log(JSON.stringify({ rested: startable("${LEAD}"), text: stepText({ template: null, held: false, sections: { "": [{ add: { id: "x", kind: "work", text: "x" }, after: null }] }, states: { x: { state: "done" } }, next: 1 }, hubLog().state(), "${LEAD}") }));`);
  assert.equal(rested, false);
  assert.match(text, /With nothing left, end your turn\.$/);
  assert.deepEqual(steps(gone, [{ at: 0, agents: { [LEAD]: "idle" } }, { at: 60 }]).flatMap((x) => [...x.sent, ...x.started]), []);
});
