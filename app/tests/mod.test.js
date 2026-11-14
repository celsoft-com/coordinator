// The mod's own logic under the fake Herdr: hubs, the setup check, repos and worktrees, run with real
// shells and git in each machine's scratch home.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, realpathSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fake, realExec } from "herdr";
import { scratch, makeRepo, makeHub, env, MOD, API, fakeHubApi, slotRecord, setHub, keepProfile, node } from "./helpers.js";
import { execFileSync, spawn } from "node:child_process";

const hub = await import(join(MOD, "hub.js"));
const machine = await import(join(MOD, "machine.js"));
const check = await import(join(MOD, "check.js"));
const slots = await import(join(MOD, "slots.js"));
const repoMod = await import(join(MOD, "repos.js"));
const install = await import(join(MOD, "install.js"));

beforeEach(() => {
  Object.assign(fake, { exec: null, runs: [], notes: [], shared: {}, knownAgents: null, spaces: [], agents: [] });
});

test("a machine becomes a hub, keeps its settings, and comes back as it was after being switched off", async (t) => {
  fake.homes = { a: scratch(t), b: scratch(t) };
  fake.machines = [{ name: "a", layout: "ready" }, { name: "b", layout: "ready" }];
  fake.appHome = join(MOD, "../..");
  assert.deepEqual((await hub.probeMachines()).map((m) => [m.machine, m.hub]), [["a", null], ["b", null]]);
  await hub.switchHub("a", true);
  await hub.writeHubSettings("a", { development: "~/Dev" });
  await assert.rejects(hub.writeHubSettings("b", { development: "x" }), /isn't the hub/);
  assert.deepEqual((await hub.probeMachines())[0].hub, { development: "~/Dev", throttle: true, machines: [] });
  await hub.writeHubSettings("a", { throttle: false });
  assert.deepEqual((await hub.probeMachines())[0].hub, { development: "~/Dev", throttle: false, machines: [] }, "one setting changed, the rest kept");
  await hub.switchHub("a", false);
  assert.equal((await hub.probeMachines())[0].hub, null);
  await hub.switchHub("a", true);
  assert.deepEqual((await hub.probeMachines())[0].hub, { development: "~/Dev", throttle: false, machines: [] });
});

test("commands run with the PATH the user's own shell sets", async (t) => {
  fake.homes = { m: scratch(t) };
  fake.exec = (cmd, args, opts) => (args.join(" ").includes("printenv PATH") ? { code: 0, stdout: "/bin/zsh\nnoise from .zshrc\n/opt/tools/bin:/usr/bin:/bin\n", stderr: "" } : realExec(cmd, args, opts));
  machine.forgetPath("m");
  const r = await machine.sh("m", 'printf "%s|%s" "$PATH" "$1"', ["two words"]);
  assert.match(r.stdout, /^(?:[^:|]*coord-test-hc-[^:|]*:)?\/opt\/tools\/bin:/, "the user's PATH first (after the tests' stand-in hc)");
  assert.match(r.stdout, /\|two words$/);
  assert.equal((await machine.userShell("m")).shell, "/bin/zsh");
});

// The check's answers, from what the machine reports.
async function checkWith(report, claude = null) {
  fake.exec = (cmd, args) => (args.join(" ").includes("printenv PATH") ? { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" } : { code: 0, stdout: Object.entries(report).map(([k, v]) => `${k}\t${v}`).join("\n"), stderr: "" });
  fake.knownAgents = async () => (claude === null ? [] : [{ key: "claude", installed: claude }]);
  machine.forgetPath("m");
  return check.checkMachine("m", "~/Development");
}
const READY = { os: "Darwin", shell: "zsh", brew: "yes", home: "/Users/u", node: "v22.1.0", git: "/usr/bin/git", claude: "/u/.local/bin/claude", hc: "/u/.local/bin/hc", gh: "ok", gh_user: "someone" };

test("a ready machine has nothing to fix and reports its GitHub account", async () => {
  const p = await checkWith(READY, true);
  assert.deepEqual(p.map((x) => x.id), []);
  assert.equal(p.github, "someone");
});

test("macOS without Homebrew: Homebrew is offered once, with its shellenv, then brew alone", async () => {
  const p = await checkWith({ ...READY, brew: "", node: "", gh: "" }, true);
  const node = p.find((x) => x.id === "node");
  const gh = p.find((x) => x.id === "gh");
  assert.match(node.cmd, /install\.sh.*brew shellenv.*brew install node/);
  assert.equal(gh.cmd, "brew install gh");
  assert.equal(gh.action, undefined, "installed, it gets the accounts by itself");
});

test("Linux and WSL: the package manager's own command, nvm for Node", async () => {
  const wsl = await checkWith({ ...READY, os: "Linux", brew: "", wsl: "yes", pm: "apt-get", node: "", git: "" }, true);
  assert.match(wsl.find((x) => x.id === "node").cmd, /nvm install 22/);
  assert.match(wsl.find((x) => x.id === "node").fix, /WSL packages/);
  assert.equal(wsl.find((x) => x.id === "git").cmd, "sudo apt-get install -y git");
  const arch = await checkWith({ ...READY, os: "Linux", brew: "", pm: "pacman", gh: "" }, true);
  assert.equal(arch.find((x) => x.id === "gh").cmd, "sudo pacman -S --noconfirm github-cli");
});

test("Claude is as Herdr sees it; installed but off PATH says how to put it on", async () => {
  assert.equal((await checkWith(READY, false)).find((x) => x.id === "claude")?.cmd, "curl -fsSL https://claude.ai/install.sh | bash");
  const off = await checkWith({ ...READY, claude: "", claude_at: "/Users/u/.local/bin/claude" }, null);
  assert.equal(off.find((x) => x.id === "claude").cmd, `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`);
});

test("gh signed out on a hub points to Settings, GitHub, no command", async () => {
  const gh = (await checkWith({ ...READY, gh: "nologin" }, true)).find((x) => x.id === "gh");
  assert.equal(gh.cmd, null);
  assert.equal(gh.action, "github");
});

test("a hub that isn't ready refuses work, naming what it lacks", async () => {
  await checkWith({ ...READY, node: "" }, true);
  await check.recheck("m", "~/Development");
  await assert.rejects(check.ready("m", "~/Development"), /isn't ready: Node isn't installed/);
});

test("a hub never checked is checked before work starts on it", async () => {
  fake.shared = {};
  await checkWith({ ...READY, git: "" }, true);
  fake.shared = {};
  await assert.rejects(check.ready("m", "~/Development"), /isn't ready: git isn't installed/);
  assert.ok(check.checksOf("m"));
});

test("repo names come from org/repo or GitHub URLs", () => {
  for (const [text, want] of [
    ["celsoft-com/pages", "celsoft-com/pages"],
    ["https://github.com/octocat/Hello-World", "octocat/Hello-World"],
    ["git@github.com:octocat/Hello-World.git", "octocat/Hello-World"],
    ["https://github.com/a/b/", "a/b"],
    ["nope", null],
    ["a/b/c", null],
  ])
    assert.equal(repoMod.repoName(text), want, text);
});

test("repos are listed from the development folder, empty before there is one", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  fake.exec = null;
  machine.forgetPath("m");
  assert.deepEqual((await repoMod.listRepos("m", "~/Development")).repos, []);
  makeRepo(home, "demo");
  const { base, repos } = await repoMod.listRepos("m", "~/Development");
  assert.equal(base, join(home, "Development/repos"));
  assert.deepEqual(repos, ["org/demo"]);
});

// A machine that runs agents and is also the hub's own computer (switched on in Settings, Hub, Machines).
// The mod reaches it as it reaches any hub: through its API, here the tests' stand-in, which runs each command as the
// hub does.
function agentHub(home) {
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fakeHubApi(fake);
  fake.shared["coordinator.settings"] = { ...(fake.shared["coordinator.settings"] ?? {}), hubs: [{ machine: "m", development: "~/Development", online: true }], api: { m: API("m") } };
  fake.coordCurrent = ["m"];
}

test("starting a slot makes its worktree on its machine, has the hub prepare it there, and opens its space with the agent", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  makeRepo(home, "demo");
  agentHub(home);
  writeFileSync(join(home, "Development/repos/org/demo/.env.secrets"), "TOKEN=abc\n");
  keepProfile(home, "all", { on_for: ["*"], reminders: [{ every: 10, text: "Be succinct." }] });
  fake.shared["coordinator.checks"] = { m: { problems: [], at: 0 } };
  machine.forgetPath("m");
  const { base } = await repoMod.listRepos("m", "~/Development");
  // coord's install runs on the machine too: give it the mod's files.
  fake.appHome = join(MOD, "../..");
  const ran = [];
  fake.exec = async (cmd, args, opts) => { ran.push([cmd, ...(args ?? [])].join(" ")); return realExec(cmd, args, opts); };
  try {
    assert.equal(await slots.startSlot("m", base, "org/demo", "t1", "m"), "started on m");
  } finally {
    fake.exec = null;
  }
  assert.ok(existsSync(join(home, ".herdr/worktrees/demo/t1/.git")));
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t1/launch.json"), "utf8"));
  assert.equal(statSync(join(home, ".local/state/coordinator/launch/demo/t1/launch.json")).mode & 0o777, 0o600);
  assert.deepEqual([launch.full, launch.secrets, launch.token.length], ["org/demo", "TOKEN=abc\n", 64], "the hub hands over what only it has");
  assert.ok(!ran.some((r) => r.includes(launch.token)), "the token is never on a command line");
  const [name, args] = fake.runs.at(-1);
  assert.equal(name, "space.new");
  assert.equal(args.folder, join(home, ".herdr/worktrees/demo/t1"));
  assert.equal(args.argv.join(" "), 'sh -c PATH="$HOME/.local/share/coordinator/bin:$PATH"; exec coord agent "$@" sh');
  const record = slotRecord(home, "demo@t1");
  assert.deepEqual(record.reminders, [{ every: 10, text: "Be succinct.", profiles: ["all"] }], "the hub keeps the reminders its profiles give, to send");
  // Its space closed, started again: the same worktree, its last conversation carried on.
  const { followHub } = await import(join(MOD, "hub-state.js"));
  fake.hubState = node(home, `const { hubLog } = await import(mod + "/hub-log.js"); console.log(JSON.stringify(hubLog().state()));`);
  fake.hubEvents = [];
  await followHub(() => {}, { forever: false, wait: async () => {} });
  fake.spaces = [];
  assert.equal(await slots.startSlot("m", base, "org/demo", "t1", "m"), "resumed on m");
  assert.deepEqual(fake.runs.at(-1)[1].argv.at(-1), "--resume");
});

test("an agent started with a first task begins with it, and the task is never on a command line", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  makeRepo(home, "demo");
  agentHub(home);
  fake.shared["coordinator.checks"] = { m: { problems: [], at: 0 } };
  machine.forgetPath("m");
  const { base } = await repoMod.listRepos("m", "~/Development");
  fake.appHome = join(MOD, "../..");
  const ran = [];
  fake.exec = async (cmd, args, opts) => { ran.push([cmd, ...(args ?? [])].join(" ")); return realExec(cmd, args, opts); };
  try {
    assert.equal(await slots.startSlot("m", base, "org/demo", "t3", "m", "Fix the login page."), "started on m");
  } finally {
    fake.exec = null;
  }
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t3/launch.json"), "utf8"));
  assert.equal(launch.first, "Your first task, from the user:\n\nFix the login page.");
  // As the hub's server runs it, with messages kept for the slot: the task first, then them, taken once handed over.
  const r = node(home, `const { runHere } = await import(mod + "/coord.js"); const taken = [];
    const out = await runHere(["slot", "prepare", "demo@t3", "--repo", "org/demo", "--on", "m", "--task"], { input: "Fix the login page.", methods: { peek: () => "Messages came for this slot while no agent was running here:\\n\\nAlso check the docs.", take: (p) => taken.push(p.slot) } });
    console.log(JSON.stringify({ code: out.code, err: out.stderr, taken }));`);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.taken, ["demo@t3"]);
  assert.match(JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t3/launch.json"), "utf8")).first, /^Your first task, from the user:\n\nFix the login page\.\n\nMessages came for this slot while no agent was running here:\n\nAlso check the docs\.$/);
  assert.ok(!ran.some((r) => r.includes("Fix the login page")), "the task goes as input, never an argument");
});

test("an agent started on an issue with no task begins with its issue; one carrying its conversation on isn't told it again, unless there's none to carry on", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  makeRepo(home, "demo");
  agentHub(home);
  execFileSync("node", [join(MOD, "hub-run.js"), "issue", "new", "t6", "Fix login", "--repos", "demo", "--body", "The login page hangs on submit."], { env: env(home) });
  fake.shared["coordinator.checks"] = { m: { problems: [], at: 0 } };
  machine.forgetPath("m");
  const { base } = await repoMod.listRepos("m", "~/Development");
  fake.appHome = join(MOD, "../..");
  assert.equal(await slots.startSlot("m", base, "org/demo", "t6", "m"), "started on m");
  const work = "Work on demo's part of the issue t6: Fix login.\n\nThe login page hangs on submit.";
  // Claude as the agent's start runs it, its arguments kept; --continue fails when told to (nothing to carry on).
  const log = join(home, "claude.log");
  writeFileSync(join(home, ".test-bin/claude"), `#!/usr/bin/env node
const fs = require("fs"), a = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + "\\n");
process.exit(a.includes("--continue") && fs.existsSync(${JSON.stringify(join(home, "none"))}) ? 1 : 0);
`);
  chmodSync(join(home, ".test-bin/claude"), 0o755);
  const agent = (...args) => {
    writeFileSync(log, "");
    execFileSync("node", [join(MOD, "coord.js"), "agent", ...args], { cwd: join(home, ".herdr/worktrees/demo/t6"), env: env(home) });
    return readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  };
  assert.equal(agent()[0].at(-1), work, "afresh: its issue first");
  assert.ok(!agent("--resume")[0].some((a) => a.includes("Work on demo's part")), "carrying on: not told again");
  writeFileSync(join(home, "none"), "");
  const runs = agent("--resume");
  assert.ok(runs[0].includes("--continue") && runs[1].at(-1) === work, "nothing to carry on: started afresh, with its issue");
  // With the user's first task, made into the issue's description: the issue named, the task given once.
  execFileSync("node", [join(MOD, "hub-run.js"), "issue", "new", "t8", "Speed up", "--repos", "demo", "--body", "Make it fast."], { env: env(home) });
  const r = node(home, `const { runHere } = await import(mod + "/coord.js");
    const out = await runHere(["slot", "prepare", "demo@t8", "--repo", "org/demo", "--on", "m", "--task"], { input: "Make it fast.", methods: { peek: () => "", take: () => {} } });
    console.log(JSON.stringify({ code: out.code, err: out.stderr }));`);
  assert.equal(r.code, 0, r.err);
  assert.equal(JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t8/launch.json"), "utf8")).work, "Work on demo's part of the issue t8: Speed up.");
});

test("Take it on: a Claude started by hand in a space opened at home carries its session on as the slot's agent, in its worktree, once the old one ends", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  makeRepo(home, "demo");
  agentHub(home);
  machine.forgetPath("m");
  execFileSync("node", [join(MOD, "hub-run.js"), "repos", "add", "org/demo"], { env: env(home) });
  const worktree = join(home, ".herdr/worktrees/demo/t5");
  execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "worktree", "add", "-q", "-b", "t5", worktree], { env: env(home) });
  // The hand-started Claude: a process under terminal t7's, with Claude's own record of its session.
  const old = spawn("sleep", ["30"]);
  t.after(() => old.kill());
  mkdirSync(join(home, ".claude/sessions"), { recursive: true });
  writeFileSync(join(home, ".claude/sessions", `${old.pid}.json`), JSON.stringify({ pid: old.pid, sessionId: "abc-123" }));
  writeFileSync(join(home, ".test-bin/hc"), `#!/bin/sh
case "$1" in
  get) [ "$2" = t7 ] && printf '{"address":"t7","pid":${process.pid}}' || exit 1 ;;
  *) printf '%s\\n' "$*" >> "${home}/hc.log" ;;
esac
`);
  chmodSync(join(home, ".test-bin/hc"), 0o755);
  fake.appHome = join(MOD, "../..");
  fake.bin = join(home, ".test-bin");
  t.after(() => (fake.bin = null));
  const space = { id: "sp1", machine: "m", folder: home };
  await slots.adopt(space, { repo: "demo", track: "t5" }, { address: "m/t7", tab: "tb1" }, "m");
  const [[opened, args], [closed, closing]] = fake.runs.slice(-2);
  assert.deepEqual([opened, args.space, args.folder, closed, closing.id], ["tab.new", "sp1", worktree, "tab.close", "tb1"], "opened in the slot's worktree, not the space's folder");
  assert.equal(JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t5/launch.json"), "utf8")).token.length, 64, "prepared as any start");
  // The tab's own command, run where Herdr runs it: Claude carries the session on, with the bus, only once the old one has ended.
  writeFileSync(join(home, ".test-bin/claude"), `#!/bin/sh\nprintf '%s\\n' "$*" > "${home}/claude.args"\n`);
  chmodSync(join(home, ".test-bin/claude"), 0o755);
  setTimeout(() => old.kill(), 600);
  const began = Date.now();
  const tab = new Promise((resolve) => spawn(args.argv[0], args.argv.slice(1), { cwd: args.folder, env: { ...env(home), PATH: `${join(home, ".local/share/coordinator/bin")}:${env(home).PATH}` }, stdio: "ignore" }).on("exit", resolve));
  assert.equal(await tab, 0);
  assert.ok(Date.now() - began >= 500, "waited for the old Claude to end");
  const ran = readFileSync(join(home, "claude.args"), "utf8");
  assert.match(ran, /^--resume abc-123 /);
  assert.match(ran, /--mcp-config /);
});

test("resuming a slot whose space was opened at home opens its agent's tab in the slot's worktree, where its start runs", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  makeRepo(home, "demo");
  agentHub(home);
  machine.forgetPath("m");
  execFileSync("node", [join(MOD, "hub-run.js"), "repos", "add", "org/demo"], { env: env(home) });
  const worktree = join(home, ".herdr/worktrees/demo/t6");
  execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "worktree", "add", "-q", "-b", "t6", worktree], { env: env(home) });
  fake.appHome = join(MOD, "../..");
  await slots.resume({ id: "sp2", machine: "m", folder: home }, { repo: "demo", track: "t6" }, "m");
  const [opened, args] = fake.runs.at(-1);
  assert.deepEqual([opened, args.space, args.folder], ["tab.new", "sp2", worktree]);
  writeFileSync(join(home, ".test-bin/claude"), `#!/bin/sh\nprintf '%s\\n' "$*" > "${home}/claude.args"\n`);
  chmodSync(join(home, ".test-bin/claude"), 0o755);
  const code = await new Promise((resolve) => spawn(args.argv[0], args.argv.slice(1), { cwd: args.folder, env: { ...env(home), PATH: `${join(home, ".local/share/coordinator/bin")}:${env(home).PATH}` }, stdio: "ignore" }).on("exit", resolve));
  assert.equal(code, 0, "coord agent started there");
  assert.match(readFileSync(join(home, "claude.args"), "utf8"), /^--continue .*--mcp-config /);
});

test("removing a slot says what would be lost (uncommitted, on no remote, not landed), closes its space, and deletes its worktree, keeping the branch", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  machine.forgetPath("m");
  makeRepo(home, "demo");
  const path = join(home, ".herdr/worktrees/demo/t1");
  execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "worktree", "add", "-q", "-b", "t1", path], { env: env(home) });
  execFileSync("sh", ["-c", "git commit -q --allow-empty -m local && echo x > new.txt"], { cwd: path, env: env(home) });
  assert.deepEqual(Object.values(await slots.slotState("m", path)).slice(0, 3), [1, 1, 1]);
  // Pushed under its own name, its commit is on a remote but still not landed on the default branch.
  execFileSync("git", ["push", "-q", "origin", "t1"], { cwd: path, env: env(home) });
  const state = await slots.slotState("m", path);
  assert.deepEqual([state.dirty, state.unpushed, state.unlanded], [1, 0, 1]);
  assert.equal(state.main, realpathSync(join(home, "Development/repos/org/demo")));
  await slots.removeSlot("m", { id: "sp9", folder: path }, state);
  assert.deepEqual(fake.runs.at(-1), ["space.close", { id: "sp9", confirmed: true }]);
  assert.ok(!existsSync(path));
  assert.match(execFileSync("git", ["-C", state.main, "branch", "--list", "t1"], { encoding: "utf8" }), /t1/);
  assert.deepEqual(await slots.slotState("m", path), { gone: true });
});

test("a new slot's branch starts from origin's latest default branch, not a checkout that's moved on locally", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  machine.forgetPath("m");
  const checkout = makeRepo(home, "demo");
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "local only"], { cwd: checkout, env: env(home) });
  const originMain = execFileSync("git", ["rev-parse", "origin/main"], { cwd: checkout, encoding: "utf8" }).trim();
  fake.shared["coordinator.checks"] = { m: { problems: [], at: 0 } };
  fake.appHome = join(MOD, "../..");
  agentHub(home);
  const { base } = await repoMod.listRepos("m", "~/Development");
  await slots.startSlot("m", base, "org/demo", "t2", "m");
  const slotHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: join(home, ".herdr/worktrees/demo/t2"), encoding: "utf8" }).trim();
  assert.equal(slotHead, originMain);
});

test("opening a document opens it live on the hub, newest or a version; pairing gets a code and opens the hub's page to type it", async (t) => {
  const home = scratch(t);
  const app = scratch(t);
  fake.homes = { m: home };
  fake.appHome = app;
  machine.forgetPath("m");
  execFileSync("sh", ["-c", `mkdir -p "${home}/.local/state/coordinator/hub" "${home}/site/css" && echo '<p>plan</p>' > "${home}/site/index.html" && echo 'p{}' > "${home}/site/css/a.css"`]);
  const coordJs = join(MOD, "hub-run.js");
  execFileSync("node", [coordJs, "issue", "new", "fix-login", "Fix login"], { env: env(home) });
  execFileSync("node", [coordJs, "doc", "publish", join(home, "site"), "--name", "plan", "--issue", "fix-login"], { env: env(home) });
  // The mod installs coord on the hub from its own folder: this checkout's.
  execFileSync("sh", ["-c", `mkdir -p "${app}/mods" && ln -s "${MOD}" "${app}/mods/coordinator"`]);
  const opened = [];
  fake.exec = (cmd, args, opts) => {
    if (cmd === "open" || cmd === "xdg-open") return opened.push(args[0]), { code: 0, stdout: "", stderr: "" };
    if (args.join(" ").includes("printenv")) return { code: 0, stdout: `/bin/sh\n${env(home).PATH}\n`, stderr: "" };
    return realExec(cmd, args, opts);
  };
  const hubIssues = await import(join(MOD, "hub-issues.js"));
  fakeHubApi(fake);
  fake.shared["coordinator.settings"] = { ...(fake.shared["coordinator.settings"] ?? {}), hubs: [{ machine: "m", development: "~/Development", online: true }], api: { m: API("m") } };
  const first = await hubIssues.openDoc("m", "fix-login", "plan");
  const url = first.url;
  assert.match(first.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/, "no browser paired yet: a code to type");
  assert.deepEqual(hubIssues.pairingNote(first), { title: "Pair this browser", body: `Click to copy ${first.code}, then paste it on the page that opened. It works once, for 10 minutes.`, level: "info", action: { name: "coordinator.copy-pairing" } });
  assert.equal(fake.shared["coordinator.pairing"], first.code, "kept for the click that copies it");
  writeFileSync(join(home, ".local/state/coordinator/hub/browsers.json"), JSON.stringify([{ sha256: "x", paired: "now" }]));
  const later = await hubIssues.openDoc("m", "fix-login", "plan", 1);
  const old = later.url;
  assert.equal(later.code, undefined, "a browser paired: no code");
  assert.equal(hubIssues.pairingNote(later), null);
  const paired = await hubIssues.pairBrowser("m");
  assert.equal(url, "http://m.hub.test/docs/fix-login/plan/", "live on the hub, never copied");
  assert.ok(old.endsWith("/docs/fix-login/plan/v1/"));
  assert.match(paired.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.deepEqual(opened, [url, old, url.replace("fix-login/plan/", "")], "the hub's pairing page opened to type it");
  assert.ok(!opened.some((o) => o.includes(paired.code) || o.includes(first.code)), "the code never in a link");
});

test("coord's shim finds node through the login shell when a bare terminal's PATH has none", () => {
  const { SHIM } = install;
  const dir = scratch();
  const node = join(dir, "nodebin");
  execFileSync("mkdir", ["-p", node, join(dir, "bin")]);
  execFileSync("ln", ["-s", process.execPath, join(node, "node")]);
  const login = join(dir, "loginsh");
  execFileSync("sh", ["-c", `printf '#!/bin/sh\\necho noise from rc files\\nPATH="${node}:$PATH" exec /bin/sh "$@"\\n' > ${login} && chmod +x ${login}`]);
  const shim = join(dir, "bin", "coord");
  execFileSync("sh", ["-c", `cat > ${shim} && chmod +x ${shim}`], { input: SHIM });
  execFileSync("sh", ["-c", `printf 'console.log("ran", process.argv[2])' > ${join(dir, "coord.js")}`]);
  const out = execFileSync(shim, ["hi"], { env: { PATH: "/usr/bin:/bin", SHELL: login, HOME: dir }, encoding: "utf8" });
  assert.equal(out.trim(), "ran hi");
});

test("Mod sync mirrors each mod and the layouts from the folder there, removes what's gone, and retires the old mod", async () => {
  const { Syncer, syncStatus } = await import(join(MOD, "sync.js"));
  const dev = scratch();
  const app = scratch();
  const put = (path, text) => execFileSync("sh", ["-c", `mkdir -p "$(dirname "$1")" && printf %s "$2" > "$1"`, "sh", join(dev, path), text]);
  put("app/mods/one/main.js", "export default 1;");
  put("app/mods/one/extra.svg", "<svg/>");
  put("app/layouts/main.json", "{}");
  execFileSync("mkdir", ["-p", join(app, "mods/mod-sync")]);
  Object.assign(fake, { appHome: app, homes: { dev }, layout: { id: "root", children: [{ id: "coordinator" }] } });
  const s = new Syncer();
  const st = await s.tick({ machine: "dev", folder: "~/app/mods" });
  assert.equal(st.error, null);
  assert.equal(readFileSync(join(app, "mods/one/main.js"), "utf8"), "export default 1;");
  assert.equal(readFileSync(join(app, "layouts/main.json"), "utf8"), "{}");
  assert.deepEqual(Object.keys(st.mods).sort(), ["=layouts", "one"]);
  assert.ok(!existsSync(join(app, "mods/mod-sync")));
  execFileSync("rm", [join(dev, "app/mods/one/extra.svg")]);
  await s.tick({ machine: "dev", folder: "~/app/mods" });
  assert.ok(!existsSync(join(app, "mods/one/extra.svg")));
  // The wrong folder (one above the mods) never wipes a mod: nothing listed is refused, and a mod missing whole is left.
  const wrong = await s.tick({ machine: "dev", folder: "~/app" });
  assert.ok(existsSync(join(app, "mods/one/main.js")), "a mod missing from the source whole is never removed");
  assert.equal(wrong.error, null);
  put("empty/.keep", "");
  assert.match((await s.tick({ machine: "dev", folder: "~/empty" })).error, /No mods/);
  assert.ok(existsSync(join(app, "mods/one/main.js")));
  // Across a reload, a new source starts fresh: what an old one synced is never taken as gone.
  await s.tick({ machine: "dev", folder: "~/app/mods" });
  const kept = JSON.parse(readFileSync(join(app, "coordinator/sync-sums.json"), "utf8"));
  assert.equal(kept.from, "dev:~/app/mods");
  const bad = await new Syncer().tick({ machine: "dev", folder: "~/nowhere" });
  assert.match(bad.error, /no folder/);
  assert.equal(syncStatus().from, "dev:~/nowhere");
});

test("the trust check sees Herdr's worktrees folder untrusted, and Trust it trusts it, keeping the rest of Claude's settings", () => {
  const home = scratch();
  execFileSync("sh", ["-c", `printf '%s' '{"theme":"dark","projects":{"/x":{"hasTrustDialogAccepted":true}}}' > "$HOME/.claude.json"`], { env: { ...process.env, HOME: home } });
  const probe = () => execFileSync(process.execPath, ["-e", check.TRUSTED], { env: { ...process.env, HOME: home }, encoding: "utf8" }).trim();
  assert.equal(probe(), "no");
  execFileSync("sh", ["-c", check.TRUST], { env: { ...process.env, HOME: home } });
  assert.equal(probe(), "yes");
  const j = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
  assert.equal(j.theme, "dark");
  assert.ok(j.projects["/x"].hasTrustDialogAccepted);
});

test("an untrusted worktrees folder is a warning with Trust it; a trusted one says nothing", async () => {
  const p = (await checkWith({ ...READY, trust: "no" }, true)).find((x) => x.id === "trust");
  assert.equal(p.level, "warn");
  assert.equal(p.action, "trust");
  assert.ok(!(await checkWith({ ...READY, trust: "yes" }, true)).some((x) => x.id === "trust"));
});

test("GitHub on the mod: the hub's accounts and how giving them to its machines went, from the hub's State; gh's sign-in there, its code at once, then the new account given to the machines", async () => {
  const { startSignIn, checkSignIn, githubStatus } = await import(join(MOD, "github.js"));
  const { followHub } = await import(join(MOD, "hub-state.js"));
  const calls = [];
  // A hub of its own name, so its copy of State is this test's alone.
  fake.shared = { "coordinator.settings": { hubs: [{ machine: "gh-hub", online: true }] } };
  fake.appHome = scratch();
  execFileSync("ln", ["-s", join(MOD, ".."), join(fake.appHome, "mods")]);
  fake.coordCurrent = ["mini"];
  const state = { seq: 7, github: { accounts: [{ login: "alice", fp: "a", active: true }, { login: "broken", fp: null, active: false }], orgs: {} }, given: { box: { at: "x", error: null, accounts: { alice: { state: "ok" } } } } };
  await followHub(() => {}, { forever: false, wait: async () => {}, get: async (_m, path) => (path === "/state" ? { seq: 7, state } : { events: [] }) });
  // Commands to the hub go through Herdr here (no API), where the test answers them.
  fake.shared = { "coordinator.settings": { hubs: [] } };
  let signing = "waiting";
  fake.exec = async (cmd, args) => {
    const a = (args ?? []).join(" ");
    calls.push(a);
    if (a.includes("github sign-in-status")) return { code: 0, stdout: JSON.stringify({ state: signing, login: "alice-work" }), stderr: "" };
    if (a.includes("github sign-in")) return { code: 0, stdout: JSON.stringify({ code: "AB12-CD34", url: "https://github.com/login/device" }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const hubs = [{ machine: "mini", online: true }];
  const st = githubStatus();
  assert.deepEqual(st.accounts, [{ login: "alice", fp: "a" }], "an account without a token isn't listed");
  assert.deepEqual(st.machines.box.accounts, { alice: { state: "ok" } });
  assert.ok(!calls.some((c) => c.includes("github accounts") || c.includes("github given")), "never asked of the hub: State has them");
  assert.ok(!calls.some((c) => c.includes("receive")), "the mod never sends an account: the hub gives them");
  assert.equal((await startSignIn("mini")).code, "AB12-CD34");
  assert.deepEqual(githubStatus().signIn, { machine: "mini", state: "waiting", code: "AB12-CD34" });
  assert.equal((await checkSignIn("mini", hubs)).state, "waiting");
  signing = "done";
  await checkSignIn("mini", hubs);
  assert.ok(calls.some((c) => c.includes("github give")), "the new account given to the machines at once");
  assert.equal(githubStatus().signIn, null);
  await startSignIn("mini");
  fake.exec = async (cmd, args) => ((args ?? []).join(" ").includes("sign-in-status") ? { code: 0, stdout: JSON.stringify({ state: "failed", error: "access denied" }), stderr: "" } : { code: 0, stdout: "{}", stderr: "" });
  await assert.rejects(checkSignIn("mini", []), /access denied/);
  fake.exec = null;
});

test("the mod reaches the hub through its API: a token got through Herdr when it has none, kept on this computer, and a new one when the hub refuses it", async () => {
  const { coord } = await import(join(MOD, "install.js"));
  const real = globalThis.fetch;
  const runs = [];
  let tokens = 0;
  fake.shared = { "coordinator.settings": { hubs: [{ machine: "hub", development: "~/Development", online: true }] } };
  // An app folder with this mod in it, so coord's files can be installed from it.
  fake.appHome = scratch();
  execFileSync("ln", ["-s", join(MOD, ".."), join(fake.appHome, "mods")]);
  fake.exec = async (cmd, args, opts) => {
    const a = (args ?? []).join(" ");
    runs.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.endsWith(" hub token")) return { code: 0, stdout: JSON.stringify({ url: "http://hub:7787", token: `tok${++tokens}` }), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push([url, init.headers.authorization]);
    if (init.headers.authorization === "Bearer tok1" && seen.length > 1) return { ok: false, status: 401, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ code: 0, stdout: `ran ${JSON.parse(init.body).args.join(" ")}`, stderr: "" }) };
  };
  try {
    assert.equal((await coord("hub", ["issue", "ls"])).stdout, "ran issue ls");
    assert.deepEqual(fake.shared["coordinator.settings"].api.hub, { url: "http://hub:7787", token: "tok1" }, "kept on this computer");
    assert.deepEqual(seen[0], ["http://hub:7787/coord", "Bearer tok1"]);
    assert.equal((await coord("hub", ["issue", "ls"])).stdout, "ran issue ls", "a refused token is replaced, once");
    assert.equal(fake.shared["coordinator.settings"].api.hub.token, "tok2");
    assert.ok(!runs.some((r) => r.endsWith(" issue ls")), "hub commands never go through Herdr");
  } finally {
    globalThis.fetch = real;
    fake.exec = null;
  }
});

test("the first call to a hub after the mod loads puts this mod's coord there before it, so a new command never meets an older coord", async () => {
  const { coord } = await import(join(MOD, "install.js"));
  const real = globalThis.fetch;
  const order = [];
  fake.shared = { "coordinator.settings": { hubs: [{ machine: "fresh", development: "~/Development", online: true }], api: { fresh: { url: "http://fresh:7787", token: "t" } } } };
  fake.appHome = scratch();
  execFileSync("ln", ["-s", join(MOD, ".."), join(fake.appHome, "mods")]);
  fake.exec = async (cmd, args) => {
    const a = (args ?? []).join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("mkdir -p") && a.includes("coordinator/repo-list.js")) order.push("write repo-list.js");
    if (a.includes("cmp -s")) return { code: a.includes("mkdir -p") ? 0 : 1, stdout: "", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  globalThis.fetch = async (_url, init) => {
    order.push(`api ${JSON.parse(init.body).args.join(" ")}`);
    return { ok: true, status: 200, json: async () => ({ code: 0, stdout: "", stderr: "" }) };
  };
  try {
    await coord("fresh", ["repos"]);
    await coord("fresh", ["repos"]);
    assert.deepEqual(order, ["write repo-list.js", "api repos", "api repos"], "once per load, before the first call");
  } finally {
    globalThis.fetch = real;
    fake.exec = null;
  }
});

test("following the hub's State first puts this mod's coord there, so the hub never serves the mod from older code", async () => {
  const { hubGet } = await import(join(MOD, "install.js"));
  const real = globalThis.fetch;
  const order = [];
  fake.shared = { "coordinator.settings": { hubs: [{ machine: "follows", development: "~/Development", online: true }], api: { follows: { url: "http://follows:7787", token: "t" } } } };
  fake.appHome = scratch();
  execFileSync("ln", ["-s", join(MOD, ".."), join(fake.appHome, "mods")]);
  fake.exec = async (cmd, args) => {
    const a = (args ?? []).join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.includes("mkdir -p") && a.includes("coordinator/derive.js")) order.push("write derive.js");
    if (a.includes("cmp -s")) return { code: a.includes("mkdir -p") ? 0 : 1, stdout: "", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  globalThis.fetch = async (url) => {
    order.push(`get ${new URL(url).pathname}`);
    return { ok: true, status: 200, json: async () => ({ seq: 0, state: {} }) };
  };
  try {
    await hubGet("follows", "/state");
    await hubGet("follows", "/state");
    assert.deepEqual(order, ["write derive.js", "get /state", "get /state"], "once per load, before the first");
  } finally {
    globalThis.fetch = real;
    fake.exec = null;
  }
});

test("a hub whose server isn't answering is waited for: coord's status run there through Herdr starts it, then the call goes through", async () => {
  const { coord } = await import(join(MOD, "install.js"));
  const real = globalThis.fetch;
  const order = [];
  fake.shared = { "coordinator.settings": { hubs: [{ machine: "down", development: "~/Development", online: true }], api: { down: { url: "http://down:7787", token: "t" } } } };
  fake.coordCurrent = ["down"];
  fake.appHome = scratch();
  execFileSync("ln", ["-s", join(MOD, ".."), join(fake.appHome, "mods")]);
  let up = false;
  fake.exec = async (cmd, args) => {
    const a = (args ?? []).join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.endsWith(" status")) { order.push("status through Herdr"); up = true; }
    return { code: 0, stdout: "", stderr: "" };
  };
  globalThis.fetch = async (_url, init) => {
    order.push(`api ${up ? "up" : "down"}`);
    if (!up) throw new Error("connection refused");
    return { ok: true, status: 200, json: async () => ({ code: 0, stdout: "fine", stderr: "" }) };
  };
  try {
    assert.equal((await coord("down", ["repos"])).stdout, "fine");
    assert.deepEqual(order, ["api down", "status through Herdr", "api up"]);
  } finally {
    globalThis.fetch = real;
    fake.exec = null;
    fake.coordCurrent = [];
  }
});

test("machines the user switched on are brought under the hub: the hub's key added there, its host keys given to the hub; one switched off is released", async () => {
  const { bringUnder, release } = await import(join(MOD, "hub-machines.js"));
  const real = globalThis.fetch;
  fake.machines = [{ name: null, layout: "ready" }, { name: "hub", layout: "ready" }, { name: "box", layout: "ready" }, { name: "far", layout: "connecting" }, { name: "wsl", layout: "ready" }, { name: "old", layout: "ready" }, { name: "media", layout: "ready" }];
  fake.shared = { "coordinator.settings": { hubs: [{ machine: "hub", development: "~/Development", online: true }], api: { hub: API("hub") } } };
  fake.hc = async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "hub", target: "u@hub" }, { name: "box", target: "u@box" }, { name: "wsl", target: "wsl", via: "wsl.exe -e sh -c" }, { name: "old", target: "u@old" }] }), stderr: "" });
  const onBox = [];
  fake.exec = async (cmd, args, opts) => {
    const a = (args ?? []).join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (opts?.on) onBox.push([opts.on, a]);
    if (a.includes("ssh_host_")) return { code: 0, stdout: "ssh-ed25519 AAAAhost root@box\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const { args, input } = JSON.parse(init.body);
    calls.push([args.join(" "), input]);
    const out =
      args[0] === "hub" ? { key: "ssh-ed25519 AAAAhub coordinator-hub@hub" }
      : args[1] === "ls" ? { machines: [{ name: "old", target: "u@old" }] }
      : args[1] === "add" ? { name: args[2], added: true, changed: ["coord.js"] }
      : args[1] === "rm" ? { name: args[2], removed: true }
      : { box: { changed: ["coord.js"] }, old: { changed: [] } };
    return { ok: true, status: 200, json: async () => ({ code: 0, stdout: JSON.stringify(out), stderr: "" }) };
  };
  try {
    assert.deepEqual(await bringUnder("hub", []), {}, "none switched on: nothing touched");
    assert.deepEqual(calls, []);
    const r = await bringUnder("hub", ["box", "far", "wsl", "old"]);
    assert.deepEqual(Object.keys(r).sort(), ["box", "old", "wsl"]);
    assert.deepEqual(r.box, { name: "box", added: true, changed: ["coord.js"] });
    assert.deepEqual(r.old, { changed: [] }, "already under the hub: only kept current");
    assert.match(r.wsl.error, /through a command/);
    assert.ok(onBox.some(([m, a]) => m === "box" && a.includes("authorized_keys") && a.includes("ssh-ed25519 AAAAhub coordinator-hub@hub")), "the hub's key added on the machine");
    assert.ok(!onBox.some(([m]) => m === "hub" || m === "far" || m === "media"), "the hub, machines out of reach, and machines not switched on are left alone");
    assert.deepEqual(calls.find(([c]) => c.startsWith("machine add")), ["machine add box u@box", "ssh-ed25519 AAAAhost root@box\n"]);
    onBox.length = 0;
    await release("hub", "box");
    assert.ok(calls.some(([c]) => c === "machine rm box --json"), "the hub forgets it");
    assert.ok(onBox.some(([m, a]) => m === "box" && a.includes("grep -vxF") && a.includes("ssh-ed25519 AAAAhub coordinator-hub@hub")), "its key line removed there");
  } finally {
    globalThis.fetch = real;
    fake.exec = null;
    fake.hc = null;
    fake.machines = [{ name: null, layout: "ready" }];
  }
});

test("a start's machine: one of those agents run on, preset to the last picked, else the first; none switched on, none", () => {
  assert.equal(slots.presetMachine({ machines: ["box", "far"], last_machine: "far" }), "far");
  assert.equal(slots.presetMachine({ machines: ["box", "far"], last_machine: "gone" }), "box", "a last pick switched off since isn't preset");
  assert.equal(slots.presetMachine({ machines: [] }), null);
});

test("a start asks the throttle of the machine it's going to", async () => {
  const { admit } = await import(join(MOD, "hub-throttle.js"));
  fakeHubApi(fake);
  const calls = [];
  fake.shared["coordinator.settings"] = { hub: "mini", hubs: [{ machine: "mini" }], api: { mini: API("mini") } };
  fake.exec = async (cmd, args) => {
    calls.push((args ?? []).join(" "));
    return { code: 0, stdout: JSON.stringify({ held: true, level: "soft" }), stderr: "" };
  };
  const r = await admit("mini", { slot: "fix", issue: "fix", repos: ["api"], on: "box" });
  assert.equal(r.held, true);
  assert.ok(calls.some((c) => c.includes("throttle admit fix --issue fix --repos api --on box")), calls.join("\n"));
  fake.exec = null;
});

test("the mod's copy of State: loaded once, kept current from the hub's Events, behind but kept while the hub can't answer, and caught up after", async (t) => {
  const hs = await import(join(MOD, "hub-state.js"));
  const { apply, empty } = await import(join(MOD, "state.js"));
  fake.appHome = scratch(t);
  fake.shared["coordinator.settings"] = { hubs: [{ machine: "mini", online: true }] };
  let hubSide = empty();
  const log = [];
  const append = (e) => {
    const ev = { at: "t", ...e, seq: hubSide.seq + 1 };
    hubSide = apply(hubSide, ev);
    log.push(ev);
  };
  append({ type: "repos.set", repos: ["org/api", "org/web", "org/db", "org/x"] });
  append({ type: "message.seen", slot: "api@fix", at: "1" });
  let down = false;
  let gone = false;
  const asked = [];
  const get = async (_m, path) => {
    asked.push(path);
    if (down) throw new Error("out of reach");
    if (path === "/state") return { seq: hubSide.seq, state: hubSide };
    const after = Number(path.split("=")[1]);
    return { events: gone ? null : log.filter((e) => e.seq > after) };
  };
  let changes = 0;
  const step = () => hs.followHub(() => changes++, { get, wait: async () => {}, forever: false });
  await step();
  assert.deepEqual(hs.hubState().seen, { "api@fix": "1" }, "loaded");
  assert.deepEqual(asked, ["/state", "/events?after=2"]);
  append({ type: "message.seen", slot: "web@fix", at: "2" });
  await step();
  assert.equal(hs.hubState().seen["web@fix"], "2", "an Event applied");
  assert.ok(!asked.slice(2).includes("/state"), "never asked for State again while current");
  down = true;
  await step();
  assert.deepEqual([hs.hubStatus().behind, hs.hubState().seen["web@fix"]], [true, "2"], "the hub away: behind, still drawing what it has");
  down = false;
  append({ type: "message.seen", slot: "db@fix", at: "3" });
  await step();
  assert.deepEqual([hs.hubStatus().behind, hs.hubState().seen["db@fix"]], [false, "3"], "caught up");
  gone = true;
  append({ type: "message.seen", slot: "x@fix", at: "4" });
  await step();
  await step();
  gone = false;
  assert.equal(hs.hubState().seen["x@fix"], "4", "Events gone from the log: State loaded again");
  assert.ok(changes >= 4);
});

test("worktrees with no space: found on the machines, taken on as a slot (moved into place, its issue made, its space opened), or deleted with what it would lose said first", async (t) => {
  // Its real path, as git reports it (the system's temp folder is behind a link on macOS).
  const home = realpathSync(scratch(t));
  fake.homes = { m: home };
  const checkout = makeRepo(home, "demo");
  agentHub(home);
  fake.appHome = join(MOD, "../..");
  machine.forgetPath("m");
  const wt = await import(join(MOD, "worktrees.js"));
  const git = (args, cwd = checkout) => execFileSync("git", args, { cwd, env: env(home), encoding: "utf8" });
  git(["worktree", "add", "-q", "-b", "spike", join(home, "elsewhere/spike")]);
  git(["worktree", "add", "-q", "-b", "open-one", join(home, ".herdr/worktrees/demo/open-one")]);
  git(["worktree", "add", "-q", "-b", "Bad_Name", join(home, "elsewhere/bad")]);
  git(["worktree", "add", "-q", "--detach", join(home, "elsewhere/detached")]);
  fake.spaces = [{ id: "sp-open", machine: "m", folder: join(home, ".herdr/worktrees/demo/open-one") }];
  fake.exec = null;
  const hub = { machine: "hub", machines: ["m"], development: "~/Development" };
  await wt.readWorktrees(hub);
  const loose = wt.looseWorktrees(hub, ["org/demo"]);
  assert.deepEqual(loose.map((w) => [w.repo, w.path.replace(home, "~"), w.branch]).sort(), [["org/demo", "~/elsewhere/bad", "Bad_Name"], ["org/demo", "~/elsewhere/detached", null], ["org/demo", "~/elsewhere/spike", "spike"]], "every worktree but the main checkout and one open as a space");
  assert.deepEqual(wt.looseWorktrees(hub, ["org/other"]), [], "only the hub's repos");
  assert.deepEqual(wt.looseWorktrees({ ...hub, machines: [] }, ["org/demo"]), [], "a machine switched off takes its worktrees with it");
  assert.match(wt.takeOnRefusal(loose.find((w) => !w.branch)), /no branch checked out/);
  assert.match(wt.takeOnRefusal(loose.find((w) => w.branch === "Bad_Name")), /Its branch Bad_Name can't be a track/);
  fake.runs = [];
  const spike = loose.find((w) => w.branch === "spike");
  assert.equal(await wt.takeOn("m", spike, {}), "demo@spike");
  assert.ok(existsSync(join(home, ".herdr/worktrees/demo/spike/.git")) && !existsSync(join(home, "elsewhere/spike")), "moved into the slot's place");
  assert.deepEqual(fake.runs.at(-1), ["space.new", { folder: join(home, ".herdr/worktrees/demo/spike"), machine: "m" }], "its space, with no agent");
  assert.deepEqual(JSON.parse(execFileSync("node", [join(MOD, "hub-run.js"), "issue", "spike", "--json"], { env: env(home), encoding: "utf8" })).repos, ["demo"], "its issue, made for the track");
  const bad = loose.find((w) => w.branch === "Bad_Name");
  writeFileSync(join(bad.path, "notes.txt"), "unsaved");
  const state = await wt.worktreeState(bad);
  assert.deepEqual([state.dirty, state.unpushed], [1, 0]);
  await wt.deleteWorktree(bad, state);
  assert.ok(!existsSync(bad.path), "the worktree gone");
  assert.equal(git(["branch", "--list", "Bad_Name"]).trim(), "", "and its branch");
  // Removed when its machine is switched off: its branch kept in the repo there; found by ~, as a slot's is.
  git(["worktree", "add", "-q", "-b", "keep-me", join(home, ".herdr/worktrees/demo/keep-me")]);
  const kept = await wt.worktreeState({ machine: "m", path: "~/.herdr/worktrees/demo/keep-me" });
  assert.equal(kept.path, join(home, ".herdr/worktrees/demo/keep-me"));
  await wt.deleteWorktree({ machine: "m", path: "~/.herdr/worktrees/demo/keep-me" }, kept, { branch: false });
  assert.ok(!existsSync(kept.path) && git(["branch", "--list", "keep-me"]).trim(), "the worktree gone, its branch kept");
  assert.deepEqual(await wt.whatIs("m", checkout), { machine: "m", repo: "org/demo", path: checkout, branch: "main", main: true }, "a main checkout says so");
  assert.equal((await wt.whatIs("m", join(home, ".herdr/worktrees/demo/spike"))).branch, "spike");
  assert.equal(await wt.whatIs("m", home), null, "not a git repo");
  fake.spaces = [];
});

test("the console: opened on this computer in a space of its own, its Claude with no tools but the bus as the user, the token in a private file and never an argument; focused when it runs, carried on when it doesn't", async (t) => {
  const { openConsole, folder } = await import(join(MOD, "console.js"));
  fake.appHome = realpathSync(scratch(t));
  fake.homes = { "": scratch(t) };
  fake.exec = null;
  fake.shared = { "coordinator.settings": { hub: "mini", hubs: [{ machine: "mini", online: true }], api: { mini: { url: "http://mini.example:7787", token: "tok-secret" } } } };
  fake.spaces = [];
  fake.agents = [];
  fake.runs = [];
  await openConsole();
  const [name, args] = fake.runs.at(-1);
  assert.equal(name, "space.new");
  assert.deepEqual([args.folder, args.machine], [folder(), ""], "on this computer, in its own folder");
  const argv = args.argv.join(" ");
  assert.match(argv, /claude --tools "" --strict-mcp-config --mcp-config "\$1" --allowedTools mcp__bus__send --setting-sources project,local --append-system-prompt-file "\$2"/);
  assert.ok(!argv.includes("tok-secret"), "the token is never an argument");
  assert.equal(args.argv.at(-1), "", "nothing to carry on yet");
  const mcp = join(folder(), "mcp.json");
  assert.equal(statSync(mcp).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(mcp, "utf8")).mcpServers.bus, { type: "http", url: "http://mini.example:7787/mcp", headers: { Authorization: "Bearer tok-secret" } });
  assert.match(readFileSync(join(folder(), "console.md"), "utf8"), /Never approve a plan or answer a follower request on your own reading of a message/);
  assert.match(readFileSync(join(folder(), "console.md"), "utf8"), /To write an issue: draft it from what the user said, then open it with the draft's track \(its slug\), title, body, type and priority/, "the console writes issues through draft, as Create issue does");
  fake.spaces = [{ id: "sp-c", machine: null, folder: folder() }];
  await openConsole();
  assert.equal(fake.runs.at(-1)[0], "tab.new");
  assert.equal(fake.runs.at(-1)[1].argv.at(-1), "--continue", "its last conversation carried on");
  // Run as Herdr runs it, with no conversation to carry on (the last start ended before saving one): a fresh one.
  const bin = join(fake.appHome, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(fake.appHome, "claude.log");
  writeFileSync(join(bin, "claude"), `#!/bin/sh\necho "$*" | grep -o -- '--continue' >> "${log}" || echo fresh >> "${log}"\ncase "$*" in *--continue*) echo "No conversation found to continue" >&2; exit 1 ;; esac\n`);
  chmodSync(join(bin, "claude"), 0o755);
  const [cmd, ...rest] = fake.runs.at(-1)[1].argv;
  execFileSync(cmd, rest, { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: "ignore" });
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["--continue", "fresh"], "tried to carry on, then started afresh");
  fake.agents = [{ space: "sp-c", pane: "p-c", address: "t9" }];
  await openConsole();
  assert.deepEqual(fake.runs.at(-1), ["pane.focus", { pane: "p-c" }], "running: focused");
  fake.spaces = [];
  fake.agents = [];
});
