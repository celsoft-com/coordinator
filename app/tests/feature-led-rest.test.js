// A lead's Runbook and its rest while its followers work (shared/feature-runbook.js stepText, hub/feature-led.js,
// hub/feature-rest.js): what closing its last task answers, and how one shut down for resting is told and started again.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { node, slotRecord } from "./helpers.js";
import { resetFake, asAgent } from "./work-helpers.js";
import { LEAD, group, change, work, wait, steps, texts } from "./led-helpers.js";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";

beforeEach(resetFake);

test("closing its last task answers a lead with how its followers stand, not to end its turn, and what it lists isn't told again", (t) => {
  const home = group(t, ["a", "b"]);
  change(home, [LEAD, work("hand-out")], ["demo@a", work("build")], ["demo@b", wait("plan")]);
  node(home, `(await import(mod + "/worker/hub-log.js")).hubLog().append({ type: "agents.read", agents: { "demo@a": { machine: "m", address: "t2", status: "working" }, "demo@b": { machine: "m", address: "t3", status: "idle" } } }); console.log("{}");`);
  const r = asAgent(home, LEAD, "step", { close: true });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /You lead 2 followers with work open, so look after them before you end your turn\.\nThese need you:\n- demo@b \(demo#b\): waits for the user to press Approve: plan \(Update plan\.\)\nAt work: demo@a\.\n/);
  assert.doesNotMatch(r.stdout, /With nothing left, end your turn/);
  const again = texts(steps(home, [{ at: 0, agents: { [LEAD]: "idle", "demo@a": "working", "demo@b": "idle" } }, { at: 60 }]));
  assert.deepEqual(again, [[], []]);
  // A lead that waits on the user itself is told the same.
  change(home, [LEAD, wait("mine")]);
  const waiting = asAgent(home, LEAD, "step", {});
  assert.match(waiting.stdout, /^Nothing in your Runbook is yours to do now\.[\s\S]*You lead 2 followers[\s\S]*Then end your turn/);
  assert.match(asAgent(home, "demo@b", "step", {}).stdout, /\nEnd your turn:/, "a follower's answer is as it was");
});

test("a lead asked for its handoff is told only once it's shut down, by a message that starts it, tried again until it comes up; its issue closed or not", (t) => {
  const home = group(t, ["a"]);
  change(home, ["demo@a", work("build")], [LEAD, { ask: "rested 55 minutes" }, "rest"]);
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); const i = await import(mod + "/worker/issues.js"); i.close("demo#lead", {}); console.log("{}");`);
  const r = steps(home, [
    { at: 0, agents: { [LEAD]: "done", "demo@a": "idle" } },
    { at: 30 },
    { at: 40, before: [[LEAD, { rested: true }, "rest"]] },
    { at: 50, agents: { "demo@a": "idle" } },
    { at: 60 }, { at: 170 }, { at: 185 }, { at: 780 }, { at: 790 },
    { at: 800, agents: { "demo@a": "idle", [LEAD]: "working" } }, { at: 3000 },
  ]);
  assert.deepEqual(r.map((x) => x.sent.map((m) => m.state)), [[], [], [], ["queued"], [], [], [], [], [], [], []], "nothing typed into an agent about to end");
  assert.deepEqual(r.map((x) => x.started), [[], [], [], [], [], [], [[LEAD, false]], [], [[LEAD, true]], [], []]);
  assert.deepEqual(node(home, `const { wakeFor } = await import(mod + "/hub/work.js"); const { hubLog } = await import(mod + "/worker/hub-log.js"); const s = hubLog().state(); console.log(JSON.stringify(wakeFor("${LEAD}", { ...s, agents: {} })));`), { how: "resume", on: "m" });
});

test("a lead with something it hasn't been told isn't asked for its handoff", (t) => {
  const home = group(t, ["a"]);
  change(home, ["demo@a", work("build")]);
  const r = node(home, `
    const { rester } = await import(mod + "/hub/feature-rest.js"); const { hubLog } = await import(mod + "/worker/hub-log.js"); const { changeFeature } = await import(mod + "/worker/records.js");
    const log = hubLog(); const typed = []; const rest = rester();
    const look = (min) => rest({ state: log.state(), now: min * 60000, deliver: (a) => typed.push([min, a]) });
    log.append({ type: "agents.read", agents: { "${LEAD}": { machine: "m", address: "t1", status: "idle" }, "demo@a": { machine: "m", address: "t2", status: "idle", turn: 1 } } });
    look(0); look(56);
    const { listed } = await import(mod + "/hub/feature-led.js"); listed("${LEAD}");
    look(57);
    console.log(JSON.stringify(typed.filter(([, a]) => a === "t1")));`);
  assert.deepEqual(r, [[57, "t1"]]);
});

test("what a lead was told goes with the lead, and only the hub writes it", (t) => {
  const home = group(t, ["a"]);
  change(home, ["demo@a", { lead: LEAD, keys: ["x"] }, "led"]);
  assert.throws(() => node(home, `const { changeFeature } = await import(mod + "/worker/records.js"); changeFeature("demo@a", "led", { lead: "${LEAD}", keys: [] }, "demo@a");`), /Only the user can/);
  node(home, `const { dropSlot } = await import(mod + "/worker/groups.js"); dropSlot("${LEAD}"); console.log("{}");`);
  assert.equal(slotRecord(home, "demo@a").plugins.led.lead ?? null, null);
});

test("no wake-up is a lead's to set up: its Runbook has none", () => {
  assert.ok(!SHIPPED.lead.items.some((x) => x.with?.action === "wake"));
});
