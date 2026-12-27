// The hub's machine work for slots (closing and moving slots, worktrees outside slots, removing a repo or a machine,
// and setup checks), as the mod asks for it: each action goes from the mod through the hub's API to the hub, which
// does it on the slot's machine with real git in scratch homes and opens or closes the slot's space in the user's
// Herdr through herdr-core (a stand-in that keeps its terminals), by the labels the Herdr app places terminals by.
// The mod itself opens and closes nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fake } from "herdr";
import { env, MOD, slotRecord, setHub, agentTerminals, fakeTerminals, putTerminal, node, placeOn } from "./helpers.js";
import { resetFake, slots, close, hubRun, AGENT, workHub, slotsOf, branches, asConsole, stateOf } from "./work-helpers.js";

beforeEach(resetFake);

test("closing a slot: the hub says what would be lost, ends its space's terminals (its running agent's too), deletes its worktree, keeps a branch holding unlanded work, and takes the slot out of State; more than was shown is refused", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t8", "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t8", repos: ["demo"] }, { on: "m" });
  const path = join(home, ".herdr/worktrees/demo/t8");
  const space = agentTerminals(home)[0].labels["herdr.space"];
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
  assert.deepEqual(agentTerminals(home).map((x) => x.address), ["t21"], "its space's terminals ended, its running agent's too, no other");
  assert.ok(!existsSync(path));
  assert.match(execFileSync("git", ["-C", shown.main, "branch", "--list", "t8"], { encoding: "utf8" }), /t8/);
  assert.deepEqual(await slots.slotState("demo@t8", "m"), { machine: "m", gone: true });
  assert.deepEqual(fake.runs, []);
  assert.ok(!slotsOf(home).slots.includes("demo@t8"), "the slot out of State");
  assert.ok(!slotsOf(home).groups.includes("t8"), "and its address's loose group with it, so off the list");
  assert.deepEqual(JSON.parse(hubRun(home, "issue", "t8", "--json")).slots, []);
});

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

test("the Close Prompt closes a slot never started (no machine, no worktree, no space): nothing to lose, taken out of State by the hub", async (t) => {
  const home = workHub(t);
  assert.equal(placeOn(home, "demo", "fix", "Team"), "demo@fix");
  const choices = close.closeChoices(stateOf(home), { slot: "demo@fix" }, [], []);
  assert.deepEqual([choices.clicked, choices.slots], ["demo@fix", [{ name: "demo@fix", space: null, machine: null }]]);
  const shown = await slots.slotState("demo@fix", null);
  assert.deepEqual(shown, { machine: null, gone: true }, "nothing to lose, never refused");
  assert.deepEqual(await close.closeTicked(choices, new Set(["demo@fix"]), { "demo@fix": shown }), ["demo@fix"]);
  assert.ok(!stateOf(home).slots["demo@fix"], "the slot out of State");
  assert.deepEqual(fakeTerminals(home), []);
});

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
  assert.equal(agentTerminals(home).length, 1, "nothing ended");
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
  assert.equal(agentTerminals(home).length, 1, "its agent still runs");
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
  const [term] = agentTerminals(home);
  assert.equal(agentTerminals(home).length, 1, "its agent on m ended");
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

// The Goals the slot's Runbook holds, each by its Runbook and the issue it's for.
const GOALS = `const { treeOf } = await import(mod + "/shared/feature-runbook.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
  const goals = (slot) => { const s = hubLog().state(); return treeOf(s.slots[slot].plugins.runbook, s, slot).items.map((x) => [x.template, x.issue]); };`;
const goalsOf = (home, slot) => node(home, `${GOALS} console.log(JSON.stringify(goals(${JSON.stringify(slot)})));`);

test("a slot moved carries its Runbooks on as they stand: none added for its issue once its Goal for it ended, nor beside the created Goal it's on", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  for (const slug of ["t5", "t6"]) {
    hubRun(home, "issue", "new", slug, "Move it", "--repos", "demo");
    await slots.startIssue("~/Development", { slug, repos: ["demo"] }, { on: "m" });
  }
  const change = (slot, c) => hubRun(home, "feature", "runbook", slot, "--change", JSON.stringify(c));
  change("demo@t5", { remove: "change" });
  change("demo@t6", { event: "created", for: "demo#t6", source: "new" });
  change("demo@t6", { remove: "change" });
  for (const [slot, goals] of [["demo@t5", []], ["demo@t6", [["created", "t6"]]]]) {
    assert.deepEqual(goalsOf(home, slot), goals);
    const moved = asConsole(home, "move_slot", { slot, to: "mini" });
    assert.equal(moved.code, 0, moved.stderr);
    assert.match(moved.stdout, /started on mini/);
    assert.deepEqual(goalsOf(home, slot), goals, slot);
  }
});

test("a slot on no machine woken by a message, or brought back once memory clears, gets no new Goal for an issue its Goal ended for", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t7", "Wake it", "--repos", "demo");
  const r = node(home, `${GOALS} const work = await import(mod + "/hub/work.js"); const { changeFeature } = await import(mod + "/worker/records.js");
    const kept = { peek: () => "", take: () => {}, send: () => {} };
    const slot = work.placeSlot("demo", "default", "t7");
    await work.workOnIssue(slot, "demo#t7");
    changeFeature(slot, "runbook", { remove: "change" });
    const start = { slot, issue: "demo#t7", on: "m" };
    hubLog().append({ type: "throttle.saved", throttle: { machines: { m: { level: "ok", asked: {}, away: [], ready: [{ slot, why: "held", at: 1, start }] } } } });
    const brought = await work.bring(slot, { kept, admit: () => ({ held: false }) });
    const after = goals(slot);
    hubLog().append({ type: "throttle.saved", throttle: { machines: {} } });
    (await import(mod + "/worker/records.js")).writeSlot(slot, { machine: null });
    const woken = await work.wake(slot, { kept, admit: () => ({ held: false }) });
    console.log(JSON.stringify({ brought, after, woken, last: goals(slot) }));`, { COORD_START_WAIT_MS: "300" });
  assert.match(r.brought, /started on m/);
  assert.deepEqual(r.after, [], "brought back");
  assert.ok(r.woken, "started for the message");
  assert.deepEqual(r.last, [], "woken");
});

test("a slot at work whose issue waits on another now is moved like any other, its agent started there, at once or once memory clears there", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  hubRun(home, "issue", "new", "first", "First", "--repos", "demo");
  for (const slug of ["b1", "b2"]) {
    hubRun(home, "issue", "new", slug, "Move it", "--repos", "demo");
    await slots.startIssue("~/Development", { slug, repos: ["demo"] }, { on: "m" });
    hubRun(home, "issue", "block", `demo#${slug}`, "demo#first");
  }
  const where = () => agentTerminals(home).map((x) => [x.labels["coord.slot"], x.address.split("/")[0]]).sort();
  const moved = asConsole(home, "move_slot", { slot: "demo@b1", to: "mini" });
  assert.equal(moved.code, 0, moved.stderr);
  assert.deepEqual(where().find(([slot]) => slot === "demo@b1"), ["demo@b1", "mini"]);
  assert.equal(slotRecord(home, "demo@b1").machine, "mini");
  const r = node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); const work = await import(mod + "/hub/work.js");
    const kept = { peek: () => "", take: () => {}, send: () => {} };
    let start = null;
    const said = await work.move("demo@b2", "mini", { kept, admit: (s) => ((start = s), { held: true, why: "memory is short on mini" }) });
    hubLog().append({ type: "throttle.saved", throttle: { machines: { mini: { level: "ok", asked: {}, away: [{ slot: "demo@b2", why: "held", at: 1, start }], ready: [] } } } });
    hubLog().append({ type: "throttle.saved", throttle: { machines: { mini: { level: "ok", asked: {}, away: [], ready: [{ slot: "demo@b2", why: "held", at: 1, start }] } } } });
    console.log(JSON.stringify({ said, brought: await work.bring("demo@b2", { kept, admit: () => ({ held: false }) }) }));`, { COORD_START_WAIT_MS: "300" });
  assert.match(r.said, /held: memory is short on mini/);
  assert.match(r.brought, /started on mini/);
  assert.deepEqual(where(), [["demo@b1", "mini"], ["demo@b2", "mini"]]);
});

test("a move to a machine whose branch has diverged from origin's is refused before anything ends: the slot stays on its machine with its worktree and its agent", async (t) => {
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
  assert.deepEqual(agentTerminals(home).map((x) => x.labels["coord.slot"]), ["demo@t4"], "refused before its agent is ended");
  assert.ok(existsSync(path), "its worktree stays on m");
  assert.equal(slotRecord(home, "demo@t4").machine, "m");
  assert.ok(!existsSync(join(home, "m/mini/.herdr/worktrees/demo/t4")));
  // Its branch checked out in the main checkout there: refused the same way.
  hubRun(home, "issue", "new", "t11", "Move it too", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t11", repos: ["demo"] }, { on: "m" });
  execFileSync("git", ["checkout", "-q", "-b", "t11"], { cwd: join(home, "m/mini/Development/repos/org/demo"), env: env(home) });
  const taken = asConsole(home, "move_slot", { slot: "demo@t11", to: "mini" });
  assert.equal(taken.code, 3);
  assert.match(taken.stderr, /t11 is checked out here in .*: switch that to another branch first/);
  assert.ok(agentTerminals(home).some((x) => x.labels["coord.slot"] === "demo@t11"), "its agent still at work");
});

test("a move whose branch holds a private name is refused before anything ends: nothing pushed, its agent still at work", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  const checkout = join(home, "Development/repos/org/demo");
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: env(home), encoding: "utf8" });
  mkdirSync(join(checkout, ".coordinator"), { recursive: true });
  writeFileSync(join(checkout, ".coordinator/settings.json"), JSON.stringify({ land: "push", private_names: true }));
  git(checkout, "add", "-A");
  git(checkout, "commit", "-q", "-m", "settings");
  git(checkout, "push", "-q", "origin", "main");
  hubRun(home, "repos", "read");
  node(home, `(await import(mod + "/worker/secrets-store.js")).change("demo", { PRIVATE_NAMES: "zorblax" }); console.log("{}");`);
  hubRun(home, "issue", "new", "t12", "Move it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug: "t12", repos: ["demo"] }, { on: "m" });
  const path = join(home, ".herdr/worktrees/demo/t12");
  writeFileSync(join(path, "a.txt"), "for zorblax");
  git(path, "add", "-A");
  git(path, "commit", "-q", "-m", "work");
  const r = asConsole(home, "move_slot", { slot: "demo@t12", to: "mini" });
  assert.notEqual(r.code, 0, r.stdout);
  assert.match(r.stderr, /private name/i);
  assert.equal(git(path, "ls-remote", "--heads", "origin", "t12"), "", "nothing pushed");
  assert.deepEqual(agentTerminals(home).map((x) => x.labels["coord.slot"]), ["demo@t12"]);
  assert.equal(slotRecord(home, "demo@t12").machine, "m");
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
  assert.deepEqual([terms.at(-1).cwd, terms.at(-1).argv, terms.at(-1).labels["coord.shell"]], [moved, [], "demo@spike"], "its space, its shell with no agent");
  const group = JSON.parse(hubRun(home, "group", "spike", "--json"));
  assert.deepEqual(group.repos, ["demo"], "its group, made for its branch");
  assert.deepEqual([group.slots[0].status, group.slots[0].machine, group.slots[0].branch], ["stopped", "m", "spike"], "a slot recorded on its machine, on its branch, stopped, never left not started");
  assert.ok(stateOf(home).worktrees.m.some((w) => w.path === moved), "State has where it is now");
  // Resume starts its agent in that space.
  const space = terms.at(-1).labels["herdr.space"];
  assert.deepEqual(await slots.resume(null, { repo: "demo", group: "spike" }), { said: "resumed on m" });
  const agent = agentTerminals(home).at(-1);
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
  // A Claude started by hand in its worktree, no agent of the hub's: refused the same.
  kept.terminals[0].status = null;
  const byHand = { address: "t70", cwd: join(home, ".herdr/worktrees/demo/t1"), argv: ["claude"], labels: {}, status: "idle", state: "live" };
  writeFileSync(file, JSON.stringify({ ...kept, terminals: [...kept.terminals, byHand] }));
  assert.deepEqual((await removal.whatsTied({ repo: "demo" })).live, ["demo@t1"]);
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

test("a machine missing Node gets it on the user's Install: the check's own command run in the user's login shell there over the hub's SSH login, checked again, coord brought on; one that fails says to run it yourself", async (t) => {
  const home = workHub(t, { machines: ["m", "far"] });
  const check = await import(join(MOD, "check.js"));
  const far = join(home, "m/far");
  // The user's login shell there: its PATH finds a node that isn't there (prints nothing) until Node is installed, and
  // an install command is recorded and installs, or fails asking for a password.
  writeFileSync(join(home, ".test-bin/plain-shell"), `#!/bin/sh
shift
if [ "$1" = "printenv PATH" ]; then
  mkdir -p "$HOME/no-node" && printf '#!/bin/sh\\nexit 1\\n' > "$HOME/no-node/node" && chmod +x "$HOME/no-node/node"
  [ -e "$HOME/.node-installed" ] && printenv PATH || echo "$HOME/no-node:$PATH"
  exit 0
fi
case "$1" in *"install node"*|*"nvm install"*)
  printf '%s\\n' "$1" >> "$HOME/installed-with"
  [ -e "$HOME/.needs-password" ] && { echo "sudo: a password is required" >&2; exit 1; }
  touch "$HOME/.node-installed"; exit 0 ;;
esac
exec /bin/sh -c "$1"
`);
  const problems = await check.recheck("far", "~/Development");
  const node = problems.find((p) => p.id === "node");
  assert.equal(node?.action, "install", JSON.stringify(problems));
  // Failing: said on Node's problem, which asks the user to run it themselves, and nothing brought on.
  writeFileSync(join(far, ".needs-password"), "");
  const failed = await check.installNode("far");
  assert.equal(failed.installed, false);
  assert.match(failed.why, /a password is required/);
  const said = stateOf(home).checks.far.problems.find((p) => p.id === "node");
  assert.match(said.say, /Installing it from here failed \(sudo: a password is required\), as it may need your password: run the command yourself in a shell there\./);
  assert.equal(said.action, undefined, "no Install offered again");
  assert.equal(said.cmd, node.cmd, "the command still there to run");
  assert.ok(!existsSync(join(far, ".local/share/coordinator/code/shared/version.json")));
  // Installing: the check's own command, over the hub's SSH login, then checked again and coord brought on.
  execFileSync("rm", [join(far, ".needs-password")]);
  const r = await check.installNode("far");
  assert.equal(r.installed, true, JSON.stringify(r));
  assert.deepEqual(readFileSync(join(far, "installed-with"), "utf8").trim().split("\n"), [node.cmd, node.cmd], "the check's own command, as it says");
  assert.ok(readFileSync(join(home, "ssh.log"), "utf8").split("\n").some((l) => l.startsWith('["far"') && l.includes("-lic")), "run from the hub's SSH login");
  assert.ok(!stateOf(home).checks.far.problems.some((p) => p.id === "node"), "checked again: Node there");
  assert.equal(r.coord.updated, true);
  assert.ok(existsSync(join(far, ".local/share/coordinator/code/shared/version.json")), "coord brought onto it");
  // Nothing to install once it's there.
  assert.equal((await check.installNode("far")).installed, true);
  assert.equal(readFileSync(join(far, "installed-with"), "utf8").trim().split("\n").length, 2);
});
