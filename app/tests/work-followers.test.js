// The hub's machine work for slots (leads closing their followers, and landing PRs replaced), as the mod asks for
// it: each action goes from the mod through the hub's API to the hub, which does it on the slot's machine with real
// git in scratch homes and opens or closes the slot's space in the user's Herdr through herdr-core (a stand-in that
// keeps its terminals), by the labels the Herdr app places terminals by. The mod itself opens and closes nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { makeRepo, env, slotRecord, fakeTerminals, node } from "./helpers.js";
import { resetFake, slots, hubRun, workHub, slotsOf, branches, asAgent, landSlot, ledTeam, demoSlots } from "./work-helpers.js";

beforeEach(resetFake);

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
