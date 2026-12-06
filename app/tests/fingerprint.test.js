// What agents are given, fingerprinted on the hub: a change to a bus type, a skill or the brief tells each running
// agent what changed for it, once; the console's notice is kept in State; a first fingerprint tells no one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hubHome, makeRepo, node, setHub, keepProfile } from "./helpers.js";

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

// The hub's check run as its server runs it (coord fingerprint check, or after skills sync), each message it sends
// recorded; then State's fingerprint and console notice.
const check = (home, argv = ["fingerprint", "check"]) =>
  node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const r = await runHere(${JSON.stringify(argv)}, { methods: { send: (m) => (sent.push(m), { state: "delivered" }) } });
    const s = (await import(mod + "/worker/hub-log.js")).hubLog().state();
    console.log(JSON.stringify({ r, sent, fingerprint: s.fingerprint, notice: s.consoleNotice ?? null }));`);

// The kept fingerprint made older, as a hub's from before a change: `change(fingerprint)` edits it.
const older = (home, change) =>
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js");
    const f = structuredClone(hubLog().state().fingerprint);
    (${change})(f);
    hubLog().append({ type: "fingerprint.changed", fingerprint: f, console: null });
    console.log("{}");`);

test("a first fingerprint on a hub is kept and tells no one", (t) => {
  const home = hub(t);
  const r = check(home);
  assert.equal(r.r.code, 0, r.r.stderr);
  assert.deepEqual(r.sent, []);
  assert.ok(r.fingerprint.types.open && r.fingerprint.user.open && r.fingerprint.skills["default:plan"] && r.fingerprint.brief);
  assert.equal(r.notice, null);
});

test("a changed bus type, skill and brief: the running agent told each once, naming only what it's given; the console's notice kept", (t) => {
  const home = hub(t);
  check(home);
  older(home, `(f) => { f.types.open = "old"; f.user.open = "old"; f.types.gone = "old"; f.skills["default:plan"] = "old"; f.skills["extra:serve"] = "old"; f.brief = "old"; delete f.types.catalog; }`);
  const r = check(home);
  assert.equal(r.r.code, 0, r.r.stderr);
  assert.deepEqual(r.sent.map((m) => [m.to, m.from]), [["demo@t1", { name: "coordinator" }]], "the running agent alone, from the hub itself; api@t1 has none running");
  const said = r.sent[0].message;
  assert.match(said, /^What Coordinator gives you changed; carry on with it, no restart needed\./);
  assert.match(said, /^- open: Opens a new issue on the hub/m, "the changed type, as it's described now");
  assert.match(said, /^- catalog: Every bus type as it is now/m, "the new type");
  assert.match(said, /Bus types gone: gone\./);
  assert.match(said, /Skills changed: default:plan\. Reread each with your Skill tool/);
  assert.ok(!said.includes("extra:serve"), "its profiles don't give it extra");
  assert.match(said, /Your brief changed; it now reads:\nYou are the agent for demo in the group t1, /);
  assert.match(r.notice.text, /^Coordinator's bus changed; carry on with it, no restart needed\.\n.*\n- open: Opens a new issue on the hub/);
  assert.ok(!r.notice.text.includes("gone"), "the console's own types only");
  // Nothing changed since: no one told again.
  const again = check(home);
  assert.deepEqual(again.sent, []);
  assert.equal(again.notice.at, r.notice.at, "the console's notice kept as it was");
});

test("a skill install added on the hub: once installed, the agent whose profiles give its group is told it's new", (t) => {
  const home = hub(t);
  check(home);
  keepProfile(home, "tools", { on_for: ["*"], skills: { "org-thing": "all" } });
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "skills.set", installs: [{ kind: "npx", source: "org/thing" }] }); console.log("{}");`);
  const r = check(home, ["skills", "sync"]);
  assert.equal(r.r.code, 0, r.r.stderr);
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0].message, /Skills new to you, which your Skill tool lists only after a restart: org-thing:thing-skill \(read ~\/\.claude\/skills\/thing-skill\/SKILL\.md\)\./);
  assert.ok(!/Bus types/.test(r.sent[0].message), "nothing else changed");
});

test("catalog on the bus, as a slot and as the user: every type's full description as it is now, or one's", (t) => {
  const home = hub(t);
  const r = node(home, `const bus = await import(mod + "/hub/bus.js");
    const { runHere } = await import(mod + "/worker/coord.js");
    const run = (args) => runHere(args, { methods: {} });
    console.log(JSON.stringify({
      agent: await bus.handle("demo@t1", "catalog", {}, (args) => run(args)),
      one: await bus.handle("demo@t1", "catalog", { type: "land" }, (args) => run(args)),
      none: await bus.handle("demo@t1", "catalog", { type: "nope" }, (args) => run(args)),
      user: await bus.handleUser("catalog", { type: "start" }, (args) => run(args)),
      tool: bus.USER_TOOL().description,
    }));`);
  assert.match(r.agent.stdout, /^- land: Lands your committed work/m);
  assert.match(r.agent.stdout, /^- catalog: Every bus type as it is now/m);
  assert.equal(r.one.stdout.trim().split("\n").length, 1);
  assert.match(r.one.stdout, /^- land: /);
  assert.equal(r.none.code, 2);
  assert.match(r.none.stderr, /There's no type nope; there are message, /);
  assert.match(r.user.stdout, /^- start: Starts an issue's slots/);
  assert.match(r.tool, /- catalog\(type\?\): every type in full/);
  assert.ok(r.tool.length < 4096);
});
