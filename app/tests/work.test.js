// The hub's machine work for slots, as the mod asks for it: each action goes from the mod through the hub's API to
// the hub, which does it on the slot's machine with real git in scratch homes and opens or closes the slot's space
// in the user's Herdr through herdr-core (a stand-in that keeps its terminals), by the labels the Herdr app places
// terminals by. The mod itself opens and closes nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fake, realExec } from "herdr";
import { scratch, makeRepo, makeHub, env, MOD, API, fakeHubApi, slotRecord, setHub, keepProfile, standIns, fakeTerminals, putTerminal, node } from "./helpers.js";

const slots = await import(join(MOD, "slots.js"));
const close = await import(join(MOD, "close.js"));

beforeEach(() => {
  Object.assign(fake, { exec: null, runs: [], notes: [], shared: {}, knownAgents: null, spaces: [], agents: [], bin: null });
});

const hubRun = (home, ...args) => execFileSync("node", [join(MOD, "hub-run.js"), ...args], { env: env(home), encoding: "utf8" });
const AGENT = 'sh -c PATH="$HOME/.local/share/coordinator/bin:$PATH"; exec coord agent "$@" sh';

// A hub on machine "m" (agents run there too), reached by the mod through its API, with the stand-in herdr-core
// and gh on its PATH, and repo demo on its list.
function workHub(t, { machines = ["m"] } = {}) {
  const home = scratch(t);
  fake.homes = { m: home };
  makeRepo(home, "demo");
  makeHub(home);
  setHub(home, { self: "m", machines });
  fakeHubApi(fake);
  fake.shared["coordinator.settings"] = { hubs: [{ machine: "m", development: "~/Development", online: true }], api: { m: API("m") } };
  fake.coordCurrent = ["m"];
  fake.appHome = join(MOD, "../..");
  fake.shared["coordinator.checks"] = Object.fromEntries(machines.map((m) => [m, { problems: [], at: 0 }]));
  fake.bin = standIns(home);
  t.after(() => (fake.bin = null));
  return home;
}

// What Herdr's tab would run, run where the hub started it: { code, args } of the Claude coord agent started.
async function runTab(home, term) {
  writeFileSync(join(home, ".test-bin/claude"), `#!/bin/sh\nprintf '%s\\n' "$*" > "${home}/claude.args"\n`);
  chmodSync(join(home, ".test-bin/claude"), 0o755);
  const code = await new Promise((resolve) => spawn(term.argv[0], term.argv.slice(1), { cwd: term.cwd, env: { ...env(home), PATH: `${join(home, ".local/share/coordinator/bin")}:${env(home).PATH}` }, stdio: "ignore" }).on("exit", resolve));
  return { code, args: readFileSync(join(home, "claude.args"), "utf8") };
}

test("starting an issue: the hub makes the slot's worktree, prepares it, and opens its space in Herdr by its labels; the mod opens nothing", async (t) => {
  const home = workHub(t);
  writeFileSync(join(home, "Development/repos/org/demo/.env.secrets"), "TOKEN=abc\n");
  keepProfile(home, "all", { on_for: ["*"], reminders: [{ every: 10, text: "Be succinct." }] });
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  const sent = [];
  fake.exec = async (cmd, args, opts) => (sent.push([cmd, ...(args ?? [])].join(" ")), realExec(cmd, args, opts));
  assert.equal(await slots.startIssue("m", "~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), "demo: started on m");
  fake.exec = null;
  const worktree = join(home, ".herdr/worktrees/demo/t1");
  assert.ok(existsSync(join(worktree, ".git")));
  const launchFile = join(home, ".local/state/coordinator/launch/demo/t1/launch.json");
  const launch = JSON.parse(readFileSync(launchFile, "utf8"));
  assert.equal(statSync(launchFile).mode & 0o777, 0o600);
  assert.deepEqual([launch.full, launch.secrets, launch.token.length], ["org/demo", "TOKEN=abc\n", 64], "the hub hands over what only it has");
  assert.ok(![...sent, readFileSync(join(home, "hc.log"), "utf8")].some((r) => r.includes(launch.token)), "the token is never on a command line");
  const [term] = fakeTerminals(home);
  assert.equal(term.cwd, worktree);
  assert.equal(term.argv.join(" "), AGENT);
  assert.match(term.labels["herdr.space"], /^sp[0-9a-f]{32}$/);
  assert.match(term.labels["herdr.tab"], /^tb[0-9a-f]{32}$/);
  assert.equal(term.labels["coord.slot"], "demo@t1");
  assert.deepEqual(fake.runs, [], "the mod opens no space");
  assert.deepEqual(slotRecord(home, "demo@t1").reminders, [{ every: 10, text: "Be succinct.", profiles: ["all"] }]);
  // Its agent gone but its space still open: started again, a tab in that same space, carrying its conversation on.
  assert.equal(await slots.startIssue("m", "~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), "demo: resumed");
  const again = fakeTerminals(home)[1];
  assert.equal(again.labels["herdr.space"], term.labels["herdr.space"]);
  assert.notEqual(again.labels["herdr.tab"], term.labels["herdr.tab"]);
  assert.equal(again.argv.at(-1), "--resume");
  // Its agent running: nothing more.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals[1].status = "working";
  writeFileSync(file, JSON.stringify(kept));
  assert.equal(await slots.startIssue("m", "~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), "demo: running");
  assert.equal(fakeTerminals(home).length, 2);
});

test("a start's first task goes before the messages kept for its slot, which are taken once its machine has them", (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t9", "Speed up", "--repos", "demo", "--body", "Make it fast.");
  const r = node(home, `const { runHere } = await import(mod + "/coord.js"); const taken = [];
    const out = await runHere(["issue", "start", "t9", "--on", "m", "--task"], { input: "Make it fast.", methods: { admit: () => ({ held: false }), peek: () => "Messages came for this slot while no agent was running here:\\n\\nAlso check the docs.", take: (p) => taken.push(p.slot) } });
    console.log(JSON.stringify({ code: out.code, err: out.stderr, taken }));`);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.taken, ["demo@t9"]);
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t9/launch.json"), "utf8"));
  assert.equal(launch.first, "Your first task, from the user:\n\nMake it fast.\n\nMessages came for this slot while no agent was running here:\n\nAlso check the docs.");
  assert.equal(launch.work, "Work on demo's part of the issue t9: Speed up.", "its issue named, the task (its description) given once");
});

test("an issue started on another machine: the hub clones its repo there, makes the worktree there from origin's default branch, and opens its space there", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  // Its checkout here has moved on locally; the slot's branch starts from origin's default branch all the same.
  const checkout = join(home, "Development/repos/org/demo");
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "local only"], { cwd: checkout, env: env(home) });
  const originMain = execFileSync("git", ["rev-parse", "origin/main"], { cwd: checkout, encoding: "utf8" }).trim();
  hubRun(home, "issue", "new", "t2", "Speed up", "--repos", "demo");
  assert.equal(await slots.startIssue("m", "~/Development", { slug: "t2", repos: ["demo"] }, { on: "mini" }), "demo: started on mini");
  const mini = join(home, "m/mini");
  const worktree = join(mini, ".herdr/worktrees/demo/t2");
  assert.ok(existsSync(join(mini, "Development/repos/org/demo/.git")), "cloned on mini");
  assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim(), originMain);
  assert.ok(existsSync(join(mini, ".local/state/coordinator/launch/demo/t2/launch.json")), "its launch file is on mini");
  const [term] = fakeTerminals(home);
  assert.equal(term.address, "mini/t1");
  assert.equal(term.cwd, worktree);
  assert.equal(slotRecord(home, "demo@t2").machine, "mini");
  assert.equal(JSON.parse(hubRun(home, "hub", "settings")).last_machine, "mini", "kept as the last pick");
});

test("an issue waiting on another, or held by the throttle, doesn't start; one with no repos is refused", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t3", "First", "--repos", "demo");
  hubRun(home, "issue", "new", "t4", "Second", "--repos", "demo");
  hubRun(home, "issue", "block", "t4", "t3");
  await assert.rejects(slots.startIssue("m", "~/Development", { slug: "t4", repos: ["demo"] }, { on: "m" }), /t4 waits on t3/);
  hubRun(home, "issue", "new", "t5", "None");
  await assert.rejects(slots.startIssue("m", "~/Development", { slug: "t5", repos: [] }, { on: "m" }), /Pick the repos/);
  await assert.rejects(slots.startIssue("m", "~/Development", { slug: "t3", repos: ["demo"] }, { on: "elsewhere" }), /elsewhere doesn't run agents/);
  // As the hub's server runs it, its throttle holding starts on m: held, nothing started.
  const held = node(home, `const { runHere } = await import(mod + "/coord.js"); const asked = [];
    const out = await runHere(["issue", "start", "t3", "--on", "m", "--json"], { methods: { admit: (s) => (asked.push(s), { held: true }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify({ code: out.code, out: out.stdout, err: out.stderr, asked }));`);
  assert.equal(held.code, 0, held.err);
  assert.match(JSON.parse(held.out).said, /^held: memory is short on m/);
  assert.deepEqual(held.asked, [{ slot: "t3", issue: "t3", repos: ["demo"], on: "m" }]);
  assert.ok(!existsSync(join(home, ".herdr/worktrees/demo/t3")));
  assert.deepEqual(fakeTerminals(home), []);
});

test("resuming a slot opens its agent in its space's new tab, in the slot's worktree, where its start runs", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t6", "Fix it", "--repos", "demo");
  await slots.startIssue("m", "~/Development", { slug: "t6", repos: ["demo"] }, { on: "m" });
  // Its agent ended; a shell the user opened in its space, in the worktree, stays.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  const space = kept.terminals[0].labels["herdr.space"];
  kept.terminals = [];
  writeFileSync(file, JSON.stringify(kept));
  putTerminal(home, { address: "t10", cwd: join(home, ".herdr/worktrees/demo/t6"), argv: ["zsh"], labels: { "herdr.space": space, "herdr.tab": "tby" } });
  await slots.resume({ id: `m/${space}`, machine: "m" }, { repo: "demo", track: "t6" }, "m");
  const term = fakeTerminals(home).at(-1);
  assert.equal(term.labels["herdr.space"], space);
  assert.equal(term.cwd, join(home, ".herdr/worktrees/demo/t6"));
  assert.equal(term.argv.at(-1), "--resume");
  const tab = await runTab(home, term);
  assert.equal(tab.code, 0, "coord agent started there");
  assert.match(tab.args, /^--continue .*--mcp-config /);
});

test("Take it on: the hub carries a hand-started Claude's session on as the slot's agent in a new tab of its space, and ends the old terminal", async (t) => {
  const home = workHub(t);
  hubRun(home, "repos", "add", "org/demo");
  const worktree = join(home, ".herdr/worktrees/demo/t5");
  execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "worktree", "add", "-q", "-b", "t5", worktree], { env: env(home) });
  // The hand-started Claude: a process under terminal t7's, with Claude's own record of its session.
  const old = spawn("sleep", ["30"]);
  t.after(() => old.kill());
  execFileSync("mkdir", ["-p", join(home, ".claude/sessions")]);
  writeFileSync(join(home, ".claude/sessions", `${old.pid}.json`), JSON.stringify({ pid: old.pid, sessionId: "abc-123" }));
  putTerminal(home, { address: "t7", pid: process.pid, cwd: home, argv: ["claude"], status: "idle", labels: { "herdr.space": "sp1", "herdr.tab": "tb1" } });
  await slots.adopt({ id: "m/sp1", machine: "m" }, { repo: "demo", track: "t5" }, { address: "m/t7", tab: "m/tb1" }, "m");
  const terms = fakeTerminals(home);
  assert.deepEqual(terms.map((x) => x.address), ["t1"], "the old terminal ended");
  assert.equal(terms[0].labels["herdr.space"], "sp1", "a tab of the same space");
  assert.equal(terms[0].cwd, worktree, "in the slot's worktree, not the space's folder");
  assert.equal(JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t5/launch.json"), "utf8")).token.length, 64, "prepared as any start");
  assert.deepEqual(fake.runs, [], "the mod opens and closes nothing");
  // The tab's own command: Claude carries the session on, with the bus, only once the old one has ended.
  setTimeout(() => old.kill(), 600);
  const began = Date.now();
  const tab = await runTab(home, terms[0]);
  assert.equal(tab.code, 0);
  assert.ok(Date.now() - began >= 500, "waited for the old Claude to end");
  assert.match(tab.args, /^--resume abc-123 .*--mcp-config /);
});

test("closing a slot: the hub says what would be lost, ends its space's terminals, and deletes its worktree, keeping the branch; more than was shown is refused", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t8", "Fix it", "--repos", "demo");
  await slots.startIssue("m", "~/Development", { slug: "t8", repos: ["demo"] }, { on: "m" });
  const path = join(home, ".herdr/worktrees/demo/t8");
  const space = fakeTerminals(home)[0].labels["herdr.space"];
  // A shell the user opened in its space, at home, ends with it; another space's terminal doesn't.
  putTerminal(home, { address: "t20", cwd: home, argv: ["zsh"], labels: { "herdr.space": space, "herdr.tab": "tbz" } });
  putTerminal(home, { address: "t21", cwd: home, argv: ["zsh"], labels: { "herdr.space": "spother", "herdr.tab": "tbo" } });
  execFileSync("sh", ["-c", "git commit -q --allow-empty -m local && echo x > new.txt"], { cwd: path, env: env(home) });
  const state = await slots.slotState("demo@t8", "m", "m");
  assert.deepEqual([state.dirty, state.unpushed, state.unlanded], [1, 1, 1]);
  assert.equal(state.main, realpathSync(join(home, "Development/repos/org/demo")));
  // Its agent running: refused.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals[0].status = "working";
  writeFileSync(file, JSON.stringify(kept));
  await assert.rejects(slots.removeSlot("demo@t8", "m", state, "m"), /agent is running/);
  kept.terminals[0].status = null;
  writeFileSync(file, JSON.stringify(kept));
  // A file more than the user was shown: refused, nothing removed.
  writeFileSync(join(path, "more.txt"), "y");
  await assert.rejects(slots.removeSlot("demo@t8", "m", state, "m"), /changed since you looked/);
  assert.ok(existsSync(path));
  // As the Close Prompt closes it, with what it showed.
  const shown = await slots.slotState("demo@t8", "m", "m");
  const closed = await close.closeTicked("m", { slots: [{ name: "demo@t8", machine: "m" }], issue: null }, new Set(["demo@t8"]), { "demo@t8": shown });
  assert.deepEqual(closed, ["demo@t8"]);
  assert.deepEqual(fakeTerminals(home).map((x) => x.address), ["t21"], "its space's terminals ended, no other");
  assert.ok(!existsSync(path));
  assert.match(execFileSync("git", ["-C", shown.main, "branch", "--list", "t8"], { encoding: "utf8" }), /t8/);
  assert.deepEqual(await slots.slotState("demo@t8", "m", "m"), { machine: "m", gone: true });
  assert.deepEqual(fake.runs, []);
});
