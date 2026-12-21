// Messages on a hub: delivered to a running agent, kept for a slot's next agent, and kept for the user.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scratch, node, sh, standIns, putTerminal } from "./helpers.js";

// The messages module on a hub with this home: one running agent (demo@t1 at t5); every hc call recorded.
const run = (home, code) =>
  node(home, `
    const { messages } = await import(mod + "/hub/messages.js");
    const { openLog } = await import(mod + "/worker/log.js");
    const calls = [];
    const hubLog = openLog(process.env.HOME + "/state/log");
    hubLog.append({ type: "repos.set", repos: ["org/demo", "org/api"] });
    hubLog.append({ type: "group.saved", name: "t1", group: { repos: ["demo", "api"], lead: null, created: "t", follower_requests: [] } });
    const m = messages({ log: hubLog, agents: () => [{ slot: "demo@t1", address: "t5" }], hc: (...a) => calls.push(a.join(" ")) });
    ${code}`);

test("a message to a running agent is typed into its terminal, signed, and shown on both slots", (t) => {
  const r = run(scratch(t), `
    const sent = m.send({ from: { slot: "api@t1", address: "t9" }, to: "demo@t1", message: "ready?\\nmore", about: "t1" });
    console.log(JSON.stringify({ sent, calls, log: m.log({ slot: "demo@t1" }) }));`);
  assert.equal(r.sent.state, "delivered");
  assert.ok(r.calls.includes("send t5 From api@t1 (t9), about t1: ready?\nmore"));
  assert.ok(r.calls.includes("label t5 coord.msg=← api@t1: ready?"));
  assert.ok(r.calls.includes("label t9 coord.msg=→ demo@t1: ready?"));
  assert.equal(r.log.length, 1);
});

test("a message to a slot with no agent is kept and taken by its next agent", (t) => {
  const home = scratch(t);
  sh(home, `mkdir -p "${home}/.herdr/worktrees/api/t1"`);
  const r = run(home, `
    const a = m.send({ from: { slot: "demo@t1", address: "t5" }, to: "api@t1", message: "your turn" });
    const b = m.send({ from: { slot: null }, to: "api@t1", message: "and mine" });
    const waiting = m.waiting();
    const before = m.log({ slot: "api@t1" }).map((x) => x.state);
    const first = m.take({ slot: "api@t1" });
    const given = m.log({ slot: "api@t1" }).map((x) => x.state);
    console.log(JSON.stringify({ a: a.state, b: b.state, waiting, first, again: m.take({ slot: "api@t1" }), after: m.waiting(), before, given }));`);
  assert.deepEqual(r.before, ["queued", "queued"], "waiting until its next agent starts");
  assert.deepEqual(r.given, ["given", "given"], "given to its next agent: no longer waiting");
  assert.deepEqual([r.a, r.b], ["queued", "queued"]);
  assert.deepEqual(r.waiting, { "api@t1": 2 });
  assert.match(r.first, /while no agent was running here:\n\nFrom demo@t1 \(t5\): your turn\n\nFrom the user: and mine$/);
  assert.equal(r.again, "");
  assert.deepEqual(r.after, {});
});

test("a message to the user is kept, unread on its slot until the user has seen it, which is recorded only while some are unread", (t) => {
  const r = run(scratch(t), `
    m.send({ from: { slot: "demo@t1", address: "t5" }, to: "user", message: "PR is up" });
    m.send({ from: { slot: "demo@t1", address: "t5" }, to: "user", message: "and green" });
    const before = m.inbox();
    m.markSeen({ slot: "demo@t1" });
    const after = m.inbox();
    const events = () => hubLog.after(0).filter((e) => e.type === "message.seen").length;
    const marked = events();
    m.markSeen({ slot: "demo@t1" });
    m.markSeen({ slot: "web@t1" });
    console.log(JSON.stringify({ before, after, marked, again: events() }));`);
  assert.equal(r.before["demo@t1"].unread, 2);
  assert.deepEqual([r.marked, r.again], [1, 1], "seen again with nothing unread: nothing recorded");
  assert.equal(r.before["demo@t1"].last.message, "and green");
  assert.equal(r.after["demo@t1"].unread, 0);
});

test("refusals: nothing to say, not a slot, one's own slot, a slot not on this machine", (t) => {
  const r = run(scratch(t), `
    const tryIt = (p) => { try { m.send(p); return null; } catch (e) { return e.message; } };
    console.log(JSON.stringify([
      tryIt({ from: { slot: "demo@t1" }, to: "api@t1", message: " " }),
      tryIt({ from: { slot: "demo@t1" }, to: "nope", message: "x" }),
      tryIt({ from: { slot: "demo@t1" }, to: "demo@t1", message: "x" }),
      tryIt({ from: { slot: "demo@t1" }, to: "api@t9", message: "x" }),
    ]));`);
  assert.match(r[0], /Say something/);
  assert.match(r[1], /isn't a slot/);
  assert.match(r[2], /your own slot/);
  assert.match(r[3], /There's no slot api@t9: there's no group t9\./);
});

// The group t1 named Team One, led by `lead`.
const led = (lead) => `hubLog.append({ type: "group.saved", name: "t1", group: { name: "Team One", repos: ["demo", "api"], lead: ${JSON.stringify(lead)}, created: "t", follower_requests: [] } });`;

test("a message to lead:<group> goes to the slot leading that group now, by its id or its name in any case", (t) => {
  const r = run(scratch(t), `
    ${led("demo@t1")}
    const first = m.send({ from: { slot: null }, to: "lead:team one", message: "status?" });
    ${led("api@t1")}
    const second = m.send({ from: { slot: null }, to: "lead:t1", message: "and you?" });
    console.log(JSON.stringify({ first, second, calls, log: m.log({}) }));`);
  assert.equal(r.first.to, "demo@t1", "the answer names the slot it went to");
  assert.equal(r.first.state, "delivered");
  assert.ok(r.calls.includes("send t5 From the user: status?"));
  assert.equal(r.second.to, "api@t1", "the new lead, after the lead changed");
  assert.deepEqual(r.log.map((x) => x.to), ["demo@t1", "api@t1"], "kept naming the slot, never the address");
});

test("a lead with no agent running keeps a message to lead:<group> for its next agent", (t) => {
  const r = run(scratch(t), `
    ${led("api@t1")}
    const sent = m.send({ from: { slot: "demo@t1", address: "t5" }, to: "lead:Team One", message: "your call" });
    console.log(JSON.stringify({ sent, waiting: m.waiting(), first: m.take({ slot: "api@t1" }) }));`);
  assert.equal(r.sent.to, "api@t1");
  assert.equal(r.sent.state, "queued");
  assert.deepEqual(r.waiting, { "api@t1": 1 });
  assert.match(r.first, /From demo@t1 \(t5\): your call$/);
});

test("lead:<group> is refused for a group with no lead, a group that isn't there, and one's own group's lead from itself; lead@<group> is still a slot", (t) => {
  const r = run(scratch(t), `
    const tryIt = (p) => { try { return m.send(p).to; } catch (e) { return e.message; } };
    ${led(null)}
    const before = tryIt({ from: { slot: "demo@t1" }, to: "lead:Team One", message: "x" });
    ${led("demo@t1")}
    console.log(JSON.stringify([
      before,
      tryIt({ from: { slot: "demo@t1" }, to: "lead:t1", message: "x" }),
      tryIt({ from: { slot: "demo@t1" }, to: "lead:nowhere", message: "x" }),
      tryIt({ from: { slot: "demo@t1" }, to: "lead:", message: "x" }),
      tryIt({ from: { slot: "demo@t1" }, to: "lead@t1", message: "x" }),
    ]));`);
  assert.match(r[0], /The group Team One has no lead\./);
  assert.match(r[1], /your own slot/);
  assert.match(r[2], /There's no group nowhere\./);
  assert.match(r[3], /There's no group \./);
  assert.match(r[4], /There's no slot lead@t1: lead isn't in the group t1\./, "a slot address, as before");
});

test("delivery never waits on the agent's terminal; one that fails is kept for the slot's next agent", async (t) => {
  const home = scratch(t);
  const r = node(home, `
    const { messages } = await import(mod + "/hub/messages.js");
    const later = [];
    const log = (await import(mod + "/worker/log.js")).openLog(process.env.HOME + "/state/log");
    log.append({ type: "repos.set", repos: ["org/api"] });
    log.append({ type: "group.saved", name: "fix", group: { repos: ["api"], lead: null, created: "t", follower_requests: [] } });
    const mail = messages({ log, agents: () => [{ slot: "api@fix", address: "box/t4" }], hc: () => "", deliver: (address, text, failed) => later.push({ address, text, failed }) });
    const m = mail.send({ from: { name: "the user" }, to: "api@fix", message: "hi" });
    const before = mail.peek({ slot: "api@fix" });
    later[0].failed();
    console.log(JSON.stringify({ m, sent: later.map(({ address, text }) => ({ address, text })), before, after: mail.peek({ slot: "api@fix" }) }));`);
  assert.equal(r.m.state, "delivered");
  assert.deepEqual(r.sent, [{ address: "box/t4", text: "From the user: hi" }]);
  assert.equal(r.before, "");
  assert.match(r.after, /From the user: hi/, "kept for its next agent");
});

test("the hub's delivery to an agent blocked on a prompt, just started with its output not settled, or whose terminal has just finished, fails without logging an error (held, or kept for its next agent); any other refusal is logged", async (t) => {
  const home = scratch(t);
  standIns(home);
  putTerminal(home, { address: "t4", status: "blocked" });
  putTerminal(home, { address: "t5", status: "idle", starting: true });
  putTerminal(home, { address: "t6", status: null, state: "finished" });
  const r = node(home, `
    const { deliver } = await import(mod + "/hub/server.js");
    const { readErrors } = await import(mod + "/worker/errors.js");
    const tried = (address) => new Promise((resolve) => deliver(address, "hi", () => resolve("failed"), { sent: () => resolve("sent") }));
    const blocked = await tried("t4");
    const afterBlocked = readErrors().length;
    const starting = await tried("t5");
    const afterStarting = readErrors().length;
    const finished = await tried("t6");
    const afterFinished = readErrors().length;
    const gone = await tried("t9");
    console.log(JSON.stringify({ blocked, afterBlocked, starting, afterStarting, finished, afterFinished, gone, errors: readErrors().map((e) => e.source) }));`);
  assert.equal(r.blocked, "failed");
  assert.equal(r.afterBlocked, 0, "a blocked agent isn't an error");
  assert.equal(r.starting, "failed");
  assert.equal(r.afterStarting, 0, "a terminal still starting isn't an error");
  assert.equal(r.finished, "failed");
  assert.equal(r.afterFinished, 0, "an agent that ended as its message went out isn't an error");
  assert.equal(r.gone, "failed");
  assert.deepEqual(r.errors, ["delivering to t9"]);
});
