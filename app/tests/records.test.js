// Slot records: stage, landing, properties and badges kept per slot on its machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, node, makeHub, env, MOD, freePort } from "./helpers.js";

test("properties and badges are set by name, replaced in place, and cleared without a value", (t) => {
  const home = scratch(t);
  const r = node(home, `
    const r = await import(mod + "/worker/records.js");
    const log = (await import(mod + "/worker/hub-log.js")).hubLog();
    log.append({ type: "repos.set", repos: ["org/demo"] });
    log.append({ type: "group.saved", name: "t1", group: { repos: ["demo"], lead: null, created: "t", follower_requests: [] } });
    r.setProperty("demo@t1", { name: "Preview", value: "x.example.com", link: "https://x.example.com" });
    r.setProperty("demo@t1", { name: "Version", value: "0.1" });
    r.setProperty("demo@t1", { name: "Preview", value: "y.example.com" });
    r.setBadge("demo@t1", { name: "release", label: "Publishing", tone: "info" });
    r.setBadge("demo@t1", { name: "review", label: "Needs review", tone: "danger" });
    r.setBadge("demo@t1", { name: "review" });
    r.setProperty("demo@t1", { name: "Version" });
    console.log(JSON.stringify(r.readSlot("demo@t1")));`);
  assert.deepEqual(r.properties.map((p) => [p.name, p.value, p.link ?? null]), [["Preview", "y.example.com", null]]);
  assert.deepEqual(r.badges.map((b) => [b.label, b.tone]), [["Publishing", "info"]]);
});

test("a slot with no record reads empty", (t) => {
  const home = scratch(t);
  const r = node(home, `const r = await import(mod + "/worker/records.js"); console.log(JSON.stringify(r.readSlot("demo@t9")));`);
  assert.deepEqual([r.stage, r.landing, r.properties, r.badges], [null, null, [], []]);
});

test("a slot shows its landing's stage when that's newer than its agent's own, else the agent's", async () => {
  const { keptStage } = await import(MOD + "/worker/records.js");
  assert.deepEqual(keptStage({}), { name: "", text: "" });
  assert.deepEqual(keptStage({ stage: { name: "building", text: "x", at: "2" } }), { name: "building", text: "x" });
  assert.deepEqual(keptStage({ stage: { name: "building", text: "x", at: "1" }, landing: { state: "pr", at: "2" } }), { name: "pr", text: "" });
  assert.deepEqual(keptStage({ stage: { name: "fixing_review", text: "y", at: "3" }, landing: { state: "pr", at: "2" } }), { name: "fixing_review", text: "y" });
  assert.deepEqual(keptStage({ landing: { state: "closed", at: "2" } }), { name: "", text: "" });
});

// A hub whose list has org/demo and whose group t1 holds it, so demo@t1 is a slot State can name.
const DEMO = `
    const log = (await import(mod + "/worker/hub-log.js")).hubLog();
    log.append({ type: "repos.set", repos: ["org/demo"] });
    log.append({ type: "group.saved", name: "t1", group: { repos: ["demo"], lead: null, created: "t", follower_requests: [] } });`;

test("a slot's task list: ids start at 1 and only go up, never reused after a removal; text and done change; empty text and unknown ids are refused, writing nothing", (t) => {
  const home = scratch(t);
  const r = node(home, `${DEMO}
    const r = await import(mod + "/worker/records.js");
    const refused = (f) => { const seq = log.state().seq; try { f(); return null; } catch (e) { return { message: e.message, code: e.code, wrote: log.state().seq !== seq }; } };
    r.setTask("demo@t1", { text: "Write the test" });
    r.setTask("demo@t1", { text: "  Build it  " });
    r.setTask("demo@t1", { text: "Ship it" });
    r.setTask("demo@t1", { id: 3, remove: true });
    const after = r.setTask("demo@t1", { text: "Ship it, again" });
    r.setTask("demo@t1", { id: 1, text: "Write the tests" });
    const out = {
      after,
      emptyAdd: refused(() => r.setTask("demo@t1", { text: "   " })),
      noText: refused(() => r.setTask("demo@t1", {})),
      emptyEdit: refused(() => r.setTask("demo@t1", { id: 1, text: "" })),
      unknown: refused(() => r.setTask("demo@t1", { id: 3, remove: true })),
      notSlot: refused(() => r.setTask("nope@t1", { text: "x" })),
    };
    const { apply } = await import(mod + "/shared/state.js");
    const s = log.state();
    out.replayed = apply(s, { type: "slot.task", slot: "demo@t1", id: 99, remove: true, seq: s.seq + 1, at: "t", schema: 99 }).slots["demo@t1"].tasks;
    // A tick from before tasks done were removed replays as it was applied.
    out.old = apply(s, { type: "slot.task", slot: "demo@t1", id: 2, done: true, seq: s.seq + 1, at: "t" }).slots["demo@t1"].tasks.items.find((x) => x.id === 2).done;
    out.tasks = r.readSlot("demo@t1").tasks;
    console.log(JSON.stringify(out));`);
  assert.deepEqual(r.after.items.map((x) => x.id), [1, 2, 4], "T3 removed, and the next is T4, not T3 again");
  assert.deepEqual(r.tasks.next, 5);
  assert.deepEqual(r.tasks.items.map((x) => [x.id, x.text]), [[1, "Write the tests"], [2, "Build it"], [4, "Ship it, again"]]);
  assert.ok(r.tasks.items.every((x) => !("done" in x)), "a task is never ticked: done, it's removed");
  assert.equal(r.old, true);
  assert.ok(r.tasks.items.every((x) => typeof x.at === "string"));
  for (const k of ["emptyAdd", "noText", "emptyEdit"]) assert.deepEqual(r[k], { message: "A task needs its text.", code: 2, wrote: false }, k);
  assert.deepEqual(r.unknown, { message: "demo@t1 has no task T3.", code: 2, wrote: false });
  assert.ok(r.notSlot && !r.notSlot.wrote, "a slot State can't name is refused by the schema");
  assert.deepEqual(r.replayed, r.tasks, "applied off the hub (not strict), an Event that couldn't be appended changes nothing");
});

test("a slot's task moved onto another takes its place, down or up, and stays there; an unknown one is refused", (t) => {
  const home = scratch(t);
  const r = node(home, `${DEMO}
    const r = await import(mod + "/worker/records.js");
    for (const text of ["One", "Two", "Three", "Four"]) r.setTask("demo@t1", { text });
    const ids = () => r.readSlot("demo@t1").tasks.items.map((x) => x.id);
    const out = {};
    r.setTask("demo@t1", { id: 1, to: 3 });
    out.down = ids();
    r.setTask("demo@t1", { id: 4, to: 2 });
    out.up = ids();
    try { r.setTask("demo@t1", { id: 1, to: 9 }); } catch (e) { out.refused = e.message; }
    out.after = ids();
    console.log(JSON.stringify(out));`);
  assert.deepEqual(r.down, [2, 3, 1, 4], "dragged down onto T3: just after it, where T3 was");
  assert.deepEqual(r.up, [4, 2, 3, 1], "dragged up onto T2: where T2 was");
  assert.equal(r.refused, "demo@t1 has no task T9.");
  assert.deepEqual(r.after, r.up, "a refused move changes nothing");
});

test("coord slot task: the mod's request through the hub's API keeps the slot's tasks, and an agent keeps its own slot's through its bus; a task the user adds is told to its agent by its id alone", async (t) => {
  const home = scratch(t);
  makeHub(home);
  node(home, `${DEMO} console.log("{}");`);
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ "demo@t1": execFileSync("sh", ["-c", "printf agent-token | shasum -a 256 | cut -d' ' -f1"], { encoding: "utf8" }).trim() }));
  const port = freePort();
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const sent = [];
    const s = await a.listen(() => {}, () => true, () => ({ send: (m) => sent.push(m) }));
    const user = (args) => fetch(made.url + "/coord", { method: "POST", headers: { authorization: "Bearer " + made.token }, body: JSON.stringify({ args }) }).then((r) => r.json());
    const bus = (type, body) => fetch(made.url + "/bus", { method: "POST", headers: { authorization: "Bearer agent-token" }, body: JSON.stringify({ type, body }) }).then((r) => r.json());
    const out = { sent };
    out.add = await user(["slot", "task", "demo@t1", "--text", "Write the test", "--json"]);
    out.add2 = await user(["slot", "task", "demo@t1", "--text", "--looks like a flag", "--json"]);
    out.edit = await user(["slot", "task", "demo@t1", "--id", "2", "--text", "Build it", "--json"]);
    out.remove = await user(["slot", "task", "demo@t1", "--id", "1", "--remove", "--json"]);
    out.unknown = await user(["slot", "task", "demo@t1", "--id", "7", "--remove", "--json"]);
    out.empty = await user(["slot", "task", "demo@t1", "--text", " ", "--json"]);
    out.agent = await bus("task", { text: "Issue popup: issue-popup" });
    out.agentAdds = await bus("task", { text: "Second of its own" });
    out.agentMoves = await bus("task", { id: 4, to: 3 });
    out.agentDone = await bus("task", { id: 3, remove: true });
    out.quick = a.quick(["slot", "task"]);
    s.forEach((x) => x.close());
    console.log(JSON.stringify(out));`], { env: { ...env(home), COORD_API_PORT: port }, encoding: "utf8" }).trim().split("\n").pop());
  for (const k of ["add", "add2", "edit", "remove"]) assert.equal(r[k].code, 0, `${k}: ${r[k].stderr}`);
  assert.ok(r.quick, "answered inside the hub's server");
  assert.deepEqual(JSON.parse(r.add.stdout).items.map((x) => [x.id, x.text]), [[1, "Write the test"]]);
  assert.deepEqual(JSON.parse(r.remove.stdout), { next: 3, items: [{ id: 2, text: "Build it", at: JSON.parse(r.edit.stdout).items[1].at }] });
  assert.deepEqual([r.unknown.code, r.unknown.stderr.trim()], [2, "demo@t1 has no task T7."]);
  assert.deepEqual([r.empty.code, r.empty.stderr.trim()], [2, "A task needs its text."]);
  assert.equal(r.agent.code, 0, r.agent.stderr);
  assert.deepEqual(JSON.parse(r.agentMoves.stdout).items.map((x) => x.id), [2, 4, 3], "its agent moves its own");
  assert.deepEqual(JSON.parse(r.agentDone.stdout).items.map((x) => [x.id, x.text]), [[2, "Build it"], [4, "Second of its own"]], "its agent adds its own, and removes it once done");
  const state = node(home, `const log = (await import(mod + "/worker/hub-log.js")).hubLog(); console.log(JSON.stringify(log.state().slots["demo@t1"].tasks));`);
  assert.deepEqual(state.items.map((x) => x.text), ["Build it", "Second of its own"], "kept in the hub's State, in its order");
  assert.deepEqual(r.sent, [1, 2].map((n) => ({ from: { name: "coordinator" }, to: "demo@t1", message: `Task T${n} was added to your task list.` })), "each task the user adds is told once, by its id; a change, a removal, a refusal and the agent's own tell nothing");
  const { TYPES, OFF_BUS } = await import(join(MOD, "hub/bus.js"));
  assert.deepEqual(TYPES.task.args({ text: "x" }, "demo@t1").slice(0, 3), ["slot", "task", "demo@t1"], "an agent's bus keeps its own slot's alone");
  assert.equal(OFF_BUS["slot task"], undefined);
});
