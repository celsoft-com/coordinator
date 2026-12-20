// The hub's machine work for slots (leads starting followers, and followers landing), as the mod asks for it: each
// action goes from the mod through the hub's API to the hub, which does it on the slot's machine with real git in
// scratch homes and opens or closes the slot's space in the user's Herdr through herdr-core (a stand-in that keeps
// its terminals), by the labels the Herdr app places terminals by. The mod itself opens and closes nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { makeRepo, env, slotRecord, fakeTerminals, node, keepProfile } from "./helpers.js";
import { resetFake, slots, hubRun, workHub, slotsOf, branches, asAgent, landSlot, ledTeam, demoSlots } from "./work-helpers.js";

beforeEach(resetFake);

test("a one-off follower whose landing leaves the main checkout behind: the record keeps its led group, is handed off, and is still retried after the follower is closed", async (t) => {
  const home = workHub(t);
  makeRepo(home, "api");
  hubRun(home, "issue", "new", "t1", "Work together", "--repos", "demo,api");
  for (const repo of ["demo", "api"]) await slots.startIssue("~/Development", { id: `${repo}#t1` }, { on: "m", group: "Team" });
  hubRun(home, "group", "lead", "Team", "api@t1");
  const checkout = join(home, "Development/repos/org/demo");
  execFileSync("sh", ["-c", "git checkout -q -b elsewhere"], { cwd: checkout, env: env(home) });
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "work"], { cwd: join(home, ".herdr/worktrees/demo/t1"), env: env(home) });
  const r = node(home, `const { Landings, logStore } = await import(mod + "/hub/land.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const told = [];
    const rescued = [];
    const l = new Landings(logStore(), { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null, rescue: (key) => rescued.push(key) });
    const landed = l.land({ slot: "demo@t1" });
    const stuck = Object.values(hubLog().state().stuck);
    (await import("node:child_process")).execFileSync("git", ["checkout", "-q", "main"], { cwd: ${JSON.stringify(checkout)} });
    l.watch();
    console.log(JSON.stringify({ landed, stuck, after: hubLog().state().stuck, told, rescued }));`);
  assert.equal(r.landed.checkout, "left as it was: it's on elsewhere, not main; it's retried each minute");
  assert.equal(r.stuck.length, 1);
  assert.equal(r.stuck[0].group, "team", "the group it worked in, which has a lead, kept for the slot it's handed to");
  assert.equal(r.rescued.length, 1, "handed off as it got stuck");
  assert.ok(!r.told.some((x) => /couldn't be brought up/.test(x)), r.told.join("\n"));
  assert.ok(!slotsOf(home).slots.includes("demo@t1"), "the follower closed");
  assert.deepEqual(r.after, {}, "the checkout retried after its follower closed, and current now");
  assert.ok(!r.told.some((x) => /is current again/.test(x)), "current again is routine: told to no one");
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
  // Its Goal for k1 finished, as the land Runbook's landing finishes it (landed here outside it).
  hubRun(home, "feature", "runbook", "demo@k1", "--change", JSON.stringify({ remove: "change" }));
  // The repo's next issue, no slot named: the free Kept Follower takes it, the Goal it's on now k2's.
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
