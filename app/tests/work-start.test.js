// The hub's machine work for slots (starting a slot's agent), as the mod asks for it: each action goes from the mod
// through the hub's API to the hub, which does it on the slot's machine with real git in scratch homes and opens or
// closes the slot's space in the user's Herdr through herdr-core (a stand-in that keeps its terminals), by the
// labels the Herdr app places terminals by. The mod itself opens and closes nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fake, realExec } from "herdr";
import { makeRepo, env, MOD, slotRecord, setHub, keepProfile, agentTerminals, node, placeOn } from "./helpers.js";
import { resetFake, slots, hubRun, AGENT, workHub, wakeWhileHerdrRuns } from "./work-helpers.js";

beforeEach(resetFake);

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
  writeFileSync(join(claudeBin, "claude"), `#!/bin/sh\nprintf '%s\\n' "$*" > "${home}/claude.args"\nprintf '%s' "$PATH" > "${home}/claude.path"\n`);
  chmodSync(join(claudeBin, "claude"), 0o755);
  const r = await wakeWhileHerdrRuns(t, home, [claudeBin]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /started on m/);
  assert.equal(r.tab.code, 0, r.tab.out);
  assert.match(r.tab.args, /Please look at the login page/, "the message is its first task");
  // Its Step from the default Runbook for issues, added as it takes the issue on, kept for it first.
  assert.deepEqual(r.calls.map(([k]) => k), ["send", "admit", "peek", "take"], "the message taken only once its agent is up");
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
  assert.deepEqual(told.map(([to]) => to), ["demo@t1", "user", "web@t1"], "its Step kept for it as it took the issue on; then the user and the sender, each once");
  assert.match(told[0][1], /^Your current Step, change\/read:/);
  assert.match(told[1][1], /^Couldn't start demo@t1 for the message kept for it: demo@t1 didn't start on m: Couldn't run claude/);
  assert.match(told[2][1], /Your message stays kept for its next start\.$/);
  // The next start clears it.
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); const { prepare } = await import(mod + "/worker/start.js");
    await prepare({ slot: "demo@t1", full: "org/demo", on: "m" }); console.log(JSON.stringify(hubLog().state().slots["demo@t1"].failed));`);
  assert.equal(slotRecord(home, "demo@t1").failed, null);
  assert.equal(JSON.parse(hubRun(home, "issue", "demo#t1", "--json")).slots.find((x) => x.repo === "demo").status, "stopped");
});

test("starting an issue: the hub makes the slot's worktree, prepares it, and opens its space in Herdr by its labels; the mod opens nothing", async (t) => {
  const home = workHub(t);
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "secrets", "set", "demo"], { cwd: home, env: env(home), input: JSON.stringify({ TOKEN: "tok-s3cret" }) });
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
  assert.deepEqual([launch.full, launch.token.length], ["org/demo", 64], "the hub hands over what only it has");
  assert.ok(!readFileSync(launchFile, "utf8").includes("tok-s3cret"), "the launch file holds no secret");
  assert.equal(existsSync(join(home, ".local/state/coordinator/secrets")), false, "no secrets given to the slot's machine");
  assert.ok(![...sent, readFileSync(join(home, "hc.log"), "utf8")].some((r) => r.includes(launch.token)), "the token is never on a command line");
  const [term] = agentTerminals(home);
  assert.equal(term.cwd, worktree);
  assert.equal(term.argv.join(" "), AGENT);
  assert.match(term.labels["herdr.space"], /^sp[0-9a-f]{32}$/);
  assert.match(term.labels["herdr.tab"], /^tb[0-9a-f]{32}$/);
  assert.equal(term.labels["coord.slot"], "demo@t1");
  assert.deepEqual(fake.runs, [], "the mod opens no space");
  assert.deepEqual(slotRecord(home, "demo@t1").reminders, [{ every: 10, text: "Be succinct.", profiles: ["all"] }]);
  // Its agent gone but its space still open: started again in that same tab, carrying its conversation on.
  assert.equal(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), "demo@t1: resumed");
  const again = agentTerminals(home)[1];
  assert.equal(again.labels["herdr.space"], term.labels["herdr.space"]);
  assert.equal(again.labels["herdr.tab"], term.labels["herdr.tab"]);
  assert.equal(again.argv.at(-1), "--resume");
  // Its agent running: nothing more.
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  kept.terminals.find((x) => x.address === again.address).status = "working";
  writeFileSync(file, JSON.stringify(kept));
  assert.equal(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), "demo@t1: running");
  assert.equal(agentTerminals(home).length, 2);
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
  const [term] = agentTerminals(home);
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
  assert.ok(agentTerminals(home).some((x) => x.cwd === join(home, ".herdr/worktrees/demo/spike")), "its agent started in it");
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

test("a group's + whose start is refused before reaching its machine leaves no slot, so the same + again makes exactly one, at the branch's own address", (t) => {
  const home = workHub(t);
  // Switched on in Settings, but not in the hub's herdr-core, as mediaserver was.
  setHub(home, { machines: ["m", "gone"] });
  hubRun(home, "group", "new", "Streaming");
  const run = (args) => node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const out = await runHere(${JSON.stringify(args)}, { methods: { admit: () => ({ held: false }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify(out));`);
  const slotsOnBranch = () => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js");
    console.log(JSON.stringify(Object.entries(hubLog().state().slots ?? {}).filter(([, r]) => r?.branch === "media").map(([k]) => k)));`);
  let r = run(["slot", "new", "demo", "--group", "Streaming", "--branch", "media", "--on", "gone"]);
  assert.notEqual(r.code, 0);
  assert.match(r.stderr, /gone isn't one of the hub's machines/);
  assert.deepEqual(slotsOnBranch(), [], "the slot it placed is taken back out");
  assert.deepEqual(JSON.parse(hubRun(home, "group", "streaming", "--json")).slots, [], "and out of the group");
  r = run(["slot", "new", "demo", "--group", "Streaming", "--branch", "media", "--on", "m"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).said, /^demo@media: started on m/, "not demo@media-2");
  assert.deepEqual(slotsOnBranch(), ["demo@media"], "exactly one slot");
  assert.deepEqual(JSON.parse(hubRun(home, "group", "streaming", "--json")).slots.map((x) => x.slot), ["demo@media"]);
});

test("an issue names no group: two slots in two groups start it and both run, each listed with its group, and it closes once both have landed", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  assert.equal(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m", group: "alpha" }), "demo@t1: started on m, a new slot in the group alpha");
  assert.equal(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m", group: "beta" }), "demo@t1-2: started on m, a new slot in the group beta");
  // Both run, each in a worktree of its own on a branch of its own.
  assert.deepEqual(agentTerminals(home).map((x) => x.labels["coord.slot"]).sort(), ["demo@t1", "demo@t1-2"]);
  assert.deepEqual([slotRecord(home, "demo@t1").branch, slotRecord(home, "demo@t1-2").branch], ["t1", "t1-2"]);
  const issue = () => JSON.parse(hubRun(home, "issue", "demo#t1", "--json"));
  let i = issue();
  assert.deepEqual(i.slots.map((x) => [x.slot, x.group, x.status]), [["demo@t1", "alpha", "stopped"], ["demo@t1-2", "beta", "stopped"]]);
  assert.ok(!("group" in i) && !("lead" in i) && !("owner" in i), "an issue names no group, lead or owner of its own");
  assert.equal(i.state, "held");
  // Started again in alpha: alpha's own slot on it, never a new one.
  assert.equal(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m", group: "alpha" }), "demo@t1: resumed");
  const landOne = (slot) => {
    const cwd = join(home, ".herdr/worktrees/demo", slot.split("@")[1]);
    execFileSync("git", ["fetch", "-q", "origin"], { cwd, env: env(home) });
    execFileSync("git", ["rebase", "-q", "origin/main"], { cwd, env: env(home) });
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", `Work of ${slot}`], { cwd, env: env(home) });
    const as = { cwd: home, env: { ...env(home), COORD_AS_SLOT: slot }, encoding: "utf8" };
    const landed = JSON.parse(execFileSync("node", [join(MOD, "hub/hub-run.js"), "land", "--summary", "Fixes it", "--json"], as));
    // Then settled on its issue, as the landed Runbook's settle Step does.
    return { ...landed, issue: execFileSync("node", [join(MOD, "hub/hub-run.js"), "land", "settle"], as).trim() };
  };
  assert.match(landOne("demo@t1").issue, /^demo#t1 stays open: demo@t1-2 still works on it\./);
  assert.equal(issue().state, "held", "open while beta's slot still works on it");
  assert.match(landOne("demo@t1-2").issue, /^demo#t1 is closed: demo@t1-2 landed it\./);
  i = issue();
  assert.deepEqual([i.state, i.closed.how, i.slots.map((x) => x.status)], ["closed", "landed", ["landed", "landed"]]);
});

test("a slot's issue is the one of the Runbook Goal it's on: taking on an issue adds the default Runbook for issues for it, once; another issue queued behind unfinished work waits; once that work is done, the slot is on the next", (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t2", "Speed up", "--repos", "demo");
  hubRun(home, "issue", "new", "t3", "Slow down", "--repos", "demo");
  const run = (args, as = null) => node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const out = await runHere(${JSON.stringify(args)}, { as: ${JSON.stringify(as)}, methods: { admit: () => ({ held: false }), peek: () => "", take: () => {}, send: (m) => sent.push(m) } });
    console.log(JSON.stringify({ ...out, sent: sent.map((m) => [m.to, m.message]) }));`);
  const goals = () => (slotRecord(home, "demo@t2").plugins?.runbook?.sections?.[""] ?? []).filter((o) => o.add).map((o) => [o.add.id, o.add.issue]);
  let r = run(["issue", "start", "t2", "--on", "m"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(goals(), [["change", "t2"]]);
  assert.equal(slotRecord(home, "demo@t2").issue, "demo#t2");
  r = run(["issue", "start", "t2", "--on", "m"]);
  assert.deepEqual(goals(), [["change", "t2"]], "the same issue again adds nothing");
  // Another issue on the same slot: its Goal queued after the unfinished one, which the slot stays on.
  r = run(["issue", "start", "t3", "--slot", "demo@t2", "--on", "m"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(goals(), [["change", "t2"], ["change-2", "t3"]]);
  assert.deepEqual(r.sent, [["demo@t2", "Added to your Runbook: change-2, Slow down (demo#t3). It waits behind your current Step, change/read."]], "its agent told once that it waits");
  assert.equal(slotRecord(home, "demo@t2").issue, "demo#t2");
  // t2's Goal gone (as its landing finishes it): the slot is on t3's, set by the Runbook's change alone.
  hubRun(home, "feature", "runbook", "demo@t2", "--change", JSON.stringify({ remove: "change" }));
  assert.equal(slotRecord(home, "demo@t2").issue, "demo#t3");
  // One its own agent starts there is no news to it.
  hubRun(home, "issue", "new", "t4", "Turn round", "--repos", "demo");
  r = run(["issue", "start", "t4", "--slot", "demo@t2", "--on", "m"], "demo@t2");
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(goals().at(-1), ["change", "t4"]);
  assert.deepEqual(r.sent, []);
});

test("a repo GitHub doesn't have is never added, so no start fails to clone it; created from the Repos panel's choice, a start on it clones it and branches from its first commit", async (t) => {
  const home = workHub(t);
  writeFileSync(join(home, ".github-missing"), "org/fresh\n");
  const { addRepo } = await import(join(MOD, "hub-repos.js"));
  await assert.rejects(addRepo("org/fresh"), (e) => e.code === 5 && /org\/fresh isn't on GitHub/.test(e.message));
  hubRun(home, "issue", "new", "t1", "First work", "--repos", "demo");
  const refused = spawnSync("node", [join(MOD, "hub/hub-run.js"), "issue", "new", "t2", "Fresh work", "--repos", "fresh"], { cwd: home, env: env(home), encoding: "utf8" });
  assert.match(refused.stderr, /fresh isn't on the hub's list of repos/, "an issue can't name a repo that was refused");
  assert.deepEqual(await addRepo("org/fresh", { create: "public" }), { repo: "org/fresh", added: true, created: "public" });
  hubRun(home, "issue", "new", "t2", "Fresh work", "--repos", "fresh");
  assert.equal(await slots.startIssue("~/Development", { slug: "t2", repos: ["fresh"] }, { on: "m" }), "fresh@t2: started on m, a new slot in the group Default");
  const worktree = join(home, ".herdr/worktrees/fresh/t2");
  assert.equal(execFileSync("git", ["-C", worktree, "log", "--format=%s"], { encoding: "utf8" }).trim(), "Initial commit", "branched from the repo's first commit");
});
