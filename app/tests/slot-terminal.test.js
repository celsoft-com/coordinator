// A slot's terminals: one tab in its space, its Claude on top with three quarters of the height and a shell in its
// worktree below, however its agent starts, ends and starts again. The hub arranges them in the Herdr app's own layout
// (the document it keeps in each machine's herdr-core), here the stand-in's, read back as the app draws it (panesIn).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fakeTerminals, herdrApp, loseProgram, node, panesIn, placeOn, putTerminal } from "./helpers.js";
import { resetFake, slots, hubRun, workHub, keepAgents, keeperRead, recoverRun, runTab, SERVER_THROTTLE, stateOf } from "./work-helpers.js";

beforeEach(resetFake);

const SLOT = "demo@t1";
const file = (home) => join(home, ".fake-hc.json");
const hcState = (home) => (existsSync(file(home)) ? JSON.parse(readFileSync(file(home), "utf8")) : { machines: [], terminals: [] });
const change = (home, f) => {
  const s = hcState(home);
  f(s);
  writeFileSync(file(home), JSON.stringify(s));
};
const set = (home, address, more) => change(home, (s) => Object.assign(s.terminals.find((x) => x.address === address), more));
const live = (home) => fakeTerminals(home).filter((x) => x.state !== "finished");
const agentOf = (home) => live(home).filter((x) => x.labels["coord.slot"] === SLOT).at(-1);
const shellOf = (home) => {
  const all = live(home).filter((x) => x.labels["coord.shell"] === SLOT);
  assert.equal(all.length, 1, "one shell");
  return all[0];
};
const local = (t) => t.address.split("/").pop();
// The slot's space has one tab: its agent above its shell, three quarters to one, both the full width.
function both(home, on = "") {
  const agent = agentOf(home);
  const shell = shellOf(home);
  assert.equal(shell.labels["herdr.space"], agent.labels["herdr.space"], "one space");
  assert.equal(shell.labels["herdr.tab"], agent.labels["herdr.tab"], "one tab");
  assert.deepEqual(panesIn(home, agent.labels["herdr.space"], on), [[
    { terminal: local(agent), left: 0, top: 0, width: 100, height: 75 },
    { terminal: local(shell), left: 0, top: 75, width: 100, height: 25 },
  ]]);
  return { agent, shell };
}
// Its shell alone, filling the same tab.
const alone = (home, shell) => assert.deepEqual(panesIn(home, shell.labels["herdr.space"]), [[{ terminal: local(shell), left: 0, top: 0, width: 100, height: 100 }]]);

// demo@t1 started by the hub, its Claude reporting a status.
async function started(t, on = "m") {
  const home = workHub(t, { machines: on === "m" ? ["m"] : ["m", on] });
  hubRun(home, "issue", "new", "t1", "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on });
  working(home);
  return home;
}
function working(home) {
  const a = agentOf(home);
  set(home, a.address, { status: "working", foreground: { argv: a.argv, pid: a.pid } });
}
const askShell = (home, slot = SLOT) => JSON.parse(hubRun(home, "slot", "shell", slot));

test("a slot the hub starts has one tab, its agent above a shell in its worktree", async (t) => {
  const home = await started(t);
  const { shell } = both(home);
  assert.equal(shell.cwd, join(home, ".herdr/worktrees/demo/t1"));
  assert.deepEqual(shell.argv, [], "the machine's own shell");
  assert.equal(shell.labels["coord.slot"], undefined, "never taken for the slot's agent");
  assert.deepEqual(Object.keys(keepAgents(home).agents), [SLOT]);
});

test("a slot on another machine is arranged in that machine's own layout", async (t) => {
  const home = await started(t, "mini");
  both(home, "mini");
  assert.equal(hcState(home).docs[""], undefined, "the hub's own layout untouched");
});

// Each way an agent ends, as it really does: its terminal killed by Rest's own shut, or its program exiting, which
// herdr-core finishes, by itself or as the throttle's own close types /exit.
const exits = (home) => set(home, agentOf(home).address, { state: "finished", exit_code: 0, status: null });
const ENDS = {
  "Rest's shut": (home) => node(home, `const { spawnSync } = await import("node:child_process");
    const { hubLog } = await import(mod + "/worker/hub-log.js"); const { changeFeature } = await import(mod + "/worker/records.js");
    changeFeature(${JSON.stringify(SLOT)}, "rest", { ask: "rested" }, null);
    const r = spawnSync(process.execPath, [mod + "/hub/hub-run.js", "feature", "rest", ${JSON.stringify(SLOT)}, "--action", "shut"], { encoding: "utf8", input: JSON.stringify({ address: hubLog().state().agents[${JSON.stringify(SLOT)}].address }) });
    if (r.status !== 0) throw new Error(r.stderr); console.log("{}");`),
  "the throttle's close": (home) => {
    node(home, `const { Throttles } = await import(mod + "/worker/throttle.js"); const { hc } = await import(mod + "/worker/hc.js"); const { inSlots } = await import(mod + "/hub/server.js");
    const GB = 1024 ** 3; const read = () => inSlots(JSON.parse(hc()).terminals).map((a) => ({ ...a, machine: "m", status: "idle", idleSince: 1 }));
    const all = new Throttles(undefined, { hc, tell: () => {}, user: () => {}, on: () => true, agents: read,
      readings: () => ({ m: { sample: { total: 16 * GB, available: 0.1 * GB, swap: 0 }, memory: {} } }), save: () => {} });
    for (const now of [1e12, 1e12 + 61_000, 1e12 + 122_000]) all.tick(now);
    console.log("{}");`);
    assert.deepEqual(agentOf(home).typed, ["/exit"]);
    exits(home);
  },
  "its own exit": exits,
};

for (const [how, end] of Object.entries(ENDS))
  test(`its agent ending by ${how} leaves its space and its shell, and Resume puts the agent back above the same shell`, async (t) => {
    const home = await started(t);
    keepAgents(home);
    const { agent, shell } = both(home);
    end(home);
    assert.ok(!live(home).some((x) => x.address === agent.address), "its agent ended");
    assert.equal(shellOf(home).address, shell.address, "its shell runs on");
    alone(home, shell);
    assert.deepEqual(await slots.resume(null, { repo: "demo", group: "t1" }), { said: "resumed on m" });
    const again = both(home);
    assert.notEqual(again.agent.address, agent.address);
    assert.equal(again.shell.address, shell.address, "the same shell");
    assert.equal(again.agent.labels["herdr.tab"], agent.labels["herdr.tab"], "the same tab");
  });

test("a message waking a slot, and the throttle bringing one back, put its agent above the same shell", async (t) => {
  const home = await started(t);
  const { shell } = both(home);
  const gone = () => change(home, (s) => (s.terminals = s.terminals.filter((x) => x.address !== agentOf(home).address)));
  gone();
  const woken = node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    console.log(JSON.stringify(await runHere(["slot", "wake", ${JSON.stringify(SLOT)}], { methods: { admit: () => ({ held: false }), peek: () => "", take: () => {}, send: () => ({}) } })));`, { COORD_START_WAIT_MS: "300" });
  assert.equal(woken.code, 0, woken.stderr);
  assert.equal(both(home).shell.address, shell.address);
  gone();
  const brought = node(home, `${SERVER_THROTTLE}
    log.append({ type: "throttle.saved", throttle: { machines: { m: { level: "soft", asked: {}, away: [{ slot: ${JSON.stringify(SLOT)}, why: "idle", at: 1 }], ready: [] } } } });
    throttle.all = new Throttles(log.state().throttle, throttle.d).all;
    clear(1e12);
    console.log(JSON.stringify(await Promise.all(runs)));`, { COORD_START_WAIT_MS: "300" });
  assert.equal(brought[0]?.code, 0, brought[0]?.stderr);
  assert.equal(both(home).shell.address, shell.address);
});

test("a Lost Agent resumed takes the place of the shell herdr-core left, above the slot's own", async (t) => {
  const home = await started(t);
  const { agent, shell } = both(home);
  keeperRead(home);
  loseProgram(home, agent.address);
  assert.deepEqual(keeperRead(home).lost, [{ slot: SLOT, address: agent.address }]);
  recoverRun(home, [`${SLOT}=${agent.address}`]);
  const fresh = agentOf(home);
  assert.notEqual(fresh.address, agent.address);
  assert.equal((await runTab(t, home, fresh)).code, 0, "its start ends what herdr-core left");
  assert.equal(both(home).shell.address, shell.address);
});

test("a Claude the user runs in a slot's shell isn't its agent; taken on, it's the agent, above a shell again", async (t) => {
  const home = await started(t);
  const { agent, shell } = both(home);
  change(home, (s) => (s.terminals = s.terminals.filter((x) => x.address !== agent.address)));
  const old = spawn("sleep", ["30"]);
  t.after(() => old.kill());
  mkdirSync(join(home, ".claude/sessions"), { recursive: true });
  writeFileSync(join(home, ".claude/sessions", `${old.pid}.json`), JSON.stringify({ pid: old.pid, sessionId: "abc-123" }));
  set(home, shell.address, { status: "idle", pid: process.pid });
  assert.deepEqual(keepAgents(home).agents ?? {}, {}, "not the slot's agent");
  await slots.adopt({ id: `m/${shell.labels["herdr.space"]}`, machine: "m" }, { repo: "demo", group: "t1" }, { address: `m/${shell.address}` });
  const carried = agentOf(home);
  assert.deepEqual(carried.argv.slice(-4), ["--session", "abc-123", "--replaces", shell.address]);
  setTimeout(() => old.kill(), 200);
  assert.equal((await runTab(t, home, carried)).code, 0);
  assert.notEqual(both(home).shell.address, shell.address);
});

test("asking for a slot's shell: opened in its worktree when it has none, alone or below its running agent; there already, nothing changes", async (t) => {
  const home = await started(t);
  const { agent, shell } = both(home);
  // The user closed its shell while its agent runs.
  change(home, (s) => (s.terminals = s.terminals.filter((x) => x.address !== shell.address)));
  assert.equal(askShell(home).shell, both(home).shell.address);
  assert.equal(agentOf(home).address, agent.address, "its agent untouched");
  const version = hcState(home).docs[""]["herdr-app"].version;
  const { shell: same } = both(home);
  assert.equal(askShell(home).shell, same.address);
  assert.equal(hcState(home).docs[""]["herdr-app"].version, version, "nothing written");
  // A stopped slot with no terminal at all, as those from before are.
  change(home, (s) => (s.terminals = []));
  herdrApp(home);
  const opened = askShell(home);
  const now = shellOf(home);
  assert.equal(opened.shell, now.address);
  assert.equal(now.cwd, join(home, ".herdr/worktrees/demo/t1"));
  alone(home, now);
  assert.equal(live(home).length, 1, "no agent started");
});

test("asking for the shell of a slot that can't have one says why, starting nothing", async (t) => {
  const home = await started(t);
  change(home, (s) => (s.terminals = []));
  execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "worktree", "remove", "--force", join(home, ".herdr/worktrees/demo/t1")]);
  assert.throws(() => askShell(home), (e) => /its worktree is gone from m: Resume makes it again/.test(e.stderr));
  assert.ok(!existsSync(join(home, ".herdr/worktrees/demo/t1")));
  placeOn(home, "demo", "t2");
  assert.throws(() => askShell(home, "demo@t2"), (e) => /demo@t2 hasn't started yet/.test(e.stderr));
  assert.deepEqual(fakeTerminals(home), []);
});

test("a shell the user already has below the slot's agent becomes its shell, none added", async (t) => {
  const home = await started(t);
  const { agent, shell } = both(home);
  change(home, (s) => delete s.terminals.find((x) => x.address === shell.address).labels["coord.shell"]);
  assert.equal(askShell(home).shell, shell.address);
  assert.deepEqual([both(home).agent.address, live(home).length], [agent.address, 2]);
});

test("the layout is changed only where the slot is: other spaces and what the app keeps beside them stay, over another write landing first", async (t) => {
  const home = await started(t);
  const { agent, shell } = both(home);
  const other = { id: "sp-other", name: "Mine", folder: "/x", color: "ansi2", tabs: [{ id: "tb-other", name: "Notes", pinned: true, root: { id: "tb-other", type: "row", children: [{ id: "b1", type: "block", content: { terminal: "t900" }, size: { weight: 3 } }] } }] };
  putTerminal(home, { address: "t900", cwd: "/x", labels: { "herdr.space": "sp-other", "herdr.tab": "tb-other" } });
  change(home, (s) => {
    s.terminals = s.terminals.filter((x) => x.address !== shell.address);
    s.docRace = { ...s.docs[""]["herdr-app"].value, theme: "kept", spaces: [other, ...s.docs[""]["herdr-app"].value.spaces] };
  });
  askShell(home);
  const now = hcState(home).docs[""]["herdr-app"].value;
  assert.deepEqual(now.spaces.find((s) => s.id === "sp-other"), other);
  assert.equal(now.theme, "kept");
  assert.equal(both(home).agent.address, agent.address);
});

test("a layout in a shape the hub doesn't know is left as it is: the agent and shell still open in one tab, and the error is logged", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t1", "Fix it", "--repos", "demo");
  change(home, (s) => (s.docs = { "": { "herdr-app": { value: { version: 9, windows: [] }, version: 4 } } }));
  await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" });
  assert.deepEqual(hcState(home).docs[""]["herdr-app"], { value: { version: 9, windows: [] }, version: 4 });
  assert.equal(agentOf(home).labels["herdr.tab"], shellOf(home).labels["herdr.tab"]);
  assert.match(readFileSync(join(home, ".local/state/coordinator/errors.log"), "utf8"), /layout/);
});

test("closing a slot ends its agent and its shell", async (t) => {
  const home = await started(t);
  both(home);
  assert.equal(JSON.parse(hubRun(home, "slot", "close", SLOT)).ended, 2);
  assert.deepEqual(fakeTerminals(home), []);
  assert.equal(stateOf(home).slots?.[SLOT], undefined);
});
