// A slot whose Goals for an issue have ended (each finished or removed) without landing for it: it no longer counts as
// working on that issue, while its record keeps naming it, so a landing of its own is still recorded there. On a real
// hub with real git, as a lead hands on what the user filed from its slot.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { env, MOD, slotRecord, node, startSlot } from "./helpers.js";
import { resetFake, hubRun, workHub, asAgent, landSlot, stateOf } from "./work-helpers.js";

beforeEach(resetFake);

const { closeChoices } = await import(join(MOD, "feature-close.js"));
const { groupOf } = await import(join(MOD, "shared/derive.js"));

const LEAD = "demo@lead";
const runbook = (home, slot, change) => hubRun(home, "feature", "runbook", slot, "--change", JSON.stringify(change));
const issue = (home, slug) => JSON.parse(hubRun(home, "issue", `demo#${slug}`, "--json"));
const statuses = (home, slug) => issue(home, slug).slots.map((x) => [x.slot, x.status]);
const settle = (home, slot) => execFileSync("node", [join(MOD, "hub/hub-run.js"), "land", "settle"], { cwd: home, env: { ...env(home), COORD_AS_SLOT: slot }, encoding: "utf8" }).trim();

// demo@lead leading group team, the issue x filed from it (its created Goal) with a task of the user's after it, and
// another issue z.
function filed(t) {
  const home = workHub(t);
  for (const slug of ["x", "z"]) hubRun(home, "issue", "new", slug, `Issue ${slug}`, "--repos", "demo");
  startSlot(home, "demo", "lead", "team");
  runbook(home, LEAD, { event: "created", for: "demo#x", source: "feedback" });
  runbook(home, LEAD, { add: { kind: "work", text: "Keep the group moving." } });
  hubRun(home, "group", "lead", "team", LEAD);
  assert.equal(slotRecord(home, LEAD).issue, "demo#x");
  return home;
}

for (const [how, end] of [["finished", { close: "created/do", note: "Handed on." }], ["removed", { remove: "created" }]])
  test(`an issue closes as the follower lands it, the lead's Goal for it ${how}, though the lead's slot still names it`, (t) => {
    const home = filed(t);
    runbook(home, LEAD, end);
    // Another issue started there waits behind the lead's task, so its record still names x.
    assert.equal(asAgent(home, LEAD, "start", { slug: "z", slot: LEAD, machine: "m" }).code, 0);
    assert.equal(slotRecord(home, LEAD).issue, "demo#x");
    assert.deepEqual([issue(home, "x").state, statuses(home, "x")], ["open", [[LEAD, "ended"]]]);
    assert.deepEqual(groupOf(stateOf(home), "team").issues, [], "no issue its slots work on now");
    const started = asAgent(home, LEAD, "start", { slug: "x", machine: "m" });
    assert.equal(started.code, 0, started.stderr);
    assert.match(started.stdout, /demo@x: started on m, a new slot in the group team/, "never the slot that's done with it");
    assert.equal(issue(home, "x").state, "held");
    assert.equal(closeChoices(stateOf(home), { slot: "demo@x" }, [], []).issue?.slug, "x", "the follower is its last open slot");
    landSlot(home, "demo@x");
    assert.match(settle(home, "demo@x"), /^demo#x is closed: demo@x landed it\./);
  });

test("a slot still on a Goal for an issue keeps it open as another lands it", (t) => {
  const home = filed(t);
  assert.equal(asAgent(home, LEAD, "start", { slug: "x", group: "default", machine: "m" }).code, 0);
  landSlot(home, "demo@x");
  assert.match(settle(home, "demo@x"), /^demo#x stays open: demo@lead still works on it\./);
});

test("a slot whose Goals for an issue ended still holds it while its landing is to come, and its landing outside any Goal is recorded on it", (t) => {
  const home = filed(t);
  const status = () => statuses(home, "x")[0][1];
  const landing = (record) => node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); writeSlot("${LEAD}", { landing: ${JSON.stringify(record)} }); console.log("{}");`);
  runbook(home, LEAD, { close: "created/do" });
  assert.equal(status(), "ended");
  const w = node(home, `const { wakeFor } = await import(mod + "/hub/work.js"); console.log(JSON.stringify(wakeFor("${LEAD}")));`);
  assert.deepEqual([w.how, w.issue], ["resume", "demo#x"], "a message still starts it");
  // The land Runbook its agent adds for what it committed, for no issue of its own.
  runbook(home, LEAD, { use: "land", goal: "What's left" });
  assert.equal(status(), "stopped", "its land Step would land for x");
  runbook(home, LEAD, { remove: "land" });
  assert.equal(status(), "ended");
  for (const state of ["waiting", "rebase", "pr"]) {
    landing({ method: "push", state, issue: "demo#x", at: "2026-12-27T00:00:00.000Z" });
    assert.equal(status(), "stopped", `its landing is ${state}`);
  }
  landing(null);
  assert.equal(landSlot(home, LEAD).method, "push");
  assert.equal(slotRecord(home, LEAD).landing.issue, "demo#x");
  assert.match(settle(home, LEAD), /^demo#x is closed: demo@lead landed it\./);
});

test("a slot from before Goals, its Runbook holding none for its issue, still works on it", (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "old", "Issue old", "--repos", "demo");
  startSlot(home, "demo", "old");
  runbook(home, "demo@old", { add: { kind: "work", text: "Go on." } });
  assert.deepEqual([issue(home, "old").state, statuses(home, "old")], ["held", [["demo@old", "stopped"]]]);
});

test("a follower on a task it added itself, its Goal for the issue finished, still works on it: its comment tells no lead that no slot does", (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "x", "Issue x", "--repos", "demo");
  startSlot(home, "demo", "lead", "team");
  hubRun(home, "group", "lead", "team", LEAD);
  // What the user may bind: an issue's start gives its slot no Goal but to look, its agent adding the work itself.
  for (const [bind, on] of [["orient", ["start", "agent"]], ["change", []]]) hubRun(home, "feature", "templates", "hub", "--change", JSON.stringify({ bind, on }));
  const as = (type, body) => {
    const r = asAgent(home, "demo@x", type, body);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  const started = asAgent(home, LEAD, "start", { slug: "x", machine: "m" });
  assert.equal(started.code, 0, started.stderr);
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "agents.read", agents: { "demo@x": { machine: "m", address: "t1", status: "working", turn: 1 } } }); console.log("{}");`);
  const status = () => {
    const s = stateOf(home);
    const { issues, slots } = groupOf(s, "team");
    return { issue: statuses(home, "x"), group: slots.find((x) => x.slot === "demo@x").status, on: issues.map((i) => i.id) };
  };
  const working = { issue: [["demo@x", "working"]], group: "working", on: ["demo#x"] };
  as("step", { close: true, note: "Fresh." });
  as("step", { change: { add: { id: "check", kind: "work", text: "Check it." } } });
  assert.match(as("step", {}), /^Your current Step, check:/);
  const told = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const sent = [];
    const r = await runHere(["issue", "comment", "x", "checked"], { as: "demo@x", methods: { send: (m) => (sent.push([m.to, m.message]), { state: "delivered" }) } });
    console.log(JSON.stringify({ code: r.code, sent }));`);
  assert.deepEqual(told, { code: 0, sent: [] }, "told to nobody: the one slot on it wrote it");
  assert.deepEqual(status(), working);
  as("step", { close: true });
  assert.deepEqual(status().issue, [["demo@x", "ended"]], "its last task for it done");
});
