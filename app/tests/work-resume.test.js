// The hub's machine work for slots (where a slot starts, resuming it, and taking on a Claude started by hand), as
// the mod asks for it: each action goes from the mod through the hub's API to the hub, which does it on the slot's
// machine with real git in scratch homes and opens or closes the slot's space in the user's Herdr through herdr-core
// (a stand-in that keeps its terminals), by the labels the Herdr app places terminals by. The mod itself opens and
// closes nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fake } from "herdr";
import { makeRepo, slotRecord, setHub, agentTerminals, fakeTerminals, putTerminal, node, placeOn } from "./helpers.js";
import { resetFake, slots, hubRun, workHub, runTab, herdrRuns, handStarted } from "./work-helpers.js";

beforeEach(resetFake);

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
    const out = await runHere(["issue", "start", "t3", "--on", "m", "--json"], { methods: { admit: (s) => (asked.push(s), { held: true, why: "memory is short on m" }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify({ code: out.code, out: out.stdout, err: out.stderr, asked }));`);
  assert.equal(held.code, 0, held.err);
  assert.match(JSON.parse(held.out).said, /^demo@t3: held: memory is short on m/);
  assert.deepEqual(held.asked, [{ slot: "demo@t3", issue: "demo#t3", on: "m" }]);
  assert.ok(!existsSync(join(home, ".herdr/worktrees/demo/t3")));
  assert.deepEqual(fakeTerminals(home), []);
});

test("resuming a slot opens its agent above the shell in its space, in the slot's worktree, where its start runs", async (t) => {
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
  const term = agentTerminals(home).at(-1);
  assert.deepEqual([term.labels["herdr.space"], term.labels["herdr.tab"]], [space, "tby"]);
  assert.equal(fakeTerminals(home).find((x) => x.labels["coord.shell"]).address, "t10", "the user's own shell is its shell");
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
  const term = agentTerminals(home).at(-1);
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

test("Take it on: the hub carries a hand-started Claude's session on as the slot's agent in its tab, whose start ends the old terminal", async (t) => {
  const home = workHub(t);
  const { worktree, old } = handStarted(t, home);
  await slots.adopt({ id: "m/sp1", machine: "m" }, { repo: "demo", group: "t5" }, { address: "m/t7", tab: "m/tb1" });
  const terms = agentTerminals(home);
  assert.deepEqual(terms.map((x) => x.address), ["t7", "t1"], "the old terminal runs until the new start can");
  const term = terms[1];
  assert.deepEqual([term.labels["herdr.space"], term.labels["herdr.tab"]], ["sp1", "tb1"], "the same tab");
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
  assert.deepEqual(agentTerminals(home).map((x) => x.address), ["t1"], "the old terminal ended");
  assert.ok(Date.now() - began >= 500, "waited for the old Claude to end");
  assert.match(tab.args, /^--resume abc-123 .*--mcp-config /);
});

test("Take it on: a new agent that can't start leaves the old one running", async (t) => {
  const home = workHub(t);
  handStarted(t, home);
  await slots.adopt({ id: "m/sp1", machine: "m" }, { repo: "demo", group: "t5" }, { address: "m/t7", tab: "m/tb1" });
  const term = agentTerminals(home).find((x) => x.address === "t1");
  // Herdr runs the tab where claude isn't on the user's PATH; herdr-core's hc is where it is on a machine.
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  copyFileSync(join(home, ".test-bin/hc"), join(home, ".local/bin/hc"));
  const tab = await herdrRuns(t, home, term, []);
  assert.equal(tab.code, 127);
  assert.match(tab.out, /Couldn't run claude: it isn't on PATH here\./);
  assert.ok(agentTerminals(home).some((x) => x.address === "t7" && x.state === "live"), "the old terminal still runs");
});
