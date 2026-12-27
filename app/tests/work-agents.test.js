// The hub's machine work for slots (agents kept in State, approvals and messages reaching them, and the throttle),
// as the mod asks for it: each action goes from the mod through the hub's API to the hub, which does it on the
// slot's machine with real git in scratch homes and opens or closes the slot's space in the user's Herdr through
// herdr-core (a stand-in that keeps its terminals), by the labels the Herdr app places terminals by. The mod itself
// opens and closes nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { makeRepo, setHub, agentTerminals, fakeTerminals, node, placeOn, planIn, slotRecord } from "./helpers.js";
import { resetFake, slots, hubRun, workHub, keepAgents, onHub, SERVER_THROTTLE, ledTeam } from "./work-helpers.js";
import { until } from "./until.js";

beforeEach(resetFake);

test("the hub keeps each slot's agent in its State as herdr-core reports it: started, its status changing, and gone when it ends", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "mini" });
  const file = join(home, ".fake-hc.json");
  const status = (s) => {
    const kept = JSON.parse(readFileSync(file, "utf8"));
    kept.terminals[0].status = s;
    writeFileSync(file, JSON.stringify(kept));
  };
  const address = agentTerminals(home)[0].address;
  assert.match(address, /^mini\//);
  // A terminal with no agent reporting yet: nothing kept.
  assert.deepEqual(keepAgents(home), { agents: null, appended: 0 });
  status("working");
  assert.deepEqual(keepAgents(home), { agents: { "demo@t1": { machine: "mini", address, status: "working" } }, appended: 1 });
  assert.equal(JSON.parse(hubRun(home, "issue", "t1", "--json")).slots[0].status, "working");
  assert.equal(keepAgents(home).appended, 0, "unchanged: nothing appended");
  status("idle");
  assert.deepEqual(keepAgents(home), { agents: { "demo@t1": { machine: "mini", address, status: "idle" } }, appended: 1 });
  status(null);
  assert.deepEqual(keepAgents(home), { agents: {}, appended: 1 });
  assert.equal(JSON.parse(hubRun(home, "issue", "t1", "--json")).slots[0].status, "stopped", "started, with no agent running");
});

test("the user's approval reaches the agent: typed in when it can take it, held while it's blocked on a prompt and typed in once it isn't, kept for the next agent when it ended", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "mini" });
  for (const name of ["plan", "next", "last"]) {
    hubRun(home, "doc", "publish", planIn(join(home, name), name), "--name", name, "--issue", "t1");
  }
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = probe.address();
      probe.close(() => done(String(p)));
    });
  });
  const r = onHub(home, `
    const status = (s) => { hcEdit((k) => { k.terminals[0].status = s; }); keep(); };
    const { runHere } = await import(mod + "/worker/coord.js");
    const methods = { send: async (p) => mail.send(p) };
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const s = await a.listen(() => {}, () => true, () => methods);
    await new Promise((done) => s[0].listening ? done() : s[0].once("listening", done));
    status("idle");
    for (const [doc, name] of [["plan", "Plan"], ["next", "Next"], ["last", "Last"]]) await runHere(["plan", doc, "--issue", "t1", "--name", name], { as: "demo@t1", methods });
    const out = {};
    // Clicked on the plan's page while the agent waits, idle: typed in.
    const { newCode, pair } = await import(mod + "/hub/pages.js");
    const cookie = "coord_browser=" + pair(newCode().code);
    const html = await (await fetch(made.url + "/docs/t1/plan/", { headers: { cookie } })).text();
    const seen = { version: Number(/version: (\\d+), at/.exec(html)[1]), at: /at: "([^"]+)"/.exec(html)[1] };
    out.click = (await fetch(made.url + "/docs/t1/plan/approve", { method: "POST", headers: { cookie, origin: made.url, "content-type": "application/json" }, body: JSON.stringify(seen) })).status;
    await until(() => typed().length === 1 && sent("demo@t1").every(([, st]) => st === "delivered"));
    out.idle = { typed: typed(), sent: sent("demo@t1") };
    // Approved from the bus while the agent is blocked on a prompt: hc send refuses it, so it's held for that
    // agent, and a message after it waits behind it.
    status("blocked");
    await runHere(["plan", "approve", "Next", "--issue", "t1", "--json"], { methods });
    await until(() => sent("demo@t1").some(([, st]) => st === "held"));
    mail.send({ from: { name: "the user" }, to: "demo@t1", message: "and this" });
    await until(() => sent("demo@t1").filter(([, st]) => st === "held").length === 2);
    keep();
    await new Promise((d) => setTimeout(d, 300));
    out.blocked = { typed: typed().length, sent: sent("demo@t1"), peek: mail.peek({ slot: "demo@t1" }) };
    // The prompt closed: typed in, in order, once each.
    status("idle");
    await until(() => typed().length === 3 && sent("demo@t1").every(([, st]) => st === "delivered"));
    keep();
    await new Promise((d) => setTimeout(d, 300));
    out.released = { typed: typed(), sent: sent("demo@t1") };
    // Held while its agent ended: kept for the slot's next agent.
    status("blocked");
    await runHere(["plan", "approve", "Last", "--issue", "t1", "--json"], { methods });
    await until(() => sent("demo@t1").some(([, st]) => st === "held"));
    status(null);
    out.ended = { sent: sent("demo@t1").at(-1), peek: mail.peek({ slot: "demo@t1" }) };
    s.forEach((x) => x.close());
    console.log(JSON.stringify(out));`, { COORD_API_PORT: port });
  const said = (x) => x.replace(/ on .*$/, "");
  assert.equal(r.click, 200);
  assert.deepEqual(r.idle.typed.map(said), ['From the user, about t1: Your plan "Plan" (document plan, version 1)']);
  assert.deepEqual(r.idle.sent, [['Your plan "Plan" (document plan, version 1)', "delivered"]]);
  assert.equal(r.blocked.typed, 1, "nothing typed into a program blocked on a prompt");
  assert.deepEqual(r.blocked.sent.slice(1), [['Your plan "Next" (document next, version 1)', "held"], ["and this", "held"]]);
  assert.equal(r.blocked.peek, "", "held for the agent that runs, not kept for a next one");
  assert.deepEqual(r.released.typed.map(said), ['From the user, about t1: Your plan "Plan" (document plan, version 1)', 'From the user, about t1: Your plan "Next" (document next, version 1)', "From the user: and this"]);
  assert.deepEqual(r.released.sent.map(([, st]) => st), ["delivered", "delivered", "delivered"]);
  assert.deepEqual(r.ended.sent, ['Your plan "Last" (document last, version 1)', "queued"]);
  assert.match(r.ended.peek, /From the user, about t1: Your plan "Last" \(document last, version 1\) on t1 is approved/);
});

// A slot on mini whose agent (idle, terminal 0) waits on the user's approval of a plan, with the Runbook watcher run
// after each read as the server runs it, the changes it asks for in `asked`.
const PARKED = `
  const { watcher } = await import(mod + "/hub/feature-runbook.js");
  const asked = [];
  const watch = watcher((slot, change) => asked.push([slot, change]));
  hooks.push(() => watch({ state: hubLog().state(), now: Date.now() }));
  const agent = () => hubLog().state().agents["demo@t1"] ?? null;
  const link = (state) => { hcEdit((k) => { k.machines.find((m) => m.name === "mini").state = state; }); keep(); };
  hcEdit((k) => { k.terminals[0].status = "idle"; }); keep();`;
async function parked(t) {
  const home = workHub(t, { machines: ["m", "mini"] });
  node(home, `const { shipFeatures } = await import(mod + "/hub/server.js"); const { hubLog } = await import(mod + "/worker/hub-log.js"); shipFeatures(hubLog());`);
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "mini" });
  writeFileSync(join(home, "plan.html"), "<p>plan</p>");
  hubRun(home, "doc", "publish", join(home, "plan.html"), "--name", "plan", "--issue", "t1");
  hubRun(home, "feature", "runbook", "demo@t1", "--change", JSON.stringify({ add: { id: "approve", kind: "wait", text: "Approve the plan.", with: { for: "document", document: "plan" } }, after: null }));
  return home;
}

test("a slot parked on a plan's approval keeps its agent while its machine is out of reach: no orient as the link drops and returns, and a message sent meanwhile is typed in once it's back", async (t) => {
  const home = await parked(t);
  const r = onHub(home, `${PARKED}
    const out = { before: agent() };
    for (let i = 0; i < 3; i++) keep();
    link("unreachable");
    out.away = agent();
    const seq = hubLog().state().seq;
    keep();
    out.quiet = hubLog().state().seq - seq;
    mail.send({ from: { name: "the user" }, to: "demo@t1", message: "while away" });
    out.wake = (await import(mod + "/hub/work.js")).wakeFor("demo@t1");
    keep();
    out.held = { sent: sent("demo@t1").at(-1), typed: typed().length };
    link("connected");
    await until(() => typed().length === 1);
    out.back = { agent: agent(), typed: typed() };
    for (let i = 0; i < 3; i++) { link("unreachable"); link("connected"); }
    out.asked = asked.splice(0);
    // Its agent ended while out of reach: gone once the machine is back. A resume is a new agent.
    link("unreachable");
    hcEdit((k) => { k.terminals[0].status = null; });
    link("connected");
    out.ended = agent();
    hcEdit((k) => { k.terminals.push({ ...k.terminals[0], address: "mini/t90", status: "working" }); }); keep();
    out.resumed = { address: agent().address, asked: asked.splice(0) };
    console.log(JSON.stringify(out));`);
  assert.equal(r.before.status, "idle");
  assert.deepEqual(r.away, { ...r.before, status: "unreachable" }, "still its agent, its status unknown");
  assert.equal(r.quiet, 0, "nothing written while it stays out of reach");
  assert.equal(r.wake, null, "no second agent started for the message");
  assert.deepEqual(r.held, { sent: ["while away", "held"], typed: 0 });
  assert.deepEqual(r.back, { agent: r.before, typed: ["From the user: while away"] });
  assert.deepEqual(r.asked, [], "the same agent all along");
  assert.equal(r.ended, null);
  assert.deepEqual(r.resumed, { address: "mini/t90", asked: [["demo@t1", { use: "orient", next: true }]] });
});

test("a slot parked on a plan's approval keeps its agent while its machine's link stalls: listed as connected with its terminals left out, it gets no orient as they return, and an agent its machine says ended is let go", async (t) => {
  const home = await parked(t);
  const r = onHub(home, `${PARKED}
    const stall = (on) => { hcEdit((k) => { k.machines.find((m) => m.name === "mini").stalled = on; }); keep(); };
    const out = { before: agent() };
    for (let i = 0; i < 2; i++) {
      stall(true);
      await until(() => agent()?.status !== "idle");
      out.away = agent();
      stall(false);
      await until(() => agent()?.status === "idle");
    }
    out.back = agent();
    out.asked = asked.splice(0);
    // Its machine answers that it's no longer there, or finished there: ended, and the slot's next agent is new.
    const first = JSON.parse(listed()).terminals.find((x) => x.address === out.before.address);
    const put = (now) => { hcEdit((k) => { k.terminals = [...k.terminals.filter((x) => x.labels["coord.slot"] !== "demo@t1" || x.labels["coord.shell"]), ...now]; }); keep(); };
    put([]);
    await until(() => !agent());
    put([{ ...first, address: "mini/t90" }]);
    out.afterGone = { address: agent().address, asked: asked.splice(0) };
    put([{ ...first, address: "mini/t90", state: "finished", status: null }]);
    await until(() => !agent());
    put([{ ...first, address: "mini/t91" }]);
    out.afterFinished = { address: agent().address, asked: asked.splice(0) };
    console.log(JSON.stringify(out));`);
  assert.equal(r.before.status, "idle");
  assert.deepEqual(r.away, { ...r.before, status: "unreachable" }, "still its agent, its status unknown");
  assert.deepEqual(r.back, r.before);
  assert.deepEqual(r.asked, [], "the same agent all along");
  assert.deepEqual(r.afterGone, { address: "mini/t90", asked: [["demo@t1", { use: "orient", next: true }]] });
  assert.deepEqual(r.afterFinished, { address: "mini/t91", asked: [["demo@t1", { use: "orient", next: true }]] });
});

test("a program reporting a status in a slot's worktree, not started as its agent, is never taken for it: no orient, and messages reach the agent alone", async (t) => {
  const home = await parked(t);
  const r = onHub(home, `${PARKED}
    const out = { before: agent() };
    const cwd = JSON.parse(listed()).terminals[0].cwd;
    const scratch = (on) => { hcEdit((k) => { k.terminals = k.terminals.filter((x) => x.address !== "mini/t80"); if (on) k.terminals.push({ address: "mini/t80", cwd, argv: ["sh"], labels: {}, status: "working", state: "live" }); }); keep(); };
    scratch(true);
    out.during = agent();
    mail.send({ from: { name: "the user" }, to: "demo@t1", message: "to the agent" });
    await until(() => typed().length === 1);
    out.typed = JSON.parse(listed()).terminals.filter((x) => x.typed).map((x) => [x.address, x.typed]);
    scratch(false); scratch(true);
    out.asked = asked.splice(0);
    hcEdit((k) => { k.terminals[0].status = null; }); keep();
    out.alone = agent();
    console.log(JSON.stringify(out));`);
  assert.deepEqual(r.during, r.before);
  assert.deepEqual(r.typed, [[r.before.address, ["From the user: to the agent"]]]);
  assert.deepEqual(r.asked, []);
  assert.equal(r.alone, null, "no agent once its own ended");
});

test("a message held for an agent whose slot was closed since is dropped as the hub next reads its agents, never kept for a slot that's gone", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "mini" });
  const held = onHub(home, `
    hcEdit((k) => { k.terminals[0].status = "blocked"; }); keep();
    mail.send({ from: { name: "the user" }, to: "demo@t1", message: "after the prompt" });
    await until(() => sent("demo@t1").some(([, st]) => st === "held"));
    console.log(JSON.stringify(sent("demo@t1")));`);
  assert.deepEqual(held, [["after the prompt", "held"]]);
  hubRun(home, "slot", "close", "demo@t1");
  const r = onHub(home, `
    keep(); keep();
    const { readErrors } = await import(mod + "/worker/errors.js");
    console.log(JSON.stringify({ sent: sent("demo@t1"), pending: hubLog().state().pending, errors: readErrors().map((e) => e.message) }));`);
  assert.deepEqual(r.errors, [], "nothing refused");
  assert.deepEqual(r.sent, [["after the prompt", "dropped"]]);
  assert.deepEqual(r.pending, {}, "kept for no next agent");
});

test("each hook the agent keeper runs after a read runs on its own: one that throws is logged, and the next still runs", (t) => {
  const home = workHub(t);
  const r = node(home, `const { agentKeeper } = await import(mod + "/hub/server.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { readErrors } = await import(mod + "/worker/errors.js");
    const ran = [];
    agentKeeper(hubLog(), (done) => done(JSON.stringify({ terminals: [] })), [() => { throw new TypeError("first broke"); }, () => ran.push("second")]).read();
    console.log(JSON.stringify({ ran, errors: readErrors().map((e) => e.message) }));`);
  assert.deepEqual(r.ran, ["second"]);
  assert.deepEqual(r.errors, ["first broke"]);
});

test("the console starts an issue's slot through the hub, its agent opening with the task; on a running slot the task goes to it as a message", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  // As the hub's /mcp runs it for the console: the start type, its task as input, never an argument.
  const r = node(home, `const { handleUser } = await import(mod + "/hub/bus.js"); const { answer } = await import(mod + "/hub/api.js");
    const seen = [];
    const out = await handleUser("start", { slug: "t1", machine: "m", task: "Make login work with SSO." }, (args, env, input) => (seen.push(args), answer(args, input, null, null)));
    console.log(JSON.stringify({ ...out, seen }));`);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /demo@t1: started on m/);
  assert.ok(!r.seen.flat().some((a) => a.includes("SSO")), "the task never on a command line");
  const [term] = agentTerminals(home);
  assert.equal(term.labels["coord.slot"], "demo@t1");
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t1/launch.json"), "utf8"));
  assert.equal(launch.first, "Your first task, from the user:\n\nMake login work with SSO.");
  // Its agent running, as the hub has it: the next task is a message to it, and nothing more opens.
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "agents.read", agents: { "demo@t1": { machine: "m", address: "${term.address}", status: "idle" } } });`);
  const again = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const sent = [];
    const out = await runHere(["issue", "start", "t1", "--task"], { input: "Also fix logout.", methods: { send: (p) => (sent.push(p), { state: "delivered" }), admit: () => ({ held: false }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify({ ...out, sent }));`);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /demo@t1: running, given the task as a message/);
  assert.deepEqual(again.sent.map((m) => [m.to, m.message, m.from.name]), [["demo@t1", "Also fix logout.", "the user"]]);
  assert.equal(agentTerminals(home).length, 1);
});

// Everything in a slot's Runbooks removed, as the user removes it.
const dropGoals = (home, slot) => {
  for (const { add } of slotRecord(home, slot).plugins.runbook.sections[""]) hubRun(home, "feature", "runbook", slot, "--change", JSON.stringify({ remove: add.id }));
};

test("a message to a slot with no agent has the hub start it, its agent opening with the message; one started before is resumed on its own machine", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  placeOn(home, "demo", "t1");
  node(home, `const issues = await import(mod + "/worker/issues.js"); issues.workOn("demo@t1", "demo#t1"); console.log("{}");`);
  const wakeFor = (slot) => node(home, `const { wakeFor } = await import(mod + "/hub/work.js"); console.log(JSON.stringify(wakeFor(${JSON.stringify(slot)})));`);
  // Not started, and two machines run agents: none is picked for the user, whatever the last pick was.
  setHub(home, { last_machine: "mini" });
  assert.deepEqual(wakeFor("demo@t1"), { why: "it hasn't started and more than one machine runs agents (m or mini): start it with start, naming one, or from Issues" });
  const kept = node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const out = await runHere(["send", "demo@t1", "Please look at the login page."], { methods: { send: (p) => ({ ...p, at: "t", state: "queued" }) } });
    console.log(JSON.stringify(out));`);
  assert.equal(kept.code, 0, kept.stderr);
  assert.equal(kept.stdout.trim(), "demo@t1 has no agent running: kept for its next one; it hasn't started and more than one machine runs agents (m or mini): start it with start, naming one, or from Issues.");
  await new Promise((res) => setTimeout(res, 500));
  assert.equal(fakeTerminals(home).length, 0, "nothing started");
  // One machine runs agents: it starts there.
  setHub(home, { machines: ["m"] });
  assert.deepEqual(wakeFor("demo@t1"), { how: "start", on: "m", issue: "demo#t1" }, "not started: on the one machine that runs agents");
  assert.equal(wakeFor("demo@nothing"), null, "no open issue: nothing starts it");
  // Sent as an agent or the console sends it: answered at once, the start done in a process of its own.
  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const out = await runHere(["send", "demo@t1", "Please look at the login page."], { methods: { send: (p) => ({ ...p, at: "t", state: "queued" }) } });
    console.log(JSON.stringify(out));`);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), "demo@t1 has no agent running: the hub is starting it on m, and its agent opens with your message; you're told if it fails to start.");
  await until(() => agentTerminals(home).length, "the agent the hub starts");
  assert.equal(agentTerminals(home)[0]?.labels["coord.slot"], "demo@t1", "the hub started it");
  setHub(home, { machines: ["m", "mini"] });
  // The kept message goes first, as its start takes it (slot wake, as the server's process runs it).
  const woke = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
    hubLog().append({ type: "slot.set", slot: "demo@t1", fields: { machine: "mini" } });
    const out = await runHere(["slot", "wake", "demo@t1"], { methods: { peek: () => "Messages came for this slot while no agent was running here:\\n\\nFrom the user: Please look at the login page.", take: () => {}, admit: () => ({ held: false }) } });
    console.log(JSON.stringify(out));`);
  assert.equal(woke.code, 0, woke.stderr);
  assert.match(woke.stdout, /resumed on mini/, "started before: resumed on its own machine");
  const launch = JSON.parse(readFileSync(join(home, "m/mini/.local/state/coordinator/launch/demo/t1/launch.json"), "utf8"));
  assert.match(launch.first, /Please look at the login page/);
  // Away for the throttle, or its issue closed: nothing starts it, and the answer says why or just keeps it.
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "throttle.saved", throttle: { machines: { mini: { level: "soft", away: [{ slot: "demo@t1", why: "idle", at: "t" }] } } } });`);
  assert.match(wakeFor("demo@t1").why, /memory is short/);
  hubRun(home, "issue", "close", "demo#t1");
  assert.match(wakeFor("demo@t1").why, /memory is short/, "its Runbooks still hold tasks");
  dropGoals(home, "demo@t1");
  assert.equal(wakeFor("demo@t1"), null, "nothing left to start it for");
});

test("a follower's slot, messaged by its lead, starts on the lead's machine", (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  makeRepo(home, "web");
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo,web");
  placeOn(home, "demo", "t1", "Team");
  hubRun(home, "group", "lead", "Team", "demo");
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "slot.set", slot: "demo@t1", fields: { machine: "mini", issue: "demo#t1" } });`);
  // Brought into the group (as the user's Approve does), placed on its lead's branch, put on its repo's issue, not started.
  node(home, `const groups = await import(mod + "/worker/groups.js"); groups.bringIn("Team", "web"); console.log("{}");`);
  node(home, `const issues = await import(mod + "/worker/issues.js"); issues.workOn("web@t1", "web#t1"); console.log("{}");`);
  assert.deepEqual(node(home, `const { wakeFor } = await import(mod + "/hub/work.js"); console.log(JSON.stringify(wakeFor("web@t1")));`), { how: "start", on: "mini", issue: "web#t1" });
});

test("a slot the throttle closed comes back by the hub once memory clears, with no mod running; a message to it meanwhile waits", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t1", "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" });
  // The throttle closed its agent for memory: its terminal is gone, the slot away on m.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals = [];
  writeFileSync(file, JSON.stringify(kept));
  const r = node(home, `${SERVER_THROTTLE}
    log.append({ type: "throttle.saved", throttle: { machines: { m: { level: "soft", asked: {}, away: [{ slot: "demo@t1", why: "idle", at: 1 }], ready: [] } } } });
    throttle.all = new Throttles(log.state().throttle, throttle.d).all;
    clear(1e12);
    const readied = ready().map((x) => x.slot);
    const wake = work.wakeFor("demo@t1");
    bring(throttle.status().ready);
    const out = await Promise.all(runs);
    console.log(JSON.stringify({ readied, wake, out, ready: ready(), away: away(), told }));`);
  assert.deepEqual(r.readied, ["demo@t1"], "ready once memory cleared");
  assert.match(r.wake.why, /bringing it back/, "a message meanwhile waits for the bring, starting nothing");
  assert.equal(r.out.length, 1, "brought once, however often the server ticks while it's coming back");
  assert.equal(r.out[0].code, 0, r.out[0].stderr);
  assert.match(JSON.parse(r.out[0].stdout).said, /resumed on m/);
  assert.equal(agentTerminals(home)[0]?.labels["coord.slot"], "demo@t1", "its agent opened by the hub");
  assert.deepEqual([r.ready, r.away, r.told], [[], [], []], "recorded done");
});

test("a start the throttle held is kept in State and runs by the hub once memory clears", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t3", "Held", "--repos", "demo");
  const r = node(home, `${SERVER_THROTTLE}
    available = 0.5 * GB;
    for (const now of [1e12, 1e12 + 1]) throttle.tick(now);
    const held = await runHere(["issue", "start", "t3", "--on", "m", "--json"], { methods });
    const kept = away();
    clear(1e12 + 100_000);
    const out = await Promise.all(runs);
    console.log(JSON.stringify({ held, kept, out, ready: ready(), away: away() }));`);
  assert.match(JSON.parse(r.held.stdout).said, /^demo@t3: held: memory is short on m/);
  assert.deepEqual(r.kept.map((x) => [x.slot, x.why, x.start.issue]), [["demo@t3", "held", "demo#t3"]], "the held start stays in State");
  assert.equal(r.out[0].code, 0, r.out[0].stderr);
  assert.match(JSON.parse(r.out[0].stdout).said, /demo@t3: started on m/);
  assert.equal(agentTerminals(home)[0]?.labels["coord.slot"], "demo@t3");
  assert.deepEqual([r.ready, r.away], [[], []]);
});

test("a start the throttle held gives its agent its task once memory clears, signed by who gave it, each of them when it was started twice", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  hubRun(home, "issue", "new", "t3", "Held", "--repos", "demo");
  const r = node(home, `${SERVER_THROTTLE}
    const { messages } = await import(mod + "/hub/messages.js");
    const mail = messages({ log, agents: () => [], hc: () => "" });
    Object.assign(methods, { send: mail.send, peek: mail.peek, take: mail.take });
    available = 0.5 * GB;
    for (const now of [1e12, 1e12 + 1]) throttle.tick(now);
    const start = (input, as) => runHere(["issue", "start", "demo#t3", "--on", "m", "--task"], { as, input, methods });
    const held = [await start("Do the first half.", "api@lead"), await start("Then the second.", null)];
    clear(1e12 + 100_000);
    const out = await Promise.all(runs);
    console.log(JSON.stringify({ held, out }));`);
  for (const h of r.held) assert.match(h.stdout, /held: memory is short on m/, h.stderr);
  assert.equal(r.out[0].code, 0, r.out[0].stderr);
  const { first } = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t3/launch.json"), "utf8"));
  assert.match(first, /From api@lead: Do the first half\.[^]*From the user: Then the second\./);
});

test("a ready slot with nothing to bring back is recorded done; one that can't start tells the user why", (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t4", "Closed", "--repos", "demo");
  hubRun(home, "issue", "new", "t5", "First", "--repos", "demo");
  hubRun(home, "issue", "new", "t6", "Waits", "--repos", "demo");
  placeOn(home, "demo", "t4");
  placeOn(home, "demo", "t6");
  node(home, `const issues = await import(mod + "/worker/issues.js"); issues.workOn("demo@t4", "demo#t4"); issues.workOn("demo@t6", "demo#t6"); console.log("{}");`);
  hubRun(home, "issue", "close", "t4");
  hubRun(home, "issue", "block", "t6", "t5");
  const r = node(home, `${SERVER_THROTTLE}
    log.append({ type: "throttle.saved", throttle: { machines: { m: { level: "soft", asked: {}, away: [{ slot: "demo@t4", why: "idle", at: 1 }, { slot: "demo@t6", why: "held", at: 2, start: { slot: "demo@t6", issue: "demo#t6", on: "m" } }], ready: [] } } } });
    throttle.all = new Throttles(log.state().throttle, throttle.d).all;
    clear(1e12);
    clear(1e12 + 200_000);
    const out = await Promise.all(runs);
    console.log(JSON.stringify({ out, ready: ready(), away: away(), told }));`);
  assert.deepEqual(r.out.map((o) => o.code), [0, 2]);
  assert.equal(JSON.parse(r.out[0].stdout).said, null, "its issue closed: nothing brought back");
  assert.deepEqual(r.told, ["Couldn't bring demo@t6 back now memory is clear: demo#t6 waits on demo#t5: it starts once that has landed."]);
  assert.deepEqual([r.ready, r.away], [[], []], "both recorded done");
  assert.deepEqual(fakeTerminals(home), [], "nothing started");
});
