// A Step Coordinator runs itself (hub/feature-runbook.js) whose process is gone before it finished the Step: seen by the
// hub's watch, run again when that's safe, else failed with a fix Step. Each Step is run by the real process a launch
// starts, on a real hub, its server a stand-in on the real socket that answers, holds or drops what it's sent. And what
// follows a change to a Runbook, cut off anywhere before its slot's agent was told: a Step due that nothing began, one
// begun and never handed over, a document never put up for review, an answer never passed on.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { scratch, makeHub, makeRepo, startSlot, json, env, planIn, MOD } from "./helpers.js";
import { UNTIL } from "./until.js";

const SLOT = "demo@t1";
const LEAD = "demo@lead";
const TELL = { id: "tell", kind: "action", text: "Tell the lead.", with: { action: "message", to: LEAD, text: "It landed." } };
const FIRST = { id: "first", kind: "work", text: "First." };
const AFTER = { id: "after", kind: "work", text: "After." };
// Notes that it ran in the file it's given, then goes on a while.
const SLOW = 'import { appendFileSync } from "node:fs"; appendFileSync(process.argv[2], "ran\\n"); setTimeout(() => {}, 4000);\n';

// A hub whose slot demo@t1 is given the Runbook `demo` of `items`, then `code` run in a process as the hub's server
// would be, with: `server.mode` what the stand-in does with a message to the lead ("answer", "hold", or "drop", the
// connection closed with no answer, as a server that exits does), `server.got` how many it was sent and `told` those it
// took; `handed` each message naming a Step, `heard` every message demo@t1 was sent, both by the hub's own messages
// (hub/messages.js), its agent running unless `agents` is emptied; `procs` each process launched (`ended` its exit); `step(id)` a Step's state; `watch(ms)` one look of the hub's
// watch, `ms` from now; `until(what)`; `change(c, as)` the Runbook changed as the user, or as a slot. `led`: demo@t1
// follows demo@lead. Says what `code` returns.
async function cutOff(t, items, code, { led = false } = {}) {
  // The server's socket is a file whose whole path the system keeps to about 100 characters.
  const was = process.env.TMPDIR;
  process.env.TMPDIR = "/tmp";
  let home;
  try {
    home = scratch(t);
  } finally {
    if (was === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = was;
  }
  makeHub(home);
  makeRepo(home, "demo");
  json(home, ["issue", "new", "t1", "Work", "--repos", "demo"]);
  if (led) json(home, ["group", "new", "Team"]);
  startSlot(home, "demo", "t1", led ? "team" : null);
  startSlot(home, "demo", "lead", led ? "team" : null);
  if (led) json(home, ["group", "lead", "Team", LEAD]);
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const { createServer } = await import("node:net"); const { spawn } = await import("node:child_process");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { SOCKET } = await import(mod + "/worker/folders.js");
    const { liveVersion } = await import(mod + "/worker/install-code.js");
    const { runHere } = await import(mod + "/worker/coord.js");
    const { hashOf } = await import(mod + "/worker/scripts.js");
    const runbook = await import(mod + "/hub/feature-runbook.js");
    const { messages } = await import(mod + "/hub/messages.js");
    const server = { mode: "answer", got: 0 }; const told = []; const handed = []; const heard = [];
    const agents = [{ slot: ${JSON.stringify(SLOT)}, address: "t1" }];
    const mail = messages({ log: hubLog(), agents: () => agents, hc: () => "" });
    const send = (p) => {
      const m = mail.send(p);
      if (p.step) handed.push([p.to, p.step, p.from.name]);
      if (p.to === ${JSON.stringify(SLOT)}) heard.push(p.message);
      return m;
    };
    const socket = createServer((conn) => { conn.on("error", () => {}); conn.on("data", (d) => {
      const { method, params } = JSON.parse(String(d));
      const say = (result) => conn.write(JSON.stringify({ result }) + "\\n");
      if (method === "hello") return say({ version: liveVersion() });
      if (method === "send" && params.to === ${JSON.stringify(LEAD)}) {
        server.got++;
        if (server.mode === "hold") return;
        if (server.mode === "drop") return conn.end();
        told.push(params.message);
      }
      if (method !== "send" || params.to === ${JSON.stringify(LEAD)}) return say({ state: "delivered", to: params?.to });
      try {
        say(send(params));
      } catch (e) {
        conn.write(JSON.stringify({ error: { message: e.message, code: e.code } }) + "\\n");
      }
    }); });
    await new Promise((r) => socket.listen(SOCKET(), r));
    const { until: came } = await import(${JSON.stringify(UNTIL)});
    const procs = [];
    const launch = (slot, address) => {
      const p = spawn(process.execPath, [mod + "/hub/hub-run.js", "feature", "runbook", slot, "--action", "run"], { stdio: ["pipe", "ignore", "pipe"], env: { ...process.env, COORD_AS_SLOT: "" } });
      p.err = ""; p.stderr.on("data", (d) => (p.err += d));
      p.stdin.end(JSON.stringify({ address }));
      p.ended = came(() => p.exitCode !== null || p.signalCode !== null, "a Step's process ending").then(() => ({ code: p.exitCode, signal: p.signalCode }));
      procs.push(p);
    };
    runbook.setLaunch(launch);
    const methods = { send: (p) => (p.to === ${JSON.stringify(SLOT)} ? send(p) : { state: "delivered" }) };
    const as = async (args, slot = null) => { const r = await runHere(args, { as: slot, methods }); if (r.code) throw new Error(r.stderr); return r; };
    const change = (c, slot) => as(["feature", "runbook", ${JSON.stringify(SLOT)}, "--change", JSON.stringify(c)], slot);
    const all = () => hubLog().state().slots[${JSON.stringify(SLOT)}].plugins.runbook;
    const step = (id) => all().states["demo/" + id] ?? {};
    const until = (what) => came(what, () => what + " " + JSON.stringify(all().states) + procs.map((p) => p.err));
    let look = runbook.watcher();
    const watch = (ms = 0) => look({ state: hubLog().state(), now: Date.now() + ms });
    // A hub restarted: its new server's watch remembers nothing.
    const restart = () => (look = runbook.watcher());
    const slow = ${JSON.stringify(SLOW)};
    await as(["feature", "scripts", "demo", "--change", JSON.stringify({ propose: { name: "slow", path: "tools/slow.mjs", content: slow, hash: hashOf(slow), description: "slow", by: ${JSON.stringify(SLOT)} } })]);
    await as(["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name: "slow", hash: hashOf(slow) } })]);
    await as(["feature", "templates", "hub", "--change", JSON.stringify({ ship: { demo: { items: ${JSON.stringify(items)} } } })]);
    const begin = () => change({ use: "demo" });
    const fixes = () => (all().sections.demo ?? []).filter((o) => o.add?.id.startsWith("fix-")).map((o) => o.add.text);
    // The Runbook changed by the command's own process, as the slot's agent unless "slot" says otherwise, killed as its first
    // Event whose change has "verb" is on the log.
    const changeCutOff = async (c, verb, slot = ${JSON.stringify(SLOT)}) => {
      const killed = "data:text/javascript," + encodeURIComponent('const log = (await import(' + JSON.stringify("file://" + mod + "/worker/hub-log.js") + ')).hubLog(); const { append } = log; log.append = (e) => { const r = append(e); if (e.change?.' + verb + ') process.kill(process.pid, "SIGKILL"); return r; };');
      const p = spawn(process.execPath, ["--import", killed, mod + "/hub/hub-run.js", "feature", "runbook", ${JSON.stringify(SLOT)}, "--change", JSON.stringify(c)], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, COORD_AS_SLOT: slot } });
      let err = ""; p.stderr.on("data", (d) => (err += d));
      await came(() => p.exitCode !== null || p.signalCode !== null, "the changing process ending");
      if (p.signalCode !== "SIGKILL") throw new Error("The changing process wasn't cut off: " + err);
      return { signal: p.signalCode, begun: Object.values(all().states).filter((x) => x.state === "running").length };
    };
    const closeCutOff = async (id, verb = "close") => {
      const cut = await changeCutOff({ close: "demo/" + id }, verb);
      return { ...cut, closed: step(id).state };
    };
    const { readFileSync, existsSync } = await import("node:fs"); const { homedir } = await import("node:os");
    const ran = () => (existsSync(homedir() + "/ran") ? readFileSync(homedir() + "/ran", "utf8").trim().split("\\n").length : 0);
    const said = await (async () => { ${code} })();
    for (const p of procs) p.kill("SIGKILL");
    console.log(JSON.stringify(said));
    process.exit(0);`], { env: env(home), encoding: "utf8" });
  return JSON.parse(stdout.trim().split("\n").pop());
}

// Each on a hub of its own, several at once.
describe("a Step cut off", { concurrency: 5 }, () => {
test("an Action Step whose process is killed before it closed the Step is run again within a minute, and closes once", async (t) => {
  const r = await cutOff(t, [TELL, AFTER], `
    server.mode = "hold";
    await begin();
    await until(() => server.got === 1);
    procs[0].kill("SIGKILL");
    await procs[0].ended;
    const left = step("tell").state;
    server.mode = "answer";
    watch(); watch(1000);
    await until(() => step("tell").state === "done");
    await procs[1].ended;
    watch(120000);
    return { left, state: step("tell"), next: step("after").state, told, launched: procs.length, fixes: fixes() };`);
  assert.equal(r.left, "running", "nothing closed it");
  assert.deepEqual(r.told, ["It landed."]);
  assert.equal(r.next, "running", "what follows went on");
  assert.equal(r.launched, 2, "run again once");
  assert.equal(r.state.pid, undefined, "no process is named on a finished Step");
  assert.deepEqual(r.fixes, []);
});

test("a hub's server that stops before it answers ends the same way: the Step's process says so, and the next server's watch runs it again", async (t) => {
  const r = await cutOff(t, [TELL, AFTER], `
    server.mode = "drop";
    await begin();
    const ended = await procs[0].ended;
    const left = step("tell").state;
    server.mode = "answer";
    restart();
    watch();
    await until(() => step("tell").state === "done");
    return { ended, err: procs[0].err, left, told, launched: procs.length };`);
  assert.equal(r.ended.code, 1, r.err);
  assert.match(r.err, /stopped before it answered/, "never ended without a word");
  assert.equal(r.left, "running");
  assert.deepEqual(r.told, ["It landed."]);
  assert.equal(r.launched, 2);
});

test("a Step whose process never started is run within a minute, and one from before processes were kept is left alone", async (t) => {
  const r = await cutOff(t, [TELL, AFTER], `
    runbook.setLaunch(() => {});
    await begin();
    runbook.setLaunch(launch);
    watch(5000);
    const early = procs.length;
    watch(50000);
    await until(() => step("tell").state === "done");
    const s = hubLog().state();
    const old = JSON.parse(JSON.stringify(s));
    old.slots["${SLOT}"].plugins.runbook.states["demo/tell"] = { state: "running", at: "2026-01-01T00:00:00.000Z", by: null };
    return { early, told, launched: procs.length, old: runbook.waitsOver(old, Date.now()) };`);
  assert.equal(r.early, 0, "given time to start");
  assert.equal(r.launched, 1);
  assert.deepEqual(r.told, ["It landed."]);
  assert.deepEqual(r.old, []);
});

test("an Action Step still running is left alone however long it takes, and no second process runs it", async (t) => {
  const r = await cutOff(t, [TELL, AFTER], `
    server.mode = "hold";
    await begin();
    await until(() => server.got === 1);
    for (const hours of [1, 2, 30]) watch(hours * 3600000);
    restart(); watch(3600000);
    const watched = procs.length;
    launch("${SLOT}", "demo/tell");
    const second = await procs[1].ended;
    return { watched, second, err: procs[1].err, state: step("tell").state, got: server.got };`);
  assert.equal(r.watched, 1);
  assert.equal(r.second.code, 2, r.err);
  assert.match(r.err, /being run already/);
  assert.equal(r.state, "running");
  assert.equal(r.got, 1);
});

test("two processes launched for one cut-off Step at once: one alone runs it", async (t) => {
  const r = await cutOff(t, [TELL, AFTER], `
    server.mode = "hold";
    await begin();
    await until(() => server.got === 1);
    procs[0].kill("SIGKILL"); await procs[0].ended;
    server.mode = "answer";
    for (let i = 0; i < 4; i++) launch("${SLOT}", "demo/tell");
    const ends = await Promise.all(procs.slice(1).map((p) => p.ended));
    return { ends: ends.map((e) => e.code).sort(), told, state: step("tell").state };`);
  assert.deepEqual(r.told, ["It landed."]);
  assert.equal(r.state, "done");
  assert.deepEqual(r.ends, [0, 2, 2, 2]);
});

test("an Action Step cut off each time it's run fails after the third, never run forever", async (t) => {
  const r = await cutOff(t, [TELL, AFTER], `
    server.mode = "drop";
    await begin();
    for (let i = 1; i <= 3; i++) { await procs[i - 1].ended; watch(i * 61000); await until(() => procs.length === i + 1); }
    await procs[3].ended;
    watch(10 * 61000);
    return { got: server.got, launched: procs.length, fixes: fixes() };`);
  assert.equal(r.got, 3);
  assert.equal(r.launched, 4);
  assert.equal(r.fixes.length, 1);
  assert.match(r.fixes[0], /^demo\/tell failed: it was cut off/);
});

test("a Script Step cut off fails with a fix Step saying so, its script never run twice by itself; a hub restarted between or not", async (t) => {
  const r = await cutOff(t, [{ id: "slow", kind: "script", text: "Slow.", with: { script: "demo/slow", args: ["{worktree}/../../../../ran"] } }, AFTER], `
    await change({ use: "demo" });
    return {};`.replace("await change", `const m = hubLog().state().slots["${SLOT}"].machine; hubLog().append({ type: "stats.read", machine: m, stats: { ...hubLog().state().stats?.[m], home: homedir() } });
    await change`).replace("return {};", `
    await until(() => ran() === 1);
    procs[0].kill("SIGKILL"); await procs[0].ended;
    restart(); watch();
    await until(() => fixes().length === 1);
    await procs[1].ended;
    watch(120000);
    return { ran: ran(), fixes: fixes(), fix: step("fix-1").state, slow: step("slow"), launched: procs.length };`));
  assert.equal(r.ran, 1);
  assert.match(r.fixes[0], /^demo\/slow failed: it was cut off as it ran.*may have/s);
  assert.equal(r.fix, "running", "its agent's to look at");
  assert.equal(r.slow.state, undefined);
  assert.equal(r.slow.pid, undefined);
  assert.equal(r.launched, 2);
});

test("a script the agent asked for, cut off as it ran once approved, closes its Wait saying so, never run twice", async (t) => {
  const r = await cutOff(t, [AFTER], `
    await begin();
    await change({ add: { kind: "wait", text: "Run it.", with: { for: "script", script: "demo/slow", args: [homedir() + "/ran"] } }, now: true });
    const p = spawn(process.execPath, [mod + "/hub/hub-run.js", "feature", "scripts", "demo", "--action", "settle"], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, COORD_AS_SLOT: "" } });
    const ended = new Promise((r) => p.on("exit", r));
    const wait = () => Object.entries(all().states).find(([a]) => a.endsWith("script"));
    p.stdin.end(JSON.stringify({ slot: "${SLOT}", address: wait()[0] }));
    await until(() => ran() === 1);
    p.kill("SIGKILL"); await ended;
    const left = wait()[1].state;
    watch();
    await until(() => wait()[1].state === "done");
    return { left, wait: wait()[1], ran: ran() };`);
  assert.equal(r.left, "running");
  assert.match(r.wait.note, /cut off as it ran/);
  assert.equal(r.ran, 1);
});

test("a land Step cut off goes on from its landing once that's recorded, and fails when none is, never landing twice", async (t) => {
  // A process that's gone took the Step up; what its landing recorded since is each case's.
  const land = (landing) => cutOff(t, [{ id: "land", kind: "action", text: "Land.", with: { action: "land", summary: "It." } }, AFTER], `
    {
      const s = hubLog().state();
      await as(["issue", "leash", "demo#t1", "free"]);
    }
    runbook.setLaunch(() => {});
    await begin();
    runbook.setLaunch(launch);
    const gone = spawn(process.execPath, ["-e", ""]); await new Promise((r) => gone.on("exit", r));
    await change({ taken: "demo/land", pid: gone.pid, was: 0 });
    const { writeSlot } = await import(mod + "/worker/records.js");
    if (${JSON.stringify(landing)}) writeSlot("${SLOT}", { landing: { ...${JSON.stringify(landing)}, at: new Date().toISOString() } });
    watch();
    await until(() => procs.length === 1); await procs[0].ended;
    return { land: step("land"), after: step("after").state ?? null, fixes: fixes(), err: procs[0].err };`);
  const [landed, open, none] = await Promise.all([land({ method: "push", state: "landed", commit: "abc", note: "abc" }), land({ method: "pr", state: "pr", url: "https://example.test/1" }), land(null)]);
  assert.equal(landed.land.state, "done", JSON.stringify(landed));
  assert.equal(landed.after, "running");
  assert.deepEqual([open.land.state, open.land.waiting], ["running", { landing: true }]);
  assert.equal(none.fixes.length, 1);
  assert.match(none.fixes[0], /cut off/);
});

test("a Step due whose Runbook's change was cut off before it was begun is begun within a minute, once, and handed to its agent; a hub restarted between or not", async (t) => {
  const cut = (between) => cutOff(t, [FIRST, AFTER], `
    await begin();
    handed.length = 0;
    const left = await closeCutOff("first");
    watch(); watch(5000);
    const early = step("after").state ?? null;
    ${between}
    watch(40000);
    await until(() => handed.length);
    const at = step("after").at;
    watch(80000); watch(200000); watch(400000);
    return { left, early, state: step("after"), at, handed };`);
  for (const r of await Promise.all([cut(""), cut("restart(); watch(6000);")])) {
    assert.deepEqual(r.left, { signal: "SIGKILL", begun: 0, closed: "done" }, "closed, and nothing begun after it");
    assert.equal(r.early, null, "its own process is given time to begin it");
    assert.deepEqual([r.state.state, r.state.at], ["running", r.at]);
    assert.deepEqual(r.handed, [[SLOT, "demo/after", "coordinator"]]);
  }
});

test("a Step Coordinator runs that was due and never begun is begun and run, and what follows it too", async (t) => {
  const r = await cutOff(t, [FIRST, TELL, AFTER], `
    await begin();
    await closeCutOff("first");
    watch(); watch(40000);
    await until(() => step("after").state === "running");
    return { told, tell: step("tell").state };`);
  assert.deepEqual([r.told, r.tell], [["It landed."], "done"]);
});

test("a due Step several processes begin at once is begun once, and one begun already never again", async (t) => {
  const r = await cutOff(t, [FIRST, AFTER], `
    await begin();
    handed.length = 0;
    await closeCutOff("first");
    const go = () => new Promise((r) => { const p = spawn(process.execPath, [mod + "/hub/hub-run.js", "feature", "runbook", "${SLOT}", "--action", "begin"], { stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, COORD_AS_SLOT: "" } }); p.on("exit", r); });
    const codes = await Promise.all([go(), go(), go(), go()]);
    const seq = () => hubLog().state().seq;
    const { at } = step("after"); const n = seq();
    codes.push(await go());
    return { codes, handed, same: step("after").at === at, wrote: seq() - n };`);
  assert.deepEqual(r.codes, [0, 0, 0, 0, 0]);
  assert.equal(r.handed.length, 1);
  assert.deepEqual([r.same, r.wrote], [true, 0], "nothing written with nothing due");
});

test("a Work Step begun and never handed over, its process killed between, is handed to its agent within a minute, once; led or not, a hub restarted between or not", async (t) => {
  const cut = (between, more) => cutOff(t, [FIRST, AFTER], `
    await begin();
    handed.length = 0; heard.length = 0;
    const left = await closeCutOff("first", "begin");
    watch(); watch(5000);
    const early = heard.length;
    ${between}
    watch(40000);
    await until(() => heard.length);
    for (const s of [80, 200, 400, 900]) watch(s * 1000);
    restart(); watch(1000000); watch(1100000);
    await new Promise((r) => setTimeout(r, 1500));
    return { left, early, handed, heard };`, more);
  for (const r of await Promise.all([cut(""), cut("", { led: true }), cut("restart(); watch(6000);")])) {
    assert.deepEqual(r.left, { signal: "SIGKILL", begun: 1, closed: "done" }, "begun, and its agent never told");
    assert.equal(r.early, 0, "its own process is given time to hand it over");
    assert.deepEqual(r.handed, [[SLOT, "demo/after", "coordinator"]]);
    assert.equal(r.heard.length, 1);
    assert.match(r.heard[0], /^Your current Step, demo\/after:\nAfter\./);
  }
});

test("a slot with no agent is started for a Work Step begun and never handed over", async (t) => {
  const r = await cutOff(t, [FIRST, AFTER], `
    await begin();
    agents.length = 0; heard.length = 0;
    const { hubSettings, setHubSettings } = await import(mod + "/worker/hub-settings.js"); setHubSettings({ machines: [hubSettings().self] });
    const starts = []; runbook.setStart((slot) => starts.push(slot));
    await closeCutOff("first", "begin");
    watch(); watch(40000);
    const before = starts.length;
    await until(() => heard.length);
    watch(50000); watch(60000);
    return { before, starts, kept: hubLog().state().pending["${SLOT}"]?.length };`);
  assert.deepEqual(r, { before: 0, starts: [SLOT], kept: 1 });
});

test("a Wait's document never put up for review, its process killed as the Wait began, is put up within a minute, once; a hub restarted between or not", async (t) => {
  const plan = planIn(scratch(t), "Do it.");
  const cut = (between) => cutOff(t, [FIRST, { id: "approve", kind: "wait", text: "Approve it.", with: { for: "document", document: "map" } }, AFTER], `
    await begin();
    await as(["doc", "publish", ${JSON.stringify(plan)}, "--name", "map", "--slug", "demo#t1"], "${SLOT}");
    const plans = () => (hubLog().state().issues.demo.t1.plans ?? []).map((p) => [p.target, p.by]);
    const left = await closeCutOff("first", "begin");
    const none = plans();
    watch(); watch(5000);
    ${between}
    watch(40000);
    await until(() => plans().length);
    await until(() => !step("approve").owed);
    const { seq } = hubLog().state();
    watch(120000); watch(300000); restart(); watch(400000); watch(500000);
    await new Promise((r) => setTimeout(r, 1500));
    return { left, none, plans: plans(), wrote: hubLog().state().seq - seq, state: step("approve").state };`);
  for (const r of await Promise.all([cut(""), cut("restart(); watch(6000);")])) {
    assert.deepEqual(r.left, { signal: "SIGKILL", begun: 1, closed: "done" });
    assert.deepEqual(r.none, [], "begun, and nothing before the user");
    assert.deepEqual(r.plans, [["map", SLOT]]);
    assert.equal(r.wrote, 0, "nothing more once it's up");
    assert.equal(r.state, "running");
  }
});

test("a Step handed over in the agent's own step answer is never sent to it, nor is one it read itself after its close was cut off", async (t) => {
  const looks = `watch(); for (const s of [40, 120, 300]) watch(s * 1000); restart(); watch(400000); watch(500000); await new Promise((r) => setTimeout(r, 1500));`;
  const [answered, read] = await Promise.all([
    cutOff(t, [FIRST, AFTER], `await begin(); heard.length = 0;
      const { stdout } = await change({ close: true }, "${SLOT}"); ${looks} return { stdout, heard, state: step("after") };`),
    cutOff(t, [FIRST, AFTER], `await begin(); heard.length = 0;
      await closeCutOff("first", "begin");
      const { stdout } = await change({}, "${SLOT}"); ${looks} return { stdout, heard, state: step("after") };`),
  ]);
  for (const r of [answered, read]) {
    assert.match(r.stdout, /^Your current Step, demo\/after:/);
    assert.deepEqual(r.heard, []);
    assert.equal(r.state.state, "running");
  }
});

test("the user's answer to a question, its process killed before the agent was told, reaches it within a minute, once", async (t) => {
  const r = await cutOff(t, [FIRST], `
    await begin();
    await change({ add: { kind: "wait", text: "Which store?", with: { for: "answer", choices: ["One", "Two"] } }, now: true }, "${SLOT}");
    heard.length = 0;
    await changeCutOff({ close: "demo/answer", result: "Two" }, "close", "");
    watch(); watch(5000);
    const early = heard.length;
    watch(40000);
    await until(() => heard.length);
    for (const s of [120, 300]) watch(s * 1000);
    restart(); watch(400000); watch(500000);
    await new Promise((r) => setTimeout(r, 1500));
    return { early, heard };`);
  assert.equal(r.early, 0);
  assert.equal(r.heard.length, 1);
  assert.match(r.heard[0], /demo\/answer \(Which store\?\) finished: Two\n.*Your current Step, demo\/first:/s);
});

test("two processes telling an agent of one Step at once: it's told once", async (t) => {
  const r = await cutOff(t, [FIRST, AFTER], `
    await begin(); heard.length = 0;
    await closeCutOff("first", "begin");
    const go = () => new Promise((r) => { const p = spawn(process.execPath, [mod + "/hub/hub-run.js", "feature", "runbook", "${SLOT}", "--action", "begin"], { stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "" } }); p.on("exit", r); });
    return { codes: await Promise.all([go(), go(), go(), go()]), heard };`);
  assert.deepEqual(r.codes, [0, 0, 0, 0]);
  assert.equal(r.heard.length, 1);
});
});
