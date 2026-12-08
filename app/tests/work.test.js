// The hub's machine work for slots, as the mod asks for it: each action goes from the mod through the hub's API to
// the hub, which does it on the slot's machine with real git in scratch homes and opens or closes the slot's space
// in the user's Herdr through herdr-core (a stand-in that keeps its terminals), by the labels the Herdr app places
// terminals by. The mod itself opens and closes nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { fake, realExec } from "herdr";
import { scratch, makeRepo, makeHub, env, MOD, appMods, API, fakeHubApi, slotRecord, setHub, keepProfile, standIns, fakeTerminals, putTerminal, putMachine, node, loseProgram, placeOn } from "./helpers.js";

const slots = await import(join(MOD, "slots.js"));
const close = await import(join(MOD, "feature-close.js"));

beforeEach(() => {
  Object.assign(fake, { exec: null, runs: [], notes: [], shared: {}, knownAgents: null, spaces: [], agents: [], bin: null });
});

const hubRun = (home, ...args) => execFileSync("node", [join(MOD, "hub/hub-run.js"), ...args], { cwd: home, env: env(home), encoding: "utf8" });
const AGENT = (await import(join(MOD, "shared", "shared.js"))).agentArgv().join(" ");
const { SHIM } = await import(join(MOD, "shared/shared.js"));

// A hub on machine "m" (agents run there too), reached by the mod through its API, with the stand-in herdr-core
// and gh on its PATH, and repo demo on its list.
function workHub(t, { machines = ["m"] } = {}) {
  // Its real path, as git reports it (the system's temp folder is behind a link on macOS).
  const home = realpathSync(scratch(t));
  fake.homes = { m: home };
  makeRepo(home, "demo");
  makeHub(home);
  setHub(home, { self: "m", machines });
  fakeHubApi(fake);
  fake.shared["coordinator.settings"] = { seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } };
  fake.coordCurrent = ["m"];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.shared["coordinator.checks"] = Object.fromEntries(machines.map((m) => [m, { problems: [], at: 0 }]));
  fake.bin = standIns(home);
  for (const m of machines.filter((m) => m !== "m")) putMachine(home, m);
  // The user's login shell there: one that runs a command as it is, with the tests' PATH.
  const shell = process.env.COORD_SHELL;
  process.env.COORD_SHELL = join(home, ".test-bin/plain-shell");
  t.after(() => {
    fake.bin = null;
    if (shell === undefined) delete process.env.COORD_SHELL;
    else process.env.COORD_SHELL = shell;
  });
  return home;
}

// What Herdr's tab would run, run where the hub started it: { code, args } of the Claude coord agent started.
async function runTab(t, home, term) {
  writeFileSync(join(home, ".test-bin/claude"), `#!/bin/sh\nprintf '%s\\n' "$*" > "${home}/claude.args"\n`);
  chmodSync(join(home, ".test-bin/claude"), 0o755);
  const bin = join(home, ".local/share/coordinator/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "coord"), `#!/bin/sh\nexec node "${join(MOD, "worker/coord.js")}" "$@"\n`);
  chmodSync(join(bin, "coord"), 0o755);
  const p = spawn(term.argv[0], term.argv.slice(1), { cwd: term.cwd, env: env(home), stdio: "ignore" });
  t.after(() => p.kill("SIGKILL"));
  const code = await new Promise((resolve) => p.on("exit", resolve));
  return { code, args: readFileSync(join(home, "claude.args"), "utf8") };
}

// What herdr-core does with an agent's tab: runs it as it really runs, with a PATH of herdr-core's own that has no
// claude on it, the user's login shell giving `login` (folders); then keeps what it saw: a status once Claude ran
// there, else the terminal finished with its exit code and what it printed.
async function herdrRuns(t, home, term, login) {
  const nodeBin = join(home, ".node-bin");
  if (!existsSync(nodeBin)) {
    mkdirSync(nodeBin);
    symlinkSync(process.execPath, join(nodeBin, "node"));
  }
  // coord installed there as on any machine: its bin/coord running this checkout's code.
  const coordHome = join(home, ".local/share/coordinator");
  if (!existsSync(join(coordHome, "bin/coord"))) {
    mkdirSync(join(coordHome, "bin"), { recursive: true });
    writeFileSync(join(coordHome, "bin/coord"), SHIM);
    chmodSync(join(coordHome, "bin/coord"), 0o755);
    symlinkSync(MOD, join(coordHome, "current"));
  }
  const loginShell = join(home, ".test-bin/login-shell");
  writeFileSync(loginShell, `#!/bin/sh\nPATH="${[...login, nodeBin, "/usr/bin", "/bin"].join(":")}"; export PATH\nshift\nexec /bin/sh -c "$1"\n`);
  chmodSync(loginShell, 0o755);
  let out = "";
  const code = await new Promise((resolve) => {
    const p = spawn(term.argv[0], term.argv.slice(1), { cwd: term.cwd, env: { HOME: home, PATH: `${nodeBin}:/usr/bin:/bin`, SHELL: loginShell, HC_TERMINAL_ID: term.address } });
    t.after(() => p.kill("SIGKILL"));
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("exit", resolve);
  });
  const ran = existsSync(join(home, "claude.args"));
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  const terminal = kept.terminals.find((x) => x.address === term.address);
  Object.assign(terminal, ran ? { status: "working" } : { state: "finished", exit_code: code, screen: out });
  writeFileSync(file, JSON.stringify(kept));
  return { code, out, args: ran ? readFileSync(join(home, "claude.args"), "utf8") : null };
}

// A message to a slot with no agent woken as the server's process wakes it (slot wake, --from the sender), while
// herdr-core runs its tab: { wake, tab, calls } with the hub's server methods it called.
async function wakeWhileHerdrRuns(t, home, login) {
  const script = `const mod = ${JSON.stringify(MOD)}; const { runHere } = await import(mod + "/worker/coord.js"); const calls = [];
    const log = (k) => (p) => (calls.push([k, p]), k === "peek" ? "Messages came for this slot while no agent was running here:\\n\\nFrom web@t1: Please look at the login page." : k === "admit" ? { held: false } : {});
    const out = await runHere(["slot", "wake", "demo@t1", "--from", "web@t1"], { methods: { peek: log("peek"), take: log("take"), admit: log("admit"), send: log("send") } });
    console.log(JSON.stringify({ ...out, calls }));`;
  const proc = spawn("node", ["--input-type=module", "-e", script], { env: { ...env(home), COORD_START_WAIT_MS: "30000" } });
  t.after(() => proc.kill("SIGKILL"));
  let stdout = "";
  proc.stdout.on("data", (d) => (stdout += d));
  const exited = new Promise((resolve) => proc.on("exit", resolve));
  let term = null;
  for (let i = 0; i < 200 && !term; i++) {
    await new Promise((res) => setTimeout(res, 100));
    term = fakeTerminals(home).find((x) => x.labels["coord.slot"] === "demo@t1") ?? null;
  }
  assert.ok(term, "the hub opened the slot's terminal");
  const tab = await herdrRuns(t, home, term, login);
  await exited;
  return { ...JSON.parse(stdout.trim().split("\n").pop()), tab };
}

test("a message to a stopped slot brings its agent up in herdr-core's terminal, claude found on the login shell's PATH, the message its first task", async (t) => {
  const home = workHub(t);
  makeRepo(home, "web");
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo,web");
  // Each repo's slot in t1 working on its repo's t1, as a start leaves them.
  for (const r of ["demo", "web"]) placeOn(home, r, "t1");
  node(home, `const issues = await import(mod + "/worker/issues.js"); issues.workOn("demo@t1", "demo#t1"); issues.workOn("web@t1", "web#t1"); console.log("{}");`);
  // Claude only where the user's login shell puts it, as on a Mac where it's in ~/.local/bin.
  const claudeBin = join(home, ".login-bin");
  mkdirSync(claudeBin);
  writeFileSync(join(claudeBin, "claude"), `#!/bin/sh\nprintf '%s\\n' "$*" > "${home}/claude.args"\n`);
  chmodSync(join(claudeBin, "claude"), 0o755);
  const r = await wakeWhileHerdrRuns(t, home, [claudeBin]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /started on m/);
  assert.equal(r.tab.code, 0, r.tab.out);
  assert.match(r.tab.args, /Please look at the login page/, "the message is its first task");
  assert.deepEqual(r.calls.map(([k]) => k), ["admit", "peek", "take"], "the message taken only once its agent is up");
  assert.equal(slotRecord(home, "demo@t1").failed ?? null, null);
});

test("a start that fails is reported: kept on the slot's record and shown as failed, the user and the sender told, the message kept for its next start", async (t) => {
  const home = workHub(t);
  makeRepo(home, "web");
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo,web");
  // Each repo's slot in t1 working on its repo's t1, as a start leaves them.
  for (const r of ["demo", "web"]) placeOn(home, r, "t1");
  node(home, `const issues = await import(mod + "/worker/issues.js"); issues.workOn("demo@t1", "demo#t1"); issues.workOn("web@t1", "web#t1"); console.log("{}");`);
  // Claude nowhere the login shell looks.
  const r = await wakeWhileHerdrRuns(t, home, []);
  assert.equal(r.tab.code, 127);
  assert.match(r.tab.out, /Couldn't run claude: it isn't on PATH here\./, "said on the terminal's screen");
  assert.notEqual(r.code, 0, "the wake fails");
  const failed = slotRecord(home, "demo@t1").failed;
  assert.equal(failed.machine, "m");
  assert.match(failed.why, /Couldn't run claude: it isn't on PATH here\./);
  const issue = JSON.parse(hubRun(home, "issue", "demo#t1", "--json"));
  const slot = issue.slots.find((x) => x.repo === "demo");
  assert.equal(slot.status, "failed", "not shown as stopped");
  assert.match(slot.failed.why, /isn't on PATH/);
  assert.ok(!r.calls.some(([k]) => k === "take"), "the message stays kept");
  const told = r.calls.filter(([k]) => k === "send").map(([, p]) => [p.to, p.message]);
  assert.deepEqual(told.map(([to]) => to), ["user", "web@t1"], "the user and the sender, each once");
  assert.match(told[0][1], /^Couldn't start demo@t1 for the message kept for it: demo@t1 didn't start on m: Couldn't run claude/);
  assert.match(told[1][1], /Your message stays kept for its next start\.$/);
  // The next start clears it.
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); const { prepare } = await import(mod + "/worker/start.js");
    prepare({ slot: "demo@t1", full: "org/demo", on: "m" }); console.log(JSON.stringify(hubLog().state().slots["demo@t1"].failed));`);
  assert.equal(slotRecord(home, "demo@t1").failed, null);
  assert.equal(JSON.parse(hubRun(home, "issue", "demo#t1", "--json")).slots.find((x) => x.repo === "demo").status, "stopped");
});

test("starting an issue: the hub makes the slot's worktree, prepares it, and opens its space in Herdr by its labels; the mod opens nothing", async (t) => {
  const home = workHub(t);
  writeFileSync(join(home, "Development/repos/org/demo/.env.secrets"), "TOKEN=abc\n");
  keepProfile(home, "all", { on_for: ["*"], reminders: [{ every: 10, text: "Be succinct." }] });
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  const sent = [];
  fake.exec = async (cmd, args, opts) => (sent.push([cmd, ...(args ?? [])].join(" ")), realExec(cmd, args, opts));
  assert.equal(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), "demo@t1: started on m, a new slot in the group Default");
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
  assert.equal(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), "demo@t1: resumed");
  const again = fakeTerminals(home)[1];
  assert.equal(again.labels["herdr.space"], term.labels["herdr.space"]);
  assert.notEqual(again.labels["herdr.tab"], term.labels["herdr.tab"]);
  assert.equal(again.argv.at(-1), "--resume");
  // Its agent running: nothing more.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals[1].status = "working";
  writeFileSync(file, JSON.stringify(kept));
  assert.equal(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), "demo@t1: running");
  assert.equal(fakeTerminals(home).length, 2);
});

test("localhost alone: the hub's own computer the only machine agents run on (as when localhost is the hub) starts a slot reached directly, lands it, and keeps it through a new name for that computer", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  assert.equal(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), "demo@t1: started on m, a new slot in the group Default");
  const calls = readFileSync(join(home, "hc.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(calls.some((a) => a[0] === "run") && !calls.some((a) => a.includes("--on")), "its terminal started on the hub's own herdr-core, no other machine asked");
  const worktree = join(home, ".herdr/worktrees/demo/t1");
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "Fix it"], { cwd: worktree, env: env(home) });
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "land", "--summary", "Fixes it"], { cwd: home, env: { ...env(home), COORD_AS_SLOT: "demo@t1" }, encoding: "utf8" });
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: worktree, encoding: "utf8" }).trim();
  assert.equal(execFileSync("git", ["rev-parse", "origin/main"], { cwd: worktree, env: env(home), encoding: "utf8" }).trim(), head, "landed by push");
  assert.equal(slotRecord(home, "demo@t1").landing.state, "landed");
  // The mod names the hub's own computer anew (as "this computer" became its Tailscale name): renamed, not lost.
  const after = setHub(home, { self: "local" });
  assert.deepEqual([after.self, after.machines], ["local", ["local"]]);
  assert.equal(slotRecord(home, "demo@t1").machine, "local", "its slot is still on it");
});

test("a start's first task goes before the messages kept for its slot, which are taken once its machine has them", (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t9", "Speed up", "--repos", "demo", "--body", "Make it fast.");
  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const taken = [];
    const out = await runHere(["issue", "start", "t9", "--on", "m", "--task"], { input: "Make it fast.", methods: { admit: () => ({ held: false }), peek: () => "Messages came for this slot while no agent was running here:\\n\\nAlso check the docs.", take: (p) => taken.push(p.slot) } });
    console.log(JSON.stringify({ code: out.code, err: out.stderr, taken }));`);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.taken, ["demo@t9"]);
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t9/launch.json"), "utf8"));
  assert.equal(launch.first, "Your first task, from the user:\n\nMake it fast.\n\nMessages came for this slot while no agent was running here:\n\nAlso check the docs.");
  assert.equal(launch.work, "Work on the issue t9 (demo#t9): Speed up.", "its issue named, the task (its description) given once");
});

test("an issue started on another machine: the hub clones its repo there, makes the worktree there from origin's default branch, and opens its space there", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  // Its checkout here has moved on locally; the slot's branch starts from origin's default branch all the same.
  const checkout = join(home, "Development/repos/org/demo");
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "local only"], { cwd: checkout, env: env(home) });
  const originMain = execFileSync("git", ["rev-parse", "origin/main"], { cwd: checkout, encoding: "utf8" }).trim();
  hubRun(home, "issue", "new", "t2", "Speed up", "--repos", "demo");
  assert.equal(await slots.startIssue("~/Development", { slug: "t2", repos: ["demo"] }, { on: "mini" }), "demo@t2: started on mini, a new slot in the group Default");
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

test("the default group: an issue started with no group named goes into it on a branch of its own; a group's + makes a slot of a repo on the branch named, in the default group as many as asked, started", (t) => {
  const home = workHub(t);
  makeRepo(home, "web");
  hubRun(home, "issue", "new", "t2", "Speed up", "--repos", "demo");
  const run = (args) => node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const out = await runHere(${JSON.stringify(args)}, { methods: { admit: () => ({ held: false }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify(out));`);
  const group = (id) => JSON.parse(hubRun(home, "group", id, "--json"));
  // No group named: a loose group of its own, its slot in the default group.
  let r = run(["issue", "start", "t2", "--on", "m"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(slotRecord(home, "demo@t2").machine, "m");
  assert.deepEqual(group("default").slots.map((x) => [x.slot, x.branch, x.status]), [["demo@t2", "t2", "stopped"]]);
  // Two more slots of demo in the default group, each on the branch named, each started.
  for (const branch of ["fix/login", "spike"]) {
    r = run(["slot", "new", "demo", "--group", "Default", "--branch", branch, "--on", "m"]);
    assert.equal(r.code, 0, r.stderr);
  }
  assert.deepEqual(group("default").slots.map((x) => [x.slot, x.branch]), [["demo@t2", "t2"], ["demo@fix-login", "fix/login"], ["demo@spike", "spike"]]);
  assert.equal(execFileSync("git", ["branch", "--show-current"], { cwd: join(home, ".herdr/worktrees/demo/fix-login"), encoding: "utf8" }).trim(), "fix/login", "its worktree on the branch named");
  assert.ok(fakeTerminals(home).some((x) => x.cwd === join(home, ".herdr/worktrees/demo/spike")), "its agent started in it");
  // A group the user made: a slot of web placed as every slot is, its address and worktree named for its branch,
  // never for the group; a second of web there likewise, both in Web team.
  hubRun(home, "group", "new", "Web team");
  r = run(["slot", "new", "web", "--group", "Web team", "--branch", "web-work", "--on", "m"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).said, /^web@web-work: started on m/);
  assert.equal(execFileSync("git", ["branch", "--show-current"], { cwd: join(home, ".herdr/worktrees/web/web-work"), encoding: "utf8" }).trim(), "web-work", "its worktree named for its branch");
  assert.ok(!existsSync(join(home, ".herdr/worktrees/web/web-team")), "never for its group");
  assert.deepEqual(group("web-team").slots.map((x) => [x.slot, x.branch, x.status]), [["web@web-work", "web-work", "stopped"]]);
  assert.deepEqual(group("web-team").repos, [], "a group holds slots, never repos");
  r = run(["slot", "new", "web", "--group", "web-team", "--branch", "again", "--on", "m"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).said, /^web@again: started on m/);
  assert.deepEqual(group("web-team").slots.map((x) => [x.slot, x.branch, x.status]), [["web@web-work", "web-work", "stopped"], ["web@again", "again", "stopped"]], "both of web in Web team");
  assert.ok(!group("default").slots.some((x) => x.slot === "web@again"), "not in the default group");
  assert.equal(execFileSync("git", ["branch", "--show-current"], { cwd: join(home, ".herdr/worktrees/web/again"), encoding: "utf8" }).trim(), "again", "on a worktree of its own");
  // As a slot: refused, the user's alone.
  const as = spawnSync("node", [join(MOD, "hub/hub-run.js"), "slot", "new", "demo", "--group", "default", "--branch", "x"], { cwd: home, env: { ...env(home), COORD_AS_SLOT: "demo@t2" }, encoding: "utf8" });
  assert.notEqual(as.status, 0);
  assert.match(as.stderr, /Only the user makes a slot/);
});

test("an issue started with no machine named: refused naming the machines when several run agents, whatever the last pick; with one, it starts there", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  hubRun(home, "issue", "new", "t2", "Speed up", "--repos", "demo");
  setHub(home, { last_machine: "mini" });
  const start = () => node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const out = await runHere(["issue", "start", "t2"], { methods: { admit: () => ({ held: false }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify(out));`);
  const refused = start();
  assert.notEqual(refused.code, 0);
  assert.match(refused.stderr, /Say which machine to start it on: m or mini\./);
  assert.equal(fakeTerminals(home).length, 0, "nothing started");
  setHub(home, { machines: ["mini"] });
  const r = start();
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /demo@t2: started on mini/);
});

test("the repo Mod sync syncs from starts on Mod sync's machine when none is named; named elsewhere, it starts there with a warning, said and kept on the slot", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  makeRepo(home, "web");
  hubRun(home, "issue", "new", "t2", "Speed up", "--repos", "demo");
  hubRun(home, "issue", "new", "t3", "Slow down", "--repos", "demo,web");
  // Each repo's slot in a group working on its issue, not started yet, as a lead's start leaves them.
  placeOn(home, "demo", "t2");
  for (const r of ["demo", "web"]) placeOn(home, r, "t3");
  node(home, `const issues = await import(mod + "/worker/issues.js"); issues.workOn("demo@t2", "demo#t2"); issues.workOn("demo@t3", "demo#t3"); issues.workOn("web@t3", "web#t3"); console.log("{}");`);
  setHub(home, { last_machine: "m", mod_sync: { machine: "mini", folder: "~/Development/repos/org/demo/app/mods" } });
  // Told the same again: nothing written.
  const seq = () => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(hubLog().state().seq);`);
  const before = seq();
  setHub(home, { mod_sync: { machine: "mini", folder: "~/Development/repos/org/demo/app/mods" } });
  assert.equal(seq(), before, "unchanged settings append no Event");
  const start = (...more) => node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const out = await runHere(${JSON.stringify(["issue", "start", ...more])}, { methods: { admit: () => ({ held: false }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify(out));`);
  const wakeFor = (slot) => node(home, `const { wakeFor } = await import(mod + "/hub/work.js"); console.log(JSON.stringify(wakeFor(${JSON.stringify(slot)})));`);
  // A message to its slot that hasn't started: on Mod sync's machine, though two machines run agents and none was asked.
  assert.deepEqual(wakeFor("demo@t2"), { how: "start", on: "mini", issue: "demo#t2" });
  assert.deepEqual(wakeFor("web@t3"), { why: "it hasn't started and more than one machine runs agents (m or mini): start it with start, naming one, or from Issues" }, "another repo still waits to be asked");
  // No machine named: Mod sync's, not the last pick, and no warning.
  const r = start("demo#t2");
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), "demo@t2: started on mini");
  assert.equal(slotRecord(home, "demo@t2").machine, "mini");
  assert.deepEqual(slotRecord(home, "demo@t2").badges ?? [], []);
  // Named elsewhere: started there, warned, and the warning kept on the slot.
  const elsewhere = start("demo#t3", "--on", "m");
  assert.equal(elsewhere.code, 0, elsewhere.stderr);
  assert.equal(elsewhere.stdout.trim(), "demo@t3: started on m. Warning: Mod sync syncs demo from mini, so its slots belong there; on m, its work won't reach the user's Herdr.");
  assert.equal(slotRecord(home, "demo@t3").machine, "m");
  assert.deepEqual(slotRecord(home, "demo@t3").badges.map((b) => [b.name, b.label, b.tone]), [["mod-sync", "belongs on mini", "warning"]]);
});

test("an issue's slot on a machine starts there again, whatever machine a start names; a new one starts on the machine named", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  makeRepo(home, "web");
  hubRun(home, "issue", "new", "t2", "Speed up", "--repos", "demo,web");
  assert.equal(await slots.startIssue("~/Development", { id: "demo#t2" }, { on: "mini" }), "demo@t2: started on mini, a new slot in the group Default");
  // Its agent ended; the slot stays on mini.
  const file = join(home, ".fake-hc.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), terminals: [] }));
  const start = (id) => node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const asked = [];
    const out = await runHere(["issue", "start", ${JSON.stringify(id)}, "--on", "m", "--json"], { methods: { admit: (s) => (asked.push(s), { held: false }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify({ code: out.code, out: out.stdout, err: out.stderr, asked }));`);
  let r = start("demo#t2");
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(r.out).said, "demo@t2: resumed on mini");
  r = start("web#t2");
  assert.equal(JSON.parse(r.out).said, "web@t2: started on m, a new slot in the group Default");
  assert.deepEqual(r.asked.map((s) => [s.slot, s.on]), [["web@t2", "m"]], "its machine's throttle asked");
  assert.ok(!existsSync(join(home, ".herdr/worktrees/demo/t2")), "no second worktree of demo on m");
  assert.deepEqual([slotRecord(home, "demo@t2").machine, slotRecord(home, "web@t2").machine], ["mini", "m"]);
});

test("an issue waiting on another, or held by the throttle, doesn't start; one with no repos is refused", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t3", "First", "--repos", "demo");
  hubRun(home, "issue", "new", "t4", "Second", "--repos", "demo");
  hubRun(home, "issue", "block", "t4", "t3");
  await assert.rejects(slots.startIssue("~/Development", { slug: "t4", repos: ["demo"] }, { on: "m" }), /demo#t4 waits on demo#t3/);
  await assert.rejects(slots.startIssue("~/Development", { slug: "t3", repos: ["demo"] }, { on: "elsewhere" }), /elsewhere doesn't run agents/);
  // As the hub's server runs it, its throttle holding starts on m: held, nothing started.
  const held = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const asked = [];
    const out = await runHere(["issue", "start", "t3", "--on", "m", "--json"], { methods: { admit: (s) => (asked.push(s), { held: true }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify({ code: out.code, out: out.stdout, err: out.stderr, asked }));`);
  assert.equal(held.code, 0, held.err);
  assert.match(JSON.parse(held.out).said, /^demo@t3: held: memory is short on m/);
  assert.deepEqual(held.asked, [{ slot: "demo@t3", issue: "demo#t3", on: "m" }]);
  assert.ok(!existsSync(join(home, ".herdr/worktrees/demo/t3")));
  assert.deepEqual(fakeTerminals(home), []);
});

test("resuming a slot opens its agent in its space's new tab, in the slot's worktree, where its start runs", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t6", "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t6", repos: ["demo"] }, { on: "m" });
  // Its agent ended; a shell the user opened in its space, in the worktree, stays.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  const space = kept.terminals[0].labels["herdr.space"];
  kept.terminals = [];
  writeFileSync(file, JSON.stringify(kept));
  putTerminal(home, { address: "t10", cwd: join(home, ".herdr/worktrees/demo/t6"), argv: ["zsh"], labels: { "herdr.space": space, "herdr.tab": "tby" } });
  await slots.resume({ id: `m/${space}`, machine: "m" }, { repo: "demo", group: "t6" });
  const term = fakeTerminals(home).at(-1);
  assert.equal(term.labels["herdr.space"], space);
  assert.equal(term.cwd, join(home, ".herdr/worktrees/demo/t6"));
  assert.equal(term.argv.at(-1), "--resume");
  const tab = await runTab(t, home, term);
  assert.equal(tab.code, 0, "coord agent started there");
  assert.match(tab.args, /^--continue .*--mcp-config /);
});

test("resuming a slot whose worktree is gone makes it again on its branch and opens its agent there", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t7", "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t7", repos: ["demo"] }, { on: "m" });
  // Its agent, space and worktree closed, its branch kept.
  const worktree = join(home, ".herdr/worktrees/demo/t7");
  writeFileSync(join(home, ".fake-hc.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(home, ".fake-hc.json"), "utf8")), terminals: [] }));
  execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "worktree", "remove", "--force", worktree]);
  assert.ok(!existsSync(worktree));
  assert.deepEqual(await slots.resume(null, { repo: "demo", group: "t7" }), { said: "resumed on m" });
  assert.equal(execFileSync("git", ["-C", worktree, "branch", "--show-current"], { encoding: "utf8" }).trim(), "t7");
  const term = fakeTerminals(home).at(-1);
  assert.equal(term.cwd, worktree);
  assert.equal(term.argv.at(-1), "--resume");
  const tab = await runTab(t, home, term);
  assert.equal(tab.code, 0, "coord agent started there");
  assert.match(tab.args, /^--continue .*--mcp-config /);
});

test("a terminal herdr-core refuses to open is a failed start: Resume says herdr-core's reason, and the slot shows it failed", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t8", "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t8", repos: ["demo"] }, { on: "m" });
  writeFileSync(join(home, ".fake-hc.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(home, ".fake-hc.json"), "utf8")), terminals: [] }));
  process.env.HC_RUN_REFUSE = "cannot start \"coord\": Permission denied (os error 13)";
  t.after(() => delete process.env.HC_RUN_REFUSE);
  await assert.rejects(slots.resume(null, { repo: "demo", group: "t8" }), /^Error: demo@t8 didn't start on m: herdr-core couldn't start a terminal in .*demo\/t8: cannot start "coord": Permission denied \(os error 13\)$/);
  const slot = JSON.parse(hubRun(home, "issue", "t8", "--json")).slots.find((x) => x.repo === "demo");
  assert.equal(slot.status, "failed");
  assert.match(slot.failed.why, /Permission denied/);
});

// A slot's worktree with a Claude started in it by hand: a process under terminal t7's in space sp1, with Claude's
// own record of its session. The process, ended by the test.
function handStarted(t, home) {
  hubRun(home, "repos", "add", "org/demo");
  placeOn(home, "demo", "t5");
  const worktree = join(home, ".herdr/worktrees/demo/t5");
  execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "worktree", "add", "-q", "-b", "t5", worktree], { env: env(home) });
  const old = spawn("sleep", ["30"]);
  t.after(() => old.kill());
  execFileSync("mkdir", ["-p", join(home, ".claude/sessions")]);
  writeFileSync(join(home, ".claude/sessions", `${old.pid}.json`), JSON.stringify({ pid: old.pid, sessionId: "abc-123" }));
  putTerminal(home, { address: "t7", pid: process.pid, cwd: home, argv: ["claude"], status: "idle", labels: { "herdr.space": "sp1", "herdr.tab": "tb1" } });
  return { worktree, old };
}

test("Take it on: the hub carries a hand-started Claude's session on as the slot's agent in a new tab of its space, whose start ends the old terminal", async (t) => {
  const home = workHub(t);
  const { worktree, old } = handStarted(t, home);
  await slots.adopt({ id: "m/sp1", machine: "m" }, { repo: "demo", group: "t5" }, { address: "m/t7", tab: "m/tb1" });
  const terms = fakeTerminals(home);
  assert.deepEqual(terms.map((x) => x.address), ["t7", "t1"], "the old terminal runs until the new start can");
  const term = terms[1];
  assert.equal(term.labels["herdr.space"], "sp1", "a tab of the same space");
  assert.equal(term.cwd, worktree, "in the slot's worktree, not the space's folder");
  assert.deepEqual(term.argv.slice(-4), ["--session", "abc-123", "--replaces", "t7"]);
  assert.equal(JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t5/launch.json"), "utf8")).token.length, 64, "prepared as any start");
  assert.deepEqual(fake.runs, [], "the mod opens and closes nothing");
  // The tab's own command: it ends the old terminal, then Claude carries the session on, with the bus, only once
  // the old Claude has ended.
  setTimeout(() => old.kill(), 600);
  const began = Date.now();
  const tab = await runTab(t, home, term);
  assert.equal(tab.code, 0);
  assert.deepEqual(fakeTerminals(home).map((x) => x.address), ["t1"], "the old terminal ended");
  assert.ok(Date.now() - began >= 500, "waited for the old Claude to end");
  assert.match(tab.args, /^--resume abc-123 .*--mcp-config /);
});

test("Take it on: a new agent that can't start leaves the old one running", async (t) => {
  const home = workHub(t);
  handStarted(t, home);
  await slots.adopt({ id: "m/sp1", machine: "m" }, { repo: "demo", group: "t5" }, { address: "m/t7", tab: "m/tb1" });
  const term = fakeTerminals(home).find((x) => x.address === "t1");
  // Herdr runs the tab where claude isn't on the user's PATH; herdr-core's hc is where it is on a machine.
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  copyFileSync(join(home, ".test-bin/hc"), join(home, ".local/bin/hc"));
  const tab = await herdrRuns(t, home, term, []);
  assert.equal(tab.code, 127);
  assert.match(tab.out, /Couldn't run claude: it isn't on PATH here\./);
  assert.ok(fakeTerminals(home).some((x) => x.address === "t7" && x.state === "live"), "the old terminal still runs");
});

test("closing a slot: the hub says what would be lost, ends its space's terminals (its running agent's too), deletes its worktree, keeps a branch holding unlanded work, and takes the slot out of State; more than was shown is refused", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t8", "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t8", repos: ["demo"] }, { on: "m" });
  const path = join(home, ".herdr/worktrees/demo/t8");
  const space = fakeTerminals(home)[0].labels["herdr.space"];
  // A shell the user opened in its space, at home, ends with it; another space's terminal doesn't.
  putTerminal(home, { address: "t20", cwd: home, argv: ["zsh"], labels: { "herdr.space": space, "herdr.tab": "tbz" } });
  putTerminal(home, { address: "t21", cwd: home, argv: ["zsh"], labels: { "herdr.space": "spother", "herdr.tab": "tbo" } });
  execFileSync("sh", ["-c", "git commit -q --allow-empty -m local && echo x > new.txt"], { cwd: path, env: env(home) });
  const state = await slots.slotState("demo@t8", "m");
  assert.deepEqual([state.dirty, state.unpushed, state.unlanded], [1, 1, 1]);
  assert.equal(state.main, realpathSync(join(home, "Development/repos/org/demo")));
  // Its agent running, as it is while the user closes it.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals[0].status = "working";
  writeFileSync(file, JSON.stringify(kept));
  // A file more than the user was shown: refused, nothing removed.
  writeFileSync(join(path, "more.txt"), "y");
  await assert.rejects(slots.removeSlot("demo@t8", "m", state), /holds more than you were shown/);
  assert.ok(existsSync(path));
  // As the Close Prompt closes it, with what it showed.
  const shown = await slots.slotState("demo@t8", "m");
  const closed = await close.closeTicked({ slots: [{ name: "demo@t8", machine: "m" }], issue: null }, new Set(["demo@t8"]), { "demo@t8": shown });
  assert.deepEqual(closed, ["demo@t8"]);
  assert.deepEqual(fakeTerminals(home).map((x) => x.address), ["t21"], "its space's terminals ended, its running agent's too, no other");
  assert.ok(!existsSync(path));
  assert.match(execFileSync("git", ["-C", shown.main, "branch", "--list", "t8"], { encoding: "utf8" }), /t8/);
  assert.deepEqual(await slots.slotState("demo@t8", "m"), { machine: "m", gone: true });
  assert.deepEqual(fake.runs, []);
  assert.ok(!slotsOf(home).slots.includes("demo@t8"), "the slot out of State");
  assert.ok(!slotsOf(home).groups.includes("t8"), "and its address's loose group with it, so off the list");
  assert.deepEqual(JSON.parse(hubRun(home, "issue", "t8", "--json")).slots, []);
});

// The slots and groups the hub's State has now.
const slotsOf = (home) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); const s = hubLog().state(); console.log(JSON.stringify({ slots: Object.keys(s.slots ?? {}), groups: Object.keys(s.groups ?? {}) }));`);
const branches = (home, repo = "demo") => execFileSync("git", ["-C", join(home, "Development/repos/org", repo), "branch", "--format=%(refname:short)"], { encoding: "utf8" }).split("\n").filter(Boolean);

test("closing a slot on no machine (as an older Close left it, or never started) only takes it out of State", async (t) => {
  const home = workHub(t);
  assert.equal(placeOn(home, "demo", "fix", "Team"), "demo@fix");
  assert.ok(slotsOf(home).groups.includes("team"));
  const closed = JSON.parse(hubRun(home, "slot", "close", "demo@fix"));
  assert.deepEqual([closed.machine, closed.removed], [null, false]);
  const after = slotsOf(home);
  assert.ok(!after.slots.includes("demo@fix"));
  assert.ok(after.groups.includes("team") && !after.groups.includes("fix"), "a group the user made stays, the slot's address gone");
  assert.deepEqual(JSON.parse(hubRun(home, "group", "team", "--json")).slots, []);
});

// One of the console's bus types, as the hub's /mcp runs it: { code, stdout, stderr, seen } with the commands it ran.
const asConsole = (home, type, body) =>
  node(home, `const { handleUser } = await import(mod + "/hub/bus.js"); const { answer } = await import(mod + "/hub/api.js");
    const seen = [];
    const out = await handleUser(${JSON.stringify(type)}, ${JSON.stringify(body)}, (args, env, input) => (seen.push(args), answer(args, input, null, null)));
    console.log(JSON.stringify({ ...out, seen }));`);

test("the console closes a slot on the user's word: refused naming what its worktree holds, closed once sent with those counts, a clean one at once", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t8", "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t8", repos: ["demo"] }, { on: "m" });
  const path = join(home, ".herdr/worktrees/demo/t8");
  execFileSync("sh", ["-c", "git commit -q --allow-empty -m local && echo x > new.txt"], { cwd: path, env: env(home) });
  const refused = asConsole(home, "close_slot", { slot: "demo@t8" });
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /1 dirty, 1 unpushed, 1 unlanded/);
  assert.ok(existsSync(path), "nothing removed");
  assert.equal(fakeTerminals(home).length, 1, "nothing ended");
  const closed = asConsole(home, "close_slot", { slot: "demo@t8", dirty: 1, unpushed: 1, unlanded: 1 });
  assert.equal(closed.code, 0, closed.stderr);
  assert.deepEqual(fakeTerminals(home), [], "its agent and space ended");
  assert.ok(!existsSync(path), "its worktree removed");
  assert.match(execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "branch", "--list", "t8"], { encoding: "utf8" }), /t8/, "its branch kept: it holds a commit not landed");
  assert.ok(!slotsOf(home).slots.includes("demo@t8"));
  // A clean one closes at once, its branch with it.
  hubRun(home, "issue", "new", "t9", "Clean", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t9", repos: ["demo"] }, { on: "m" });
  const clean = asConsole(home, "close_slot", { slot: "demo@t9" });
  assert.equal(clean.code, 0, clean.stderr);
  assert.ok(!existsSync(join(home, ".herdr/worktrees/demo/t9")));
  assert.deepEqual(fakeTerminals(home), []);
  assert.ok(!branches(home).includes("t9"), "nothing on it unlanded, so its branch deleted");
});

test("the console moves a slot on the user's word: ended on its machine, its branch pushed, its worktree made on the other from it, a fresh agent there opening with the task", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  hubRun(home, "issue", "new", "t3", "Move it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t3", repos: ["demo"] }, { on: "m" });
  const path = join(home, ".herdr/worktrees/demo/t3");
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "made on m"], { cwd: path, env: env(home) });
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: path, encoding: "utf8" }).trim();
  // Its agent running, as it is while the user moves it.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals[0].status = "working";
  writeFileSync(file, JSON.stringify(kept));
  // An uncommitted file: refused before anything ends.
  writeFileSync(join(path, "scratch.txt"), "x");
  const refused = asConsole(home, "move_slot", { slot: "demo@t3", to: "mini" });
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /1 uncommitted files, and moving loses them/);
  assert.equal(fakeTerminals(home).length, 1, "its agent still runs");
  // To its own machine, or one that doesn't run agents: refused.
  assert.match(asConsole(home, "move_slot", { slot: "demo@t3", to: "m", dirty: 1 }).stderr, /is on m already/);
  assert.match(asConsole(home, "move_slot", { slot: "demo@t3", to: "elsewhere", dirty: 1 }).stderr, /elsewhere doesn't run agents/);
  const task = "Carry on: read the issue's comments.";
  const moved = asConsole(home, "move_slot", { slot: "demo@t3", to: "mini", task, dirty: 1 });
  assert.equal(moved.code, 0, moved.stderr);
  assert.match(moved.stdout, /moved from m to mini: demo@t3: started on mini/);
  assert.ok(!moved.seen.flat().some((a) => a.includes("Carry on")), "the task never on a command line");
  const mini = join(home, "m/mini");
  const there = join(mini, ".herdr/worktrees/demo/t3");
  const [term] = fakeTerminals(home);
  assert.equal(fakeTerminals(home).length, 1, "its agent on m ended");
  assert.match(term.address, /^mini\//);
  assert.equal(term.cwd, there);
  assert.ok(!existsSync(path), "its worktree on m removed");
  assert.match(execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "branch", "--list", "t3"], { encoding: "utf8" }), /t3/, "its branch kept on m");
  assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: there, encoding: "utf8" }).trim(), head, "its commit went with it");
  const launch = JSON.parse(readFileSync(join(mini, ".local/state/coordinator/launch/demo/t3/launch.json"), "utf8"));
  assert.equal(launch.first, `Your first task, from the user:\n\nMoved from m to mini.\n\n${task}`);
  assert.ok(!term.argv.includes("--resume"), "a fresh agent: its conversation stayed on m");
  assert.equal(slotRecord(home, "demo@t3").machine, "mini");
});

test("a move to a machine whose branch has diverged from origin's is refused there, and the slot stays on its machine with its worktree", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  hubRun(home, "issue", "new", "t4", "Move it", "--repos", "demo");
  // Its branch on mini has a commit of its own, from a stint there.
  await slots.startIssue("~/Development", { slug: "t4", repos: ["demo"] }, { on: "mini" });
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "made on mini"], { cwd: join(home, "m/mini/.herdr/worktrees/demo/t4"), env: env(home) });
  hubRun(home, "slot", "close", "demo@t4", "--shown", JSON.stringify({ dirty: 9, unpushed: 9, unlanded: 9 }));
  await slots.startIssue("~/Development", { slug: "t4", repos: ["demo"] }, { on: "m" });
  const path = join(home, ".herdr/worktrees/demo/t4");
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "made on m"], { cwd: path, env: env(home) });
  const r = asConsole(home, "move_slot", { slot: "demo@t4", to: "mini" });
  assert.equal(r.code, 3);
  assert.match(r.stderr, /t4 here has diverged from origin's t4/);
  assert.ok(existsSync(path), "its worktree stays on m");
  assert.equal(slotRecord(home, "demo@t4").machine, "m");
  assert.ok(!existsSync(join(home, "m/mini/.herdr/worktrees/demo/t4")));
});

test("closing and moving a slot are the user's alone: an agent's bus has neither, and the hub refuses either run as a slot", (t) => {
  const home = workHub(t);
  const r = node(home, `const { handle } = await import(mod + "/hub/bus.js"); const { runHere } = await import(mod + "/worker/coord.js");
    const ran = [];
    const bus = await Promise.all(["close_slot", "move_slot"].map((type) => handle("demo@t1", type, { slot: "demo@t2", to: "m" }, (args) => (ran.push(args), { code: 0 }))));
    const hub = await Promise.all([["slot", "close", "demo@t2"], ["slot", "move", "demo@t2", "--to", "m"]].map((args) => runHere(args, { as: "demo@t1", methods: {} })));
    console.log(JSON.stringify({ bus, hub, ran }));`);
  assert.deepEqual(r.ran, []);
  for (const b of r.bus) assert.match(b.stderr, /There's no type/);
  assert.deepEqual(r.hub.map((h) => [h.code, h.stderr.trim()]), [[2, "Only the user closes a slot."], [2, "Only the user moves a slot."]]);
});

// The hub's State, as the mod's copy would have it.
const stateOf = (home) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state()));`);

test("worktrees with no space: read by the hub into State, taken on as a slot (moved into place, its group made, its space opened), or deleted over what it would lose", async (t) => {
  const home = workHub(t);
  const checkout = join(home, "Development/repos/org/demo");
  const wt = await import(join(MOD, "worktrees.js"));
  const git = (args, cwd = checkout) => execFileSync("git", args, { cwd, env: env(home), encoding: "utf8" });
  git(["worktree", "add", "-q", "-b", "spike", join(home, "elsewhere/spike")]);
  git(["worktree", "add", "-q", "-b", "open-one", join(home, ".herdr/worktrees/demo/open-one")]);
  git(["worktree", "add", "-q", "-b", "Bad_Name", join(home, "elsewhere/bad")]);
  git(["worktree", "add", "-q", "--detach", join(home, "elsewhere/detached")]);
  fake.spaces = [{ id: "sp-open", machine: "m", folder: join(home, ".herdr/worktrees/demo/open-one") }];
  t.after(() => (fake.spaces = []));
  const hub = { machine: "m", machines: ["m"], development: "~/Development" };
  await wt.readWorktrees();
  const state = stateOf(home);
  assert.equal(state.worktrees.m.length, 4, "every linked worktree of the hub's repos, in State");
  const loose = wt.looseWorktrees(hub, ["org/demo"], state);
  assert.deepEqual(loose.map((w) => [w.repo, w.path.replace(home, "~"), w.branch]).sort(), [["org/demo", "~/elsewhere/bad", "Bad_Name"], ["org/demo", "~/elsewhere/detached", null], ["org/demo", "~/elsewhere/spike", "spike"]], "every worktree but the main checkout and one open as a space");
  assert.deepEqual(wt.looseWorktrees(hub, ["org/other"], state), [], "only the hub's repos");
  assert.deepEqual(wt.looseWorktrees({ ...hub, machines: [] }, ["org/demo"], { ...state, hub: { ...state.hub, machines: [] } }), [], "a machine switched off takes its worktrees with it");
  assert.match(wt.takeOnRefusal(loose.find((w) => !w.branch)), /no branch checked out/);
  assert.equal(wt.takeOnRefusal(loose.find((w) => w.branch === "Bad_Name")), null, "any branch names a group: only its id is made of lowercase letters, digits and dashes");
  assert.match(wt.takeOnRefusal(loose.find((w) => w.branch === "Bad_Name"), "x".repeat(61)), /at most 60 characters/);
  // Taken on: a program running in its space refuses it; a shell there ends with it.
  const spike = loose.find((w) => w.branch === "spike");
  putTerminal(home, { address: "t30", cwd: spike.path, argv: ["claude"], status: "idle", labels: { "herdr.space": "spx", "herdr.tab": "tbx" } });
  await assert.rejects(wt.takeOn(spike), /A program is running in it/);
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals[0].status = null;
  writeFileSync(file, JSON.stringify(kept));
  assert.equal(await wt.takeOn(spike), "demo@spike");
  const moved = join(home, ".herdr/worktrees/demo/spike");
  assert.ok(existsSync(join(moved, ".git")) && !existsSync(spike.path), "moved into the slot's place");
  const terms = fakeTerminals(home);
  assert.ok(!terms.some((x) => x.address === "t30"), "the shell in its old space ended");
  assert.deepEqual([terms.at(-1).cwd, terms.at(-1).argv, terms.at(-1).labels["coord.slot"]], [moved, [], "demo@spike"], "its space, a shell with no agent");
  const group = JSON.parse(hubRun(home, "group", "spike", "--json"));
  assert.deepEqual(group.repos, ["demo"], "its group, made for its branch");
  assert.deepEqual([group.slots[0].status, group.slots[0].machine, group.slots[0].branch], ["stopped", "m", "spike"], "a slot recorded on its machine, on its branch, stopped, never left not started");
  assert.ok(stateOf(home).worktrees.m.some((w) => w.path === moved), "State has where it is now");
  // Resume starts its agent in that space.
  const space = terms.at(-1).labels["herdr.space"];
  assert.deepEqual(await slots.resume(null, { repo: "demo", group: "spike" }), { said: "resumed on m" });
  const agent = fakeTerminals(home).at(-1);
  assert.deepEqual([agent.cwd, agent.labels["herdr.space"], agent.argv.join(" ")], [moved, space, `${AGENT} --resume`], "its agent, in the space take-on opened");
  // Deleted over what it would lose: more than shown is refused; then gone with its branch.
  const bad = loose.find((w) => w.branch === "Bad_Name");
  writeFileSync(join(bad.path, "notes.txt"), "unsaved");
  const shown = await wt.worktreeState(bad);
  assert.deepEqual([shown.dirty, shown.unpushed], [1, 0]);
  writeFileSync(join(bad.path, "more.txt"), "more");
  await assert.rejects(wt.deleteWorktree(bad, shown), /changed since you looked/);
  await wt.deleteWorktree(bad, await wt.worktreeState(bad));
  assert.ok(!existsSync(bad.path), "the worktree gone");
  assert.equal(git(["branch", "--list", "Bad_Name"]).trim(), "", "and its branch");
  assert.ok(!stateOf(home).worktrees.m.some((w) => w.path === bad.path), "and out of State");
  // Found by ~, as a slot's is, and deleted with its branch kept.
  git(["worktree", "add", "-q", "-b", "keep-me", join(home, ".herdr/worktrees/demo/keep-me")]);
  const keep = { machine: "m", path: "~/.herdr/worktrees/demo/keep-me" };
  const keepState = await wt.worktreeState(keep);
  assert.equal(keepState.path, join(home, ".herdr/worktrees/demo/keep-me"));
  await wt.deleteWorktree(keep, keepState, { branch: false });
  assert.ok(!existsSync(keepState.path) && git(["branch", "--list", "keep-me"]).trim(), "the worktree gone, its branch kept");
  assert.deepEqual(await wt.whatIs("m", checkout), { machine: "m", repo: "org/demo", path: checkout, branch: "main", main: true }, "a main checkout says so");
  assert.equal((await wt.whatIs("m", moved)).branch, "spike");
  assert.equal(await wt.whatIs("m", home), null, "not a git repo");
  assert.equal(await wt.whatIs("elsewhere", checkout), null, "a machine the hub doesn't reach");
  assert.deepEqual(fake.runs, [], "the mod opens and closes nothing");
});

test("a worktree taken on whose space herdr-core refuses says why, and its slot is a failed start, kept in its group", async (t) => {
  const home = workHub(t);
  const wt = await import(join(MOD, "worktrees.js"));
  execFileSync("git", ["worktree", "add", "-q", "-b", "spike", join(home, "elsewhere/spike")], { cwd: join(home, "Development/repos/org/demo"), env: env(home) });
  process.env.HC_RUN_REFUSE = "cannot start \"zsh\": Permission denied (os error 13)";
  t.after(() => delete process.env.HC_RUN_REFUSE);
  await assert.rejects(wt.takeOn({ machine: "m", path: join(home, "elsewhere/spike"), branch: "spike", repo: "org/demo" }), /demo@spike didn't start on m: herdr-core couldn't start a terminal in .*demo\/spike: cannot start "zsh": Permission denied/);
  assert.deepEqual(fakeTerminals(home), [], "nothing left open");
  const slot = JSON.parse(hubRun(home, "group", "spike", "--json")).slots.find((x) => x.repo === "demo");
  assert.deepEqual([slot.status, slot.machine], ["failed", "m"], "its group keeps the slot, shown as a failed start");
  assert.match(slot.failed.why, /Permission denied/);
});

test("a worktree taken on into a group is placed as every slot is: its address and folder named for its branch, never the group, working in that group", async (t) => {
  const home = workHub(t);
  const wt = await import(join(MOD, "worktrees.js"));
  execFileSync("git", ["worktree", "add", "-q", "-b", "fix", join(home, "elsewhere/fix")], { cwd: join(home, "Development/repos/org/demo"), env: env(home) });
  assert.equal(await wt.takeOn({ machine: "m", path: join(home, "elsewhere/fix"), branch: "fix", repo: "org/demo" }, "Team"), "demo@fix");
  assert.equal(execFileSync("git", ["branch", "--show-current"], { cwd: join(home, ".herdr/worktrees/demo/fix"), encoding: "utf8" }).trim(), "fix", "moved to its branch's folder");
  const team = JSON.parse(hubRun(home, "group", "Team", "--json"));
  assert.deepEqual([team.slots.map((x) => [x.slot, x.branch]), team.repos], [[["demo@fix", "fix"]], []], "working in the group made for it, which holds no repos");
});

test("removing a repo or a machine: the hub reads what's tied to it, refuses while an agent runs, then closes its slots' spaces and removes the worktrees shown, branches kept; a machine loses the hub's key", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  const removal = await import(join(MOD, "removal.js"));
  const hub = { machine: "m" };
  hubRun(home, "issue", "new", "t1", "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" });
  const checkout = join(home, "Development/repos/org/demo");
  execFileSync("git", ["worktree", "add", "-q", "-b", "spike", join(home, "elsewhere/spike")], { cwd: checkout, env: env(home) });
  writeFileSync(join(home, ".herdr/worktrees/demo/t1/notes.txt"), "unsaved");
  // Its agent running: only that is said.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals[0].status = "working";
  writeFileSync(file, JSON.stringify(kept));
  assert.deepEqual((await removal.whatsTied({ repo: "demo" })).live, ["demo@t1"]);
  kept.terminals[0].status = null;
  writeFileSync(file, JSON.stringify(kept));
  const found = await removal.whatsTied({ repo: "demo" });
  assert.deepEqual(found.slots.map((s) => [s.slot, s.machine, s.state.dirty]), [["demo@t1", "m", 1]]);
  assert.deepEqual(found.worktrees.map((w) => [w.machine, w.branch]), [["m", "spike"]]);
  assert.deepEqual(removal.worktreeLines(found).slice(0, 2), ["demo@t1 on m: 1 uncommitted file", "demo spike on m (not a slot): nothing unsaved"]);
  await removal.removeRepo("org/demo", found, { remove: true });
  assert.deepEqual(fakeTerminals(home), [], "its slot's space closed");
  assert.ok(!existsSync(join(home, ".herdr/worktrees/demo/t1")) && !existsSync(join(home, "elsewhere/spike")), "its worktrees removed");
  assert.ok(execFileSync("git", ["branch", "--list", "t1", "spike"], { cwd: checkout, encoding: "utf8" }).includes("spike"), "branches kept");
  const after = stateOf(home);
  assert.deepEqual(after.repos, [], "off the hub's list");
  assert.deepEqual(after.worktrees.m ?? [], [], "its worktrees out of State with it");
  // A machine: the hub's key taken off it, forgotten by the hub's herdr-core, out of State.
  const key = hubRun(home, "hub", "key").trim();
  const mini = join(home, "m/mini");
  execFileSync("mkdir", ["-p", join(mini, ".ssh")]);
  writeFileSync(join(mini, ".ssh/authorized_keys"), `ssh-ed25519 AAAAother other\n${key}\n`);
  const hc = JSON.parse(readFileSync(file, "utf8"));
  hc.machines = [{ name: "mini", target: "mini", via: null }];
  writeFileSync(file, JSON.stringify(hc));
  const tiedMini = await removal.whatsTied({ machine: "mini" });
  assert.deepEqual([tiedMini.live, tiedMini.slots, tiedMini.worktrees, tiedMini.unreachable], [[], [], [], []]);
  await removal.removeMachine("mini", tiedMini);
  assert.equal(readFileSync(join(mini, ".ssh/authorized_keys"), "utf8"), "ssh-ed25519 AAAAother other\n", "only the hub's key line gone");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).machines, [], "forgotten by the hub's herdr-core");
  assert.deepEqual(stateOf(home).hub.machines, ["m"]);
  assert.deepEqual(fake.runs, []);
});

test("a machine's setup check is the hub's: run there, kept in State by machine, trust written there by the hub, and a start refused on a machine that isn't ready", async (t) => {
  const home = workHub(t, { machines: ["m", "far"] });
  const check = await import(join(MOD, "check.js"));
  const problems = await check.recheck("m", "~/Development");
  const kept = stateOf(home).checks.m;
  assert.deepEqual(kept.problems.map((p) => p.id), problems.map((p) => p.id), "in State, by machine");
  assert.ok(!problems.some((p) => p.level === "error"), problems.map((p) => p.say).join(" "));
  assert.ok(problems.some((p) => p.id === "trust"), "Claude doesn't trust the worktrees folder yet");
  await check.trustWorktrees("m");
  assert.ok(JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).projects[join(home, ".herdr/worktrees")].hasTrustDialogAccepted, "written there");
  assert.ok(!stateOf(home).checks.m.problems.some((p) => p.id === "trust"), "and checked again");
  // Out of reach: said so in its check, and a start there refused before anything is made.
  writeFileSync(join(home, ".unreachable-far"), "");
  hubRun(home, "issue", "new", "t1", "Fix it", "--repos", "demo");
  await assert.rejects(slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "far" }), /far isn't ready: Coordinator couldn't run a check there \(ssh: connect to host far port 22: Connection refused\)/);
  assert.equal(stateOf(home).checks.far.problems[0].id, "reach");
  assert.deepEqual(fakeTerminals(home), []);
  // A machine switched off takes its check with it.
  setHub(home, { machines: ["m"] });
  assert.ok(!("far" in stateOf(home).checks));
});

// Each slot's agent, as the hub's server keeps it in State from herdr-core's terminals: { slot: { machine, address,
// status } }, appended only when it changed.
const keepAgents = (home) => node(home, `const { agentKeeper } = await import(mod + "/hub/server.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
  const { readFileSync } = await import("node:fs");
  const before = hubLog().state().seq;
  const keeper = agentKeeper(hubLog(), (done) => done(readFileSync(process.env.HOME + "/.fake-hc.json", "utf8")));
  keeper.read();
  console.log(JSON.stringify({ agents: hubLog().state().agents ?? null, appended: hubLog().state().seq - before }));`);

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
  const address = fakeTerminals(home)[0].address;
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

// The hub's messages as its server runs them: its own delivery (hc send, never waiting) and agent keeper, telling
// it after each read; runs `code` with mail, keep (reads the agents) and typed (what the agent's terminal took).
const onHub = (home, code, more) => node(home, `
  const { messages } = await import(mod + "/hub/messages.js");
  const { agentKeeper, deliver, inSlots } = await import(mod + "/hub/server.js");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  const { HC } = await import(mod + "/worker/hc.js");
  const { execFileSync } = await import("node:child_process");
  const { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, rmdirSync } = await import("node:fs");
  const hc = (...a) => execFileSync(HC, a, { encoding: "utf8" });
  const listed = () => readFileSync(process.env.HOME + "/.fake-hc.json", "utf8");
  // The stand-in hc's file changed as herdr-core's state changes, holding its lock, since hc calls run meanwhile.
  const hcEdit = (change) => {
    const file = process.env.HOME + "/.fake-hc.json";
    const lock = file + ".lock";
    for (let i = 0; ; i++) {
      try { mkdirSync(lock); break; } catch {
        if (i > 2000) { rmSync(lock, { recursive: true, force: true }); continue; }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
    try {
      const k = JSON.parse(listed());
      change(k);
      writeFileSync(file + ".tmp", JSON.stringify(k));
      renameSync(file + ".tmp", file);
    } finally {
      rmdirSync(lock);
    }
  };
  const mail = messages({ log: hubLog(), agents: () => inSlots(JSON.parse(listed()).terminals), hc, deliver });
  const keep = () => agentKeeper(hubLog(), (done) => done(listed()), () => mail.release()).read();
  const typed = () => JSON.parse(listed()).terminals.flatMap((t) => t.typed ?? []);
  const until = async (ok) => {
    for (let i = 0; i < 600; i++) if (ok()) return; else await new Promise((d) => setTimeout(d, 50));
    throw new Error("Waited 30 seconds for " + ok);
  };
  const sent = (to) => hubLog().state().messages.filter((m) => m.to === to).map((m) => [m.message.replace(/ on .*$/, ""), m.state]);
  ${code}`, more);

test("the user's approval reaches the agent: typed in when it can take it, held while it's blocked on a prompt and typed in once it isn't, kept for the next agent when it ended", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "mini" });
  for (const name of ["plan", "next", "last"]) {
    writeFileSync(join(home, name + ".html"), "<p>" + name + "</p>");
    hubRun(home, "doc", "publish", join(home, name + ".html"), "--name", name, "--issue", "t1");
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
    await until(() => typed().length === 1);
    out.idle = { typed: typed(), sent: sent("demo@t1") };
    // Approved from the bus while the agent is blocked on a prompt: hc send refuses it, so it's held for that
    // agent, and a message after it waits behind it.
    status("blocked");
    await runHere(["plan", "approve", "Next", "--issue", "t1", "--json"], { methods });
    await until(() => sent("demo@t1").some(([, st]) => st === "held"));
    mail.send({ from: { name: "the user" }, to: "demo@t1", message: "and this" });
    keep();
    await new Promise((d) => setTimeout(d, 300));
    out.blocked = { typed: typed().length, sent: sent("demo@t1"), peek: mail.peek({ slot: "demo@t1" }) };
    // The prompt closed: typed in, in order, once each.
    status("idle");
    await until(() => typed().length === 3);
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
  assert.deepEqual(r.idle.typed.map(said), ['From the user, about t1: Your plan "Plan"']);
  assert.deepEqual(r.idle.sent, [['Your plan "Plan"', "delivered"]]);
  assert.equal(r.blocked.typed, 1, "nothing typed into a program blocked on a prompt");
  assert.deepEqual(r.blocked.sent.slice(1), [['Your plan "Next"', "held"], ["and this", "held"]]);
  assert.equal(r.blocked.peek, "", "held for the agent that runs, not kept for a next one");
  assert.deepEqual(r.released.typed.map(said), ['From the user, about t1: Your plan "Plan"', 'From the user, about t1: Your plan "Next"', "From the user: and this"]);
  assert.deepEqual(r.released.sent.map(([, st]) => st), ["delivered", "delivered", "delivered"]);
  assert.deepEqual(r.ended.sent, ['Your plan "Last"', "queued"]);
  assert.match(r.ended.peek, /From the user, about t1: Your plan "Last" on t1 is approved/);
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
  const [term] = fakeTerminals(home);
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
  assert.equal(fakeTerminals(home).length, 1);
});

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
  for (let i = 0; i < 100 && !fakeTerminals(home).length; i++) await new Promise((res) => setTimeout(res, 100));
  assert.equal(fakeTerminals(home)[0]?.labels["coord.slot"], "demo@t1", "the hub started it");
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
  assert.equal(wakeFor("demo@t1"), null);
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

// The throttle as the hub's server keeps it (its Throttles, its bringer, and its methods), on machine m, saving to the
// hub's log; each script below ticks it and brings back what it readies, as the server does, with no mod loaded.
const SERVER_THROTTLE = `
  const { Throttles } = await import(mod + "/worker/throttle.js");
  const { bringer } = await import(mod + "/hub/server.js");
  const { runHere } = await import(mod + "/worker/coord.js");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  const work = await import(mod + "/hub/work.js");
  const log = hubLog();
  const GB = 1024 ** 3;
  let available = 8 * GB;
  const throttle = new Throttles(log.state().throttle, { hc: () => "", tell: () => {}, user: () => {}, on: () => true, agents: () => [],
    readings: () => ({ m: { sample: { total: 16 * GB, available, swap: 0 }, memory: {} } }), save: (all) => log.append({ type: "throttle.saved", throttle: all }) });
  const told = [];
  const methods = { throttleDone: ({ slot }) => throttle.done(slot), admit: (s) => throttle.admit(s), peek: () => "", take: () => {}, send: (m) => (told.push(m.message), m) };
  const runs = [];
  const bring = bringer((slot) => runs.push(runHere(["throttle", "bring", slot], { methods })));
  const ready = () => Object.values(log.state().throttle.machines ?? {}).flatMap((m) => m.ready ?? []);
  const away = () => Object.values(log.state().throttle.machines ?? {}).flatMap((m) => m.away ?? []);
  // Memory clears: the level falls after a minute below, and the first away comes back.
  const clear = (t0) => { available = 8 * GB; for (const now of [t0, t0 + 61_000]) { throttle.tick(now); bring(throttle.status().ready); } };
`;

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
  assert.equal(fakeTerminals(home)[0]?.labels["coord.slot"], "demo@t1", "its agent opened by the hub");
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
  assert.equal(fakeTerminals(home)[0]?.labels["coord.slot"], "demo@t3");
  assert.deepEqual([r.ready, r.away], [[], []]);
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

// A machine whose herdr-core runs in a macOS login that has ended: the tests' stand-in id gives only the uid there
// (as macOS's does then) while <its home>/.login-lost exists, which the stand-in hc's restart takes away.
function loginLost(home, machine) {
  const id = join(home, ".test-bin/id");
  writeFileSync(id, '#!/bin/sh\n[ -e "$HOME/.login-lost" ] && exec /usr/bin/id -u\nexec /usr/bin/id "$@"\n');
  chmodSync(id, 0o755);
  mkdirSync(join(home, "m", machine), { recursive: true });
  writeFileSync(join(home, "m", machine, ".login-lost"), "");
}

const hcLog = (home) => (existsSync(join(home, "hc.log")) ? readFileSync(join(home, "hc.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

test("a machine whose herdr-core runs in a login that has ended: the hub restarts it from its SSH login, carries each agent onto it once it isn't working, and tells the user", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  for (const [slug, title] of [["t2", "Speed up"], ["t3", "Slow down"]]) {
    hubRun(home, "issue", "new", slug, title, "--repos", "demo");
    await slots.startIssue("~/Development", { slug, repos: ["demo"] }, { on: "mini" });
  }
  // demo@t2's agent idle, demo@t3's working, and a plain shell, all in the old login; each Claude's session there.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals.find((x) => x.address === "mini/t1").status = { app: "claude-code", state: "done" };
  kept.terminals.find((x) => x.address === "mini/t2").status = { app: "claude-code", state: "working" };
  writeFileSync(file, JSON.stringify(kept));
  putTerminal(home, { address: "mini/t3", cwd: join(home, "m/mini") });
  const old = spawn("sleep", ["30"]);
  t.after(() => old.kill());
  const mini = join(home, "m/mini");
  mkdirSync(join(mini, ".claude/sessions"), { recursive: true });
  writeFileSync(join(mini, ".claude/sessions", `${old.pid}.json`), JSON.stringify({ pid: old.pid, sessionId: "abc-123" }));
  writeFileSync(join(mini, ".fake-hc.json"), JSON.stringify({ machines: [], terminals: ["t1", "t2"].map((address) => ({ address, pid: process.pid, labels: {}, state: "live" })) }));
  loginLost(home, "mini");
  assert.match(hubRun(home, "machine", "check", "mini"), /"id":"login"/, "the setup check shows it");

  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const sent = [];
    const out = await runHere(["machine", "relogin", "mini"], { methods: { send: (p) => (sent.push(p), {}), peek: () => null, take: () => ({}) } });
    console.log(JSON.stringify({ ...out, sent }));`);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(hcLog(mini).filter((a) => a[0] === "server"), [["server", "restart"]], "herdr-core restarted there, over the hub's SSH");
  assert.ok(!existsSync(join(mini, ".login-lost")), "what it starts has a login again");
  const calls = hcLog(home);
  assert.ok(calls.some((a) => a[0] === "wait" && a[1] === "mini/t2"), "the working agent waited for");
  assert.ok(!calls.some((a) => a[0] === "wait" && a[1] === "mini/t1"), "the idle one not");
  const carried = fakeTerminals(home).filter((x) => x.argv?.includes("--replaces"));
  assert.deepEqual(carried.map((x) => [x.labels["coord.slot"], x.argv.slice(-4).join(" ")]).sort(), [["demo@t2", "--session abc-123 --replaces t1"], ["demo@t3", "--session abc-123 --replaces t2"]]);
  assert.equal(r.sent.length, 1, "the user told once");
  assert.equal(r.sent[0].to, "user");
  assert.match(r.sent[0].message, /^herdr-core on mini was running in a macOS login that had ended/);
  assert.match(r.sent[0].message, /demo@t2: restarted, its conversation carried on; demo@t3: restarted, its conversation carried on/);
  assert.match(r.sent[0].message, /still run in the old login: mini\/t3/);
  assert.ok(!JSON.parse(hubRun(home, "machine", "check", "mini")).problems.some((p) => p.id === "login"), "checked healthy");

  // The hub's own computer is never restarted from SSH: the user is told why.
  const self = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const sent = [];
    const out = await runHere(["machine", "relogin", "m"], { methods: { send: (p) => (sent.push(p), {}) } });
    console.log(JSON.stringify({ ...out, sent }));`);
  assert.equal(self.code, 2);
  assert.match(self.sent[0].message, /the hub couldn't restart it: m is the hub's own computer/);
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

// The hub's server reading its slots' agents once, as agentKeeper does each time: { lost, agents }, the Lost Agents it
// told of and State's agents after; the terminals it labels labelled as the server labels them.
const keeperRead = (home) =>
  node(home, `const { agentKeeper, labelAgent } = await import(mod + "/hub/server.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
    const lost = []; await new Promise((done) => agentKeeper(hubLog(), undefined, done, { label: labelAgent, lost: (g) => lost.push(...g) }).read());
    await new Promise((r) => setTimeout(r, 500));
    console.log(JSON.stringify({ lost, agents: hubLog().state().agents ?? {} }));`);

// coord slot recover run as the hub's server runs it, its server's methods answered here: { out, calls }. A message
// sent to a slot is kept for it and peeked by its start, as the server keeps it.
const recoverRun = (home, pairs, { held = false } = {}) =>
  node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const calls = [];
    const kept = (slot) => calls.filter(([k, p]) => k === "send" && p.to === slot).map(([, p]) => p.message).join("\\n\\n");
    const log = (k) => (p) => (calls.push([k, p]), k === "peek" ? kept(p.slot) : k === "admit" ? { held: ${held} } : {});
    const out = await runHere(["slot", "recover", ...${JSON.stringify(pairs)}], { methods: { peek: log("peek"), take: log("take"), admit: log("admit"), send: log("send") } });
    if (out.code !== 0) throw new Error(out.stderr);
    console.log(JSON.stringify({ ...JSON.parse(out.stdout.trim().split("\\n").pop()), calls }));`, { COORD_START_WAIT_MS: "300" });

// A slot's agent started and running (its Claude reporting a status), seen by the hub's server: its terminal.
async function runningAgent(t, home, slug) {
  hubRun(home, "issue", "new", slug, "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug, repos: ["demo"] }, { on: "m" });
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  const term = kept.terminals.find((x) => x.labels["coord.slot"] === `demo@${slug}`);
  Object.assign(term, { status: "working", foreground: { argv: term.argv, pid: term.pid } });
  writeFileSync(file, JSON.stringify(kept));
  const read = keeperRead(home);
  assert.deepEqual(Object.keys(read.agents), [`demo@${slug}`]);
  assert.equal(fakeTerminals(home).find((x) => x.address === term.address).labels["coord.agent"], "1", "labelled coord's own agent start");
  assert.equal(term.keep, true, "started kept, so herdr-core leaves a shell in its place when it loses it");
  return term;
}

test("a Lost Agent (herdr-core lost its program and left a shell in its terminal) is resumed in its space, told why first, the shell ended by its start, the user told", async (t) => {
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
  const fresh = fakeTerminals(home).at(-1);
  assert.notEqual(fresh.address, term.address);
  assert.equal(fresh.labels["herdr.space"], term.labels["herdr.space"], "a tab of its own space");
  assert.deepEqual(fresh.argv.slice(-3), ["--resume", "--replaces", term.address], "its conversation carried on, the shell ended once it can run");
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t20/launch.json"), "utf8"));
  assert.ok(launch.first.includes(LOST_TOLD), "the message is its first prompt");
  const told = calls.filter(([k, p]) => k === "send" && p.to === "user");
  assert.equal(told.length, 1);
  assert.match(told[0][1].message, /^Resumed after their agents were lost .*demo@t20/);
  // Its tab's own start ends the shell herdr-core left.
  const tab = await runTab(t, home, fresh);
  assert.equal(tab.code, 0);
  assert.ok(!fakeTerminals(home).some((x) => x.address === term.address), "the shell ended");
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
  assert.equal(fakeTerminals(home).find((x) => x.address === "t40").labels["coord.agent"], undefined, "not coord's start: never labelled");
  set((ts) => ts.map((x) => (x.address === "t40" ? { ...x, status: null } : x)));
  assert.deepEqual(keeperRead(home).lost, []);
});

test("a Lost Agent that can't come back is flagged lost, saying why, and its next start clears it; a closed issue's is left as it is", async (t) => {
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
  assert.match(calls.find(([k, p]) => k === "send" && p.to === "user")[1].message, /^Couldn't resume, flagged lost: demo@t22/);
  // Back on, Resume starts it, which clears the flag.
  setHub(home, { machines: ["m"] });
  hubRun(home, "slot", "resume", "demo@t22");
  assert.ok(!(slotRecord(home, "demo@t22").badges ?? []).some((b) => b.name === "lost"));
  // A closed issue's lost slot: nothing done, nothing said.
  const other = await runningAgent(t, home, "t23");
  loseProgram(home, other.address);
  keeperRead(home);
  hubRun(home, "issue", "close", "t23");
  const after = recoverRun(home, [`demo@t23=${other.address}`]);
  assert.deepEqual(after.recovered, []);
  assert.deepEqual(after.calls.filter(([k]) => k === "send"), []);
});

test("a Lost Agent on a machine short of memory is held by the throttle, not started, and the shell left", async (t) => {
  const home = workHub(t);
  const term = await runningAgent(t, home, "t24");
  loseProgram(home, term.address);
  keeperRead(home);
  const before = fakeTerminals(home).length;
  const { recovered } = recoverRun(home, [`demo@t24=${term.address}`], { held: true });
  assert.equal(recovered[0].said, "held until memory clears on m");
  assert.equal(fakeTerminals(home).length, before, "nothing opened");
});

test("a one-off follower that lands its issue for good is closed completely (its space's terminals ended, its worktree and landed branch removed, the slot out of State), its lead told and not the user; its lead landing keeps its slot", async (t) => {
  const home = workHub(t);
  makeRepo(home, "api");
  hubRun(home, "issue", "new", "t1", "Work together", "--repos", "demo,api");
  for (const repo of ["demo", "api"]) await slots.startIssue("~/Development", { id: `${repo}#t1` }, { on: "m", group: "Team" });
  hubRun(home, "group", "lead", "Team", "api@t1");
  const land = (slot) => {
    const path = join(home, ".herdr/worktrees", slot.split("@")[0], "t1");
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", `work in ${slot}`], { cwd: path, env: env(home) });
    return node(home, `const { Landings } = await import(mod + "/hub/land.js");
      const told = [];
      const r = new Landings({ landings: {}, save() {} }, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null }).land({ slot: ${JSON.stringify(slot)} });
      console.log(JSON.stringify({ ...r, told }));`);
  };
  const ours = (slot) => fakeTerminals(home).filter((x) => x.labels?.["coord.slot"] === slot || String(x.cwd).endsWith(`/${slot.replace("@", "/")}`));
  assert.ok(ours("demo@t1").length && ours("api@t1").length, "both agents run");
  const follower = land("demo@t1");
  assert.equal(follower.method, "push");
  assert.deepEqual(follower.told, [`api@t1: demo@t1 landed demo#t1 as ${follower.commit}; demo#t1 is closed. demo@t1 is closed: a one-off follower is done once it lands.`], "one message, to its lead alone");
  assert.ok(!existsSync(join(home, ".herdr/worktrees/demo/t1")), "its worktree removed");
  assert.ok(!branches(home).includes("t1"), "its landed branch deleted");
  assert.equal(ours("demo@t1").length, 0, "its agent ended");
  assert.ok(!slotsOf(home).slots.includes("demo@t1"), "out of State, so off the list");
  assert.deepEqual(JSON.parse(hubRun(home, "group", "Team", "--json")).slots.map((x) => x.slot), ["api@t1"]);
  const lead = land("api@t1");
  assert.equal(lead.method, "push");
  assert.ok(!lead.told.some((x) => x.includes("a one-off follower is done")), lead.told.join("\n"));
  assert.ok(existsSync(join(home, ".herdr/worktrees/api/t1")), "a lead keeps its worktree");
  assert.equal(slotRecord(home, "api@t1").machine, "m");
  assert.ok(ours("api@t1").length, "and its agent");
});

// One of an agent's bus types, as the hub's /bus runs it for `slot`: { code, stdout, stderr }.
const asAgent = (home, slot, type, body) =>
  node(home, `const { handle } = await import(mod + "/hub/bus.js"); const { answer } = await import(mod + "/hub/api.js");
    console.log(JSON.stringify(await handle(${JSON.stringify(slot)}, ${JSON.stringify(type)}, ${JSON.stringify(body)}, (args, env, input) => answer(args, input, ${JSON.stringify(slot)}, null))));`);

// A slot's work committed and landed as the hub lands it (`more`: a piece, not the end): { method, told, ... }.
function landSlot(home, slot, more = false) {
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", `work in ${slot}`], { cwd: join(home, ".herdr/worktrees", ...slot.split("@")), env: env(home) });
  return node(home, `const { Landings } = await import(mod + "/hub/land.js");
    const told = [];
    const r = new Landings({ landings: {}, save() {} }, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null }).land({ slot: ${JSON.stringify(slot)}, more: ${more} });
    console.log(JSON.stringify({ ...r, told }));`);
}

// A group "team" led by api@lead, at work on api#lead.
async function ledTeam(home) {
  makeRepo(home, "api");
  hubRun(home, "issue", "new", "lead", "Lead the work", "--repos", "api");
  await slots.startIssue("~/Development", { id: "api#lead" }, { on: "m", group: "team" });
  hubRun(home, "group", "lead", "team", "api@lead");
}

const demoSlots = (home) => JSON.parse(hubRun(home, "group", "team", "--json")).slots.filter((x) => x.repo === "demo").map((x) => x.slot);

test("a lead starts a follower kept or one-off: a Kept Follower stays as it lands and takes the repo's next issue, a one-off closes as it lands, so the group holds one follower of the repo", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  for (const slug of ["k1", "k2", "o1"]) hubRun(home, "issue", "new", slug, `Work ${slug}`, "--repos", "demo");
  const kept = asAgent(home, "api@lead", "start", { slug: "k1", keep: true, machine: "m" });
  assert.equal(kept.code, 0, kept.stderr);
  assert.match(kept.stdout, /^demo@k1: started on m/);
  assert.equal(slotRecord(home, "demo@k1").keep, true);
  const landed = landSlot(home, "demo@k1");
  assert.equal(landed.method, "push");
  assert.ok(!landed.told.some((x) => x.includes("is closed")), landed.told.join("\n"));
  assert.ok(existsSync(join(home, ".herdr/worktrees/demo/k1")), "a Kept Follower keeps its worktree as it lands");
  // The repo's next issue, no slot named: the free Kept Follower takes it.
  const next = asAgent(home, "api@lead", "start", { slug: "k2", machine: "m" });
  assert.equal(next.code, 0, next.stderr);
  assert.match(next.stdout, /^demo@k1:/);
  assert.equal(slotRecord(home, "demo@k1").issue, "demo#k2");
  assert.deepEqual(demoSlots(home), ["demo@k1"]);
  // A one-off beside it while it's busy: a slot of its own, closed completely as it lands.
  const oneOff = asAgent(home, "api@lead", "start", { slug: "o1", machine: "m" });
  assert.equal(oneOff.code, 0, oneOff.stderr);
  assert.match(oneOff.stdout, /^demo@o1: started on m/);
  assert.deepEqual(demoSlots(home), ["demo@k1", "demo@o1"]);
  // A piece landed with more: nothing told, the follower kept.
  const piece = landSlot(home, "demo@o1", true);
  assert.equal(piece.method, "push");
  assert.deepEqual(piece.told, []);
  assert.ok(existsSync(join(home, ".herdr/worktrees/demo/o1")));
  // Landed for good: its lead told, with a profile's follower_landed words, and the user told nothing.
  keepProfile(home, "team", { on_for: ["*"], handlers: { follower_landed: ["Start the next ready task."] } });
  const gone = landSlot(home, "demo@o1");
  assert.equal(gone.told.length, 1, gone.told.join("\n"));
  assert.match(gone.told[0], new RegExp(`^api@lead: demo@o1 landed demo#o1 as ${gone.commit}; demo#o1 is closed\\. demo@o1 is closed: a one-off follower is done once it lands\\.[\\s\\S]*Start the next ready task\\.`));
  assert.ok(!existsSync(join(home, ".herdr/worktrees/demo/o1")));
  assert.ok(!branches(home).includes("o1"));
  assert.ok(!slotsOf(home).groups.includes("o1"), "its loose group out of State with it");
  assert.deepEqual(demoSlots(home), ["demo@k1"]);
  // keep false makes it one-off again.
  hubRun(home, "issue", "start", "k2", "--keep", "no");
  assert.equal(slotRecord(home, "demo@k1").keep, null);
});

test("a slot's start with no group puts a new slot in the caller's group, addressed by its branch, never the caller's address; a group named is used instead; the answer names the group", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  hubRun(home, "group", "new", "Other");
  for (const [slug, repos] of [["more", "api"], ["elsewhere", "demo"]]) hubRun(home, "issue", "new", slug, `Work ${slug}`, "--repos", repos);
  const members = (id) => JSON.parse(hubRun(home, "group", id, "--json")).slots.map((x) => x.slot);
  // The lead's own repo, no group named: a new slot beside it in team, its address its branch's.
  const blank = asAgent(home, "api@lead", "start", { slug: "more", machine: "m" });
  assert.equal(blank.code, 0, blank.stderr);
  assert.equal(blank.stdout.trim(), "api@more: started on m, a new slot in the group team");
  assert.deepEqual(members("team"), ["api@lead", "api@more"]);
  // A group named: that one, not the caller's.
  const named = asAgent(home, "api@lead", "start", { slug: "elsewhere", group: "Other", machine: "m" });
  assert.equal(named.code, 0, named.stderr);
  assert.equal(named.stdout.trim(), "demo@elsewhere: started on m, a new slot in the group Other");
  assert.deepEqual(members("other"), ["demo@elsewhere"]);
  assert.deepEqual(members("team"), ["api@lead", "api@more"]);
  // Started again: its slot already, so nothing new said.
  assert.equal(asAgent(home, "api@lead", "start", { slug: "more", machine: "m" }).stdout.trim(), "api@more: resumed");
  // A caller State has no slot for: the default group, no group made from its address.
  hubRun(home, "issue", "new", "loose", "Work loose", "--repos", "demo");
  const ghost = asAgent(home, "demo@ghost", "start", { slug: "loose", machine: "m" });
  assert.equal(ghost.stdout.trim(), "demo@loose: started on m, a new slot in the group Default", ghost.stderr);
  assert.ok(!JSON.parse(hubRun(home, "group", "ls", "--all", "--json")).some((g) => g.id === "ghost"), "no group made from the caller's address");
});

test("a lead hands each ready task to a slot of its own: two issues of one repo started back to back, no slot named, run in parallel", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  for (const slug of ["p1", "p2"]) hubRun(home, "issue", "new", slug, `Task ${slug}`, "--repos", "demo");
  // Each a slot of its own, placed as every slot is, named for its branch.
  const slotsFor = { p1: "demo@p1", p2: "demo@p2" };
  for (const [slug, slot] of Object.entries(slotsFor)) {
    const r = asAgent(home, "api@lead", "start", { slug, machine: "m" });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^${slot}: started on m`));
  }
  assert.deepEqual(demoSlots(home), ["demo@p1", "demo@p2"]);
  const running = (slot) => fakeTerminals(home).some((x) => x.labels?.["coord.slot"] === slot);
  assert.ok(running("demo@p1") && running("demo@p2"), "both followers' agents run at once");
  assert.deepEqual(["demo@p1", "demo@p2"].map((s) => slotRecord(home, s).issue), ["demo#p1", "demo#p2"]);
});

test("close_follower: a lead closes its own follower whose work is landed, completely; refused for a slot that isn't its follower, and for one holding work not landed", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  hubRun(home, "issue", "new", "f1", "Follow", "--repos", "demo");
  assert.equal(asAgent(home, "api@lead", "start", { slug: "f1", keep: true, machine: "m" }).code, 0);
  const path = join(home, ".herdr/worktrees/demo/f1");
  assert.match(asAgent(home, "api@lead", "close_follower", { slot: "api@lead" }).stderr, /isn't a follower of yours/);
  assert.match(asAgent(home, "demo@f1", "close_follower", { slot: "api@lead" }).stderr, /isn't a follower of yours/);
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "not landed"], { cwd: path, env: env(home) });
  const refused = asAgent(home, "api@lead", "close_follower", { slot: "demo@f1" });
  assert.equal(refused.code, 3);
  assert.match(refused.stderr, /holds work not landed \(0 dirty, 1 unpushed, 1 unlanded\)/);
  assert.ok(existsSync(path), "nothing removed");
  // Landed, it closes.
  execFileSync("git", ["reset", "-q", "--hard", "HEAD~1"], { cwd: path, env: env(home) });
  landSlot(home, "demo@f1");
  const closed = asAgent(home, "api@lead", "close_follower", { slot: "demo@f1" });
  assert.equal(closed.code, 0, closed.stderr);
  assert.ok(!existsSync(path), "its worktree removed");
  assert.ok(!branches(home).includes("f1"), "its landed branch deleted");
  assert.ok(!slotsOf(home).slots.includes("demo@f1"), "the slot out of State");
  assert.deepEqual(demoSlots(home), []);
  assert.ok(!fakeTerminals(home).some((x) => x.labels?.["coord.slot"] === "demo@f1" || String(x.cwd) === path), "its agent ended");
});

// A landing PR watched for a slot that then lands by push is replaced: an open one is closed with a comment, a merged
// one recorded no second time, and either way the watch is let go and a closed slot leaves its group.
for (const state of ["OPEN", "MERGED"]) {
  test(`a follower's ${state} landing PR replaced by its push landing is let go, so close_follower takes it out of the group`, async (t) => {
    const home = workHub(t);
    await ledTeam(home);
    hubRun(home, "issue", "new", "f1", "Follow", "--repos", "demo");
    assert.equal(asAgent(home, "api@lead", "start", { slug: "f1", keep: true, machine: "m" }).code, 0);
    const url = "https://github.com/o/demo/pull/1";
    node(home, `const { logStore } = await import(mod + "/hub/land.js"); logStore().put("landings", "demo@f1", ${JSON.stringify({ url, machine: "m", checkout: join(home, "Development/repos/org/demo"), base: "main", more: false, told: {}, repo: "demo", summary: { title: "Work", summary: "s", built: null, challenges: null } })}); console.log("{}");`);
    const landed = landSlot(home, "demo@f1");
    assert.equal(landed.method, "push");
    const closed = asAgent(home, "api@lead", "close_follower", { slot: "demo@f1" });
    assert.equal(closed.code, 0, closed.stderr);
    assert.equal(JSON.parse(closed.stdout).waiting, url, "says which PR keeps it");
    assert.deepEqual(demoSlots(home), ["demo@f1"], "kept while its PR is watched");
    const bin = join(home, "gh-bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$*" >> "${home}/gh.log"\ncase "$*" in "pr view https://"*) echo '{"state":"${state}","title":"Work","mergeCommit":{"oid":"abcdef1234"}}' ;; "pr close https://"*) ;; *) exit 1 ;; esac\n`);
    chmodSync(join(bin, "gh"), 0o755);
    const r = node(home, `const { Landings, logStore } = await import(mod + "/hub/land.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
      let added = 0;
      new Landings(logStore(), { hc: () => "", tell: () => {}, addressOf: () => null, history: { add: () => ++added } }).watch();
      console.log(JSON.stringify({ landings: hubLog().state().landings ?? {}, added }));`, { PATH: `${bin}:${env(home).PATH}` });
    assert.deepEqual(r.landings, {}, "the watch let go");
    assert.equal(r.added, 0, "the push landing isn't recorded again");
    const closes = readFileSync(join(home, "gh.log"), "utf8").split("\n").filter((x) => x.startsWith("pr close"));
    assert.deepEqual(closes, state === "OPEN" ? [`pr close ${url} --comment Landed by push as ${landed.commit}, so this PR is closed as replaced.`] : []);
    assert.deepEqual(demoSlots(home), [], "out of the group");
    assert.ok(!slotsOf(home).slots.includes("demo@f1"), "out of State");
  });
}

test("close_follower closes a slot State has on no machine on the machine whose worktrees hold its worktree", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  hubRun(home, "issue", "new", "f1", "Follow", "--repos", "demo");
  assert.equal(asAgent(home, "api@lead", "start", { slug: "f1", keep: true, machine: "m" }).code, 0);
  landSlot(home, "demo@f1");
  const path = join(home, ".herdr/worktrees/demo/f1");
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); const { readWorktrees } = await import(mod + "/hub/work.js");
    writeSlot("demo@f1", { machine: null }); readWorktrees("m"); console.log("{}");`);
  assert.equal(slotRecord(home, "demo@f1").machine, null);
  const closed = asAgent(home, "api@lead", "close_follower", { slot: "demo@f1" });
  assert.equal(closed.code, 0, closed.stderr);
  const said = JSON.parse(closed.stdout);
  assert.deepEqual([said.machine, said.removed, said.branch], ["m", true, "deleted"]);
  assert.ok(!existsSync(path), "its worktree removed");
  assert.ok(!branches(home).includes("f1"), "its landed branch deleted");
  assert.deepEqual(demoSlots(home), []);
});

test("a slot closed while its landing PR is open stays in State, on no machine, until the PR merges, then leaves it", async (t) => {
  const home = workHub(t);
  makeRepo(home, "web", "pr");
  hubRun(home, "issue", "new", "p1", "Fix it", "--repos", "web");
  await slots.startIssue("~/Development", { id: "web#p1" }, { on: "m" });
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "work"], { cwd: join(home, ".herdr/worktrees/web/p1"), env: env(home) });
  const bin = join(home, "gh-bin");
  mkdirSync(bin);
  writeFileSync(join(home, "pr.json"), JSON.stringify({ state: "OPEN", title: "Work" }));
  writeFileSync(join(bin, "gh"), `#!/bin/sh\ncase "$*" in "pr create"*) echo https://github.com/o/web/pull/5 ;; "pr view https://"*) cat "${home}/pr.json" ;; *) exit 1 ;; esac\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const r = node(home, `const { writeFileSync } = await import("node:fs");
    const { Landings, logStore } = await import(mod + "/hub/land.js"); const { close } = await import(mod + "/hub/work.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
    const l = new Landings(logStore(), { hc: () => "", tell: () => {}, addressOf: () => null });
    l.land({ slot: "web@p1", summary: "s" });
    const closed = close("web@p1", { unlanded: 1 });
    const slot = () => hubLog().state().slots?.["web@p1"] ?? null;
    const during = slot();
    l.watch();
    const open = slot();
    writeFileSync(${JSON.stringify(join(home, "pr.json"))}, JSON.stringify({ state: "MERGED", mergeCommit: { oid: "abcdef1234" }, title: "Work" }));
    l.watch();
    console.log(JSON.stringify({ closed, during, open, after: slot(), landings: hubLog().state().landings ?? {} }));`, { PATH: `${bin}:${env(home).PATH}` });
  assert.equal(r.closed.removed, true);
  assert.equal(r.closed.branch, "kept", "its branch holds what the PR hasn't merged yet");
  assert.equal(r.during.machine, null);
  assert.ok(r.during.closed, "marked closed while its PR is watched");
  assert.ok(r.open, "still there while the PR stays open");
  assert.equal(r.after, null, "out of State once it merged");
  assert.deepEqual(r.landings, {});
});
