// The hub's machine work for slots (machines whose login ended, and Lost Agents), as the mod asks for it: each
// action goes from the mod through the hub's API to the hub, which does it on the slot's machine with real git in
// scratch homes and opens or closes the slot's space in the user's Herdr through herdr-core (a stand-in that keeps
// its terminals), by the labels the Herdr app places terminals by. The mod itself opens and closes nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { MOD, slotRecord, setHub, agentTerminals, fakeTerminals, putTerminal, node, loseProgram } from "./helpers.js";
import { resetFake, slots, hubRun, workHub, runTab, stateOf, loginLost, hcLog, keeperRead, recoverRun, runningAgent } from "./work-helpers.js";

beforeEach(resetFake);

// Two slots' agents on mini (demo@t2's idle, demo@t3's working), each Claude's session there, a plain shell too when
// `shell`, demo@t4 with only its shell, and mini's login ended; relogin run there, answering what it did and what it sent.
async function relogged(t, { shell }) {
  const home = workHub(t, { machines: ["m", "mini"] });
  for (const [slug, title] of [["t2", "Speed up"], ["t3", "Slow down"], ["t4", "Stop"]]) {
    hubRun(home, "issue", "new", slug, title, "--repos", "demo");
    await slots.startIssue("~/Development", { slug, repos: ["demo"] }, { on: "mini" });
  }
  // demo@t2's agent idle, demo@t3's working, and a plain shell, all in the old login; each Claude's session there.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals.find((x) => x.address === "mini/t1").status = { app: "claude-code", state: "done" };
  kept.terminals.find((x) => x.address === "mini/t3").status = { app: "claude-code", state: "working" };
  kept.terminals = kept.terminals.filter((x) => x.address !== "mini/t5");
  writeFileSync(file, JSON.stringify(kept));
  if (shell) putTerminal(home, { address: "mini/t9", cwd: join(home, "m/mini") });
  const old = spawn("sleep", ["600"]);
  t.after(() => old.kill());
  const mini = join(home, "m/mini");
  mkdirSync(join(mini, ".claude/sessions"), { recursive: true });
  writeFileSync(join(mini, ".claude/sessions", `${old.pid}.json`), JSON.stringify({ pid: old.pid, sessionId: "abc-123" }));
  writeFileSync(join(mini, ".fake-hc.json"), JSON.stringify({ machines: [], terminals: ["t1", "t3"].map((address) => ({ address, pid: process.pid, labels: {}, state: "live" })) }));
  loginLost(home, "mini");
  assert.match(hubRun(home, "machine", "check", "mini"), /"id":"login"/, "the setup check shows it");

  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const sent = [];
    const out = await runHere(["machine", "relogin", "mini"], { methods: { send: (p) => (sent.push(p), {}), peek: () => null, take: () => ({}) } });
    console.log(JSON.stringify({ ...out, sent }));`);
  assert.equal(r.code, 0, r.stderr);
  return { home, mini, r };
}

test("a machine whose herdr-core runs in a login that has ended: the hub restarts it from its SSH login, carries each agent onto it once it isn't working, and tells the user of the terminals left in the old login", async (t) => {
  const { home, mini, r } = await relogged(t, { shell: true });
  assert.deepEqual(hcLog(mini).filter((a) => a[0] === "server"), [["server", "restart"]], "herdr-core restarted there, over the hub's SSH");
  assert.ok(!existsSync(join(mini, ".login-lost")), "what it starts has a login again");
  const calls = hcLog(home);
  assert.ok(calls.some((a) => a[0] === "wait" && a[1] === "mini/t3"), "the working agent waited for");
  assert.ok(!calls.some((a) => a[0] === "wait" && a[1] === "mini/t1"), "the idle one not");
  const carried = agentTerminals(home).filter((x) => x.argv?.includes("--replaces"));
  assert.deepEqual(carried.map((x) => [x.labels["coord.slot"], x.argv.slice(-4).join(" ")]).sort(), [["demo@t2", "--session abc-123 --replaces t1"], ["demo@t3", "--session abc-123 --replaces t3"]]);
  const shells = fakeTerminals(home).filter((x) => x.labels["coord.shell"]);
  assert.deepEqual(shells.map((x) => x.labels["coord.shell"]).sort(), ["demo@t2", "demo@t3", "demo@t4"], "each slot's shell a new one");
  assert.ok(!shells.some((x) => ["mini/t2", "mini/t4", "mini/t6"].includes(x.address)), "those in the old login ended");
  assert.equal(r.sent.length, 1, "the user told once");
  assert.equal(r.sent[0].to, "user");
  assert.match(r.sent[0].message, /^herdr-core on mini was running in a macOS login that had ended/);
  assert.ok(!r.sent[0].message.includes("Not carried"), "every agent carried on, so none named");
  assert.match(r.sent[0].message, /still run in the old login: mini\/t9\b/);
  assert.ok(!JSON.parse(hubRun(home, "machine", "check", "mini")).problems.some((p) => p.id === "login"), "checked healthy");

  // The hub's own computer is never restarted from SSH: the user is told why.
  const self = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const sent = [];
    const out = await runHere(["machine", "relogin", "m"], { methods: { send: (p) => (sent.push(p), {}) } });
    console.log(JSON.stringify({ ...out, sent }));`);
  assert.equal(self.code, 2);
  assert.match(self.sent[0].message, /the hub couldn't restart it: m is the hub's own computer/);
});

test("a machine's login restarted with every agent carried on and nothing left in the old login tells the user nothing", async (t) => {
  const { home, r } = await relogged(t, { shell: false });
  assert.equal(agentTerminals(home).filter((x) => x.argv?.includes("--replaces")).length, 2, "both agents carried on");
  assert.deepEqual(r.sent, [], "routine: no message to the user");
});

test("a start on a machine whose login has ended restarts its herdr-core first, then starts there", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  loginLost(home, "mini");
  hubRun(home, "issue", "new", "t2", "Speed up", "--repos", "demo");
  assert.equal(await slots.startIssue("~/Development", { slug: "t2", repos: ["demo"] }, { on: "mini" }), "demo@t2: started on mini, a new slot in the group Default");
  assert.deepEqual(hcLog(join(home, "m/mini")).filter((a) => a[0] === "server"), [["server", "restart"]]);
  assert.ok(!stateOf(home).checks.mini.problems.some((p) => p.id === "login"));
});

test("the hub's server relogins a machine once per loss of its login, again only after it's been read healthy", async () => {
  const { reloginer } = await import(join(MOD, "hub/server.js"));
  const started = [];
  const relogin = reloginer((m) => started.push(m));
  for (const [m, login] of [["mini", false], ["mini", false], ["box", true], ["mini", true], ["mini", false], ["box", undefined]]) relogin(m, login);
  assert.deepEqual(started, ["mini", "mini"], "an older coord's reading, without login, is left alone");
});

test("a Lost Agent (herdr-core lost its program and left a shell in its terminal) is resumed in its space, told why first, the shell ended by its start, the user told nothing since nothing needs them", async (t) => {
  const home = workHub(t);
  const term = await runningAgent(t, home, "t20");
  loseProgram(home, term.address);
  const read = keeperRead(home);
  assert.deepEqual(read.lost, [{ slot: "demo@t20", address: term.address }]);
  assert.deepEqual(read.agents, {}, "State drops it as before");
  const { recovered, calls } = recoverRun(home, [`demo@t20=${term.address}`]);
  assert.equal(recovered[0].slot, "demo@t20");
  const { LOST_TOLD } = await import(join(MOD, "hub/work.js"));
  assert.deepEqual(calls.find(([k]) => k === "send")[1], { from: { name: "coordinator" }, to: "demo@t20", message: LOST_TOLD }, "told first, from the coordinator");
  assert.ok(calls.some(([k, p]) => k === "admit" && p.slot === "demo@t20" && p.on === "m"), "through the throttle like any start");
  const fresh = agentTerminals(home).at(-1);
  assert.notEqual(fresh.address, term.address);
  assert.equal(fresh.labels["herdr.space"], term.labels["herdr.space"], "a tab of its own space");
  assert.deepEqual(fresh.argv.slice(-3), ["--resume", "--replaces", term.address], "its conversation carried on, the shell ended once it can run");
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t20/launch.json"), "utf8"));
  assert.ok(launch.first.includes(LOST_TOLD), "the message is its first prompt");
  assert.deepEqual(calls.filter(([k, p]) => k === "send" && p.to === "user"), [], "resumed is routine: no message to the user");
  // Its tab's own start ends the shell herdr-core left.
  const tab = await runTab(t, home, fresh);
  assert.equal(tab.code, 0);
  assert.ok(!agentTerminals(home).some((x) => x.address === term.address), "the shell ended");
});

test("only a Lost Agent is recovered: an agent that exited, one the user ended, and a Claude the user quit in a shell of their own aren't", async (t) => {
  const home = workHub(t);
  const term = await runningAgent(t, home, "t21");
  const file = join(home, ".fake-hc.json");
  const set = (change) => {
    const kept = JSON.parse(readFileSync(file, "utf8"));
    kept.terminals = change(kept.terminals);
    writeFileSync(file, JSON.stringify(kept));
  };
  // Its Claude exited: herdr-core finishes the terminal.
  set((ts) => ts.map((x) => (x.address === term.address ? { ...x, status: null, state: "finished", exit_code: 0 } : x)));
  assert.deepEqual(keeperRead(home).lost, []);
  // Ended with hc kill (a close, the throttle): gone.
  set((ts) => ts.map((x) => (x.address === term.address ? { ...x, status: "working", state: "live" } : x)));
  keeperRead(home);
  set((ts) => ts.filter((x) => x.address !== term.address));
  assert.deepEqual(keeperRead(home).lost, []);
  // A Claude the user started in a shell of theirs in the slot's worktree, then quit: the shell stays, unlabelled.
  putTerminal(home, { address: "t40", cwd: join(home, ".herdr/worktrees/demo/t21"), argv: ["/bin/zsh", "-l"], keep: true, status: "working", pid: 40, labels: { "coord.slot": "demo@t21" } });
  assert.deepEqual(Object.keys(keeperRead(home).agents), ["demo@t21"]);
  assert.equal(agentTerminals(home).find((x) => x.address === "t40").labels["coord.agent"], undefined, "not coord's start: never labelled");
  set((ts) => ts.map((x) => (x.address === "t40" ? { ...x, status: null } : x)));
  assert.deepEqual(keeperRead(home).lost, []);
});

test("a Lost Agent that can't come back is flagged lost, saying why, and its next start clears it; one with a closed issue and nothing left to do is left as it is", async (t) => {
  const home = workHub(t);
  const term = await runningAgent(t, home, "t22");
  loseProgram(home, term.address);
  keeperRead(home);
  // Its machine no longer runs agents.
  setHub(home, { machines: [] });
  const { recovered, calls } = recoverRun(home, [`demo@t22=${term.address}`]);
  assert.match(recovered[0].lost, /m doesn't run agents now/);
  assert.deepEqual(slotRecord(home, "demo@t22").badges.find((b) => b.name === "lost").label, recovered[0].lost);
  assert.ok(!calls.some(([k, p]) => k === "send" && p.to === "demo@t22"), "nothing kept for a start that won't come");
  assert.match(calls.find(([k, p]) => k === "send" && p.to === "user")[1].message, /^Couldn't resume after their agents were lost .*flagged lost: demo@t22/);
  // Back on, Resume starts it, which clears the flag.
  setHub(home, { machines: ["m"] });
  hubRun(home, "slot", "resume", "demo@t22");
  assert.ok(!(slotRecord(home, "demo@t22").badges ?? []).some((b) => b.name === "lost"));
  // A closed issue's lost slot with no tasks left: nothing done, nothing said.
  const other = await runningAgent(t, home, "t23");
  loseProgram(home, other.address);
  keeperRead(home);
  hubRun(home, "issue", "close", "t23");
  for (const { add } of slotRecord(home, "demo@t23").plugins.runbook.sections[""]) hubRun(home, "feature", "runbook", "demo@t23", "--change", JSON.stringify({ remove: add.id }));
  const after = recoverRun(home, [`demo@t23=${other.address}`]);
  assert.deepEqual(after.recovered, []);
  assert.deepEqual(after.calls.filter(([k]) => k === "send"), []);
});

test("a Lost Agent on a machine short of memory is held by the throttle, not started, and the shell left", async (t) => {
  const home = workHub(t);
  const term = await runningAgent(t, home, "t24");
  loseProgram(home, term.address);
  keeperRead(home);
  const before = agentTerminals(home).length;
  const { recovered } = recoverRun(home, [`demo@t24=${term.address}`], { held: true });
  assert.equal(recovered[0].said, "held until memory clears on m");
  assert.equal(agentTerminals(home).length, before, "nothing opened");
});
