// Agents and the console are told nothing when what they're given changes: a new bus type, brief or skill reaches
// an agent at its next start. The bus's catalog gives every type as it is now.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hubHome, makeRepo, node, setHub, keepProfile, MOD } from "./helpers.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A hub with demo@t1's agent running on its own computer, and api@t1 a slot with none.
function hub(t) {
  const home = hubHome(t);
  makeRepo(home, "demo");
  makeRepo(home, "api");
  setHub(home, { self: "hub", machines: ["hub"] });
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js");
    hubLog().append({ type: "group.saved", name: "t1", group: { repos: ["demo", "api"], lead: null, created: "t", follower_requests: [] } });
    hubLog().append({ type: "agents.read", agents: { "demo@t1": { machine: "hub", address: "t5", status: "working" } } });
    console.log("{}");`);
  return home;
}

test("a skill install added and synced: the running agent is sent nothing", (t) => {
  const home = hub(t);
  keepProfile(home, "tools", { on_for: ["*"], skills: { "org-thing": "all" } });
  const r = node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js");
    hubLog().append({ type: "skills.set", installs: [{ kind: "npx", source: "org/thing" }] });
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const r = await runHere(["skills", "sync"], { methods: { send: (m) => (sent.push(m), { state: "delivered" }) } });
    console.log(JSON.stringify({ r, sent }));`);
  assert.equal(r.r.code, 0, r.r.stderr);
  assert.deepEqual(r.sent, []);
});

test("an old hub's fingerprint Event replays to nothing kept, and its check is no command any more", (t) => {
  const home = hub(t);
  const r = node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { apply } = await import(mod + "/shared/state.js");
    const s = hubLog().state();
    const was = { ...s, fingerprint: { brief: "x" }, consoleNotice: { at: "t", text: "Coordinator's bus changed." } };
    const after = apply(was, { seq: s.seq + 1, type: "fingerprint.changed", fingerprint: { brief: "y" }, console: { at: "u", text: "again" } });
    const { runHere } = await import(mod + "/worker/coord.js");
    const check = await runHere(["fingerprint", "check"], { methods: {} });
    console.log(JSON.stringify({ fingerprint: after.fingerprint ?? null, notice: after.consoleNotice ?? null, check }));`);
  assert.equal(r.fingerprint, null);
  assert.equal(r.notice, null);
  assert.notEqual(r.check.code, 0);
});

test("catalog on the bus, as a slot and as the user: the version running now, then every type's full description as it is now, or one's", (t) => {
  const home = hub(t);
  const r = node(home, `const bus = await import(mod + "/hub/bus.js");
    const { runHere } = await import(mod + "/worker/coord.js");
    const run = (args) => runHere(args, { methods: {} });
    console.log(JSON.stringify({
      agent: await bus.handle("demo@t1", "catalog", {}, (args) => run(args)),
      one: await bus.handle("demo@t1", "catalog", { type: "push" }, (args) => run(args)),
      none: await bus.handle("demo@t1", "catalog", { type: "nope" }, (args) => run(args)),
      user: await bus.handleUser("catalog", { type: "start" }, (args) => run(args)),
      runbook: await run(["catalog", "--runbook", "--json"]),
      tool: bus.USER_TOOL().description,
    }));`);
  const { version } = JSON.parse(readFileSync(join(MOD, "shared", "version.json"), "utf8"));
  for (const x of [r.agent, r.one, r.user]) assert.equal(x.stdout.split("\n")[0], `Coordinator version ${version}`, "led by the version running now");
  assert.doesNotMatch(r.agent.stdout, /^- land: /m, "no agent lands by itself");
  assert.match(r.agent.stdout, /^- catalog: The Coordinator version running now, then every bus type as it is now/m);
  assert.equal(r.one.stdout.trim().split("\n").length, 2);
  assert.match(r.one.stdout.split("\n")[1], /^- push: /);
  assert.equal(r.none.code, 2);
  assert.match(r.none.stderr, /There's no type nope; there are message, /);
  assert.match(r.user.stdout, /^- start: Starts an issue \(yours by its name, or repo#name\) in a slot of its repo/m);
  const forSteps = JSON.parse(r.runbook.stdout);
  assert.ok(forSteps.some((x) => x.type === "land" && x.body.properties.summary) && forSteps.some((x) => x.type === "push"), "an Action Step's types, land included, each with its body");
  assert.match(r.tool, /- catalog\(type\?\): every type in full/);
  assert.ok(r.tool.length < 4096);
});
