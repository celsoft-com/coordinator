// Change Summaries, stuck checkouts, pushing a branch, and work PRs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, node, sh, env, MOD } from "./helpers.js";

// Runs code with Landings (and its history) on a machine with this home, a stand-in gh on PATH when given.
const withLandings = (home, code, bin) =>
  JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const { Landings, pushBranch, workPr } = await import(${JSON.stringify(MOD + "/land.js")});
    const { changes } = await import(${JSON.stringify(MOD + "/changes.js")});
    const history = changes(process.env.HOME + "/state");
    const store = { landings: {}, stuck: {}, save() {} };
    const told = [];
    const l = new Landings(store, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null, history });
    ${code}`], { env: { ...env(home), PATH: `${bin ? bin + ":" : ""}${env(home).PATH}` }, encoding: "utf8" }).trim().split("\n").pop());

function gh(home, json) {
  const bin = join(home, "gh-bin");
  sh(home, `mkdir -p "${bin}"`);
  writeFileSync(join(home, "pr.json"), JSON.stringify(json));
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$*" >> "${home}/gh.log"\ncase "$*" in "pr create"*) echo https://github.com/o/demo/pull/5 ;; "pr view https://"*) cat "${home}/pr.json" ;; *) exit 1 ;; esac\n`);
  chmodSync(join(bin, "gh"), 0o755);
  return bin;
}

test("a push landing records its Change Summary in the repo's history, newest first", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t1");
  sh(home, "git commit -q --allow-empty -m 'Add the thing'", demo);
  const r = withLandings(home, `
    const landed = l.land({ cwd: ${JSON.stringify(demo)}, summary: "Adds the thing", built: "a thing", challenges: "" });
    console.log(JSON.stringify({ landed, history: history.read("demo") }));`);
  assert.equal(r.landed.change, 1);
  assert.equal(r.history[0].title, "Add the thing");
  assert.equal(r.history[0].summary, "Adds the thing");
  assert.equal(r.history[0].commit, r.landed.commit);
  assert.equal(r.history[0].slot, "demo@t1");
});

test("a PR landing's description is its summary, and its Change Summary is recorded with the merge commit once merged", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo", "pr");
  const demo = startSlot(home, "demo", "t2");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const bin = gh(home, { state: "MERGED", mergeCommit: { oid: "abcdef1234" }, title: "Work" });
  const r = withLandings(home, `
    l.land({ cwd: ${JSON.stringify(demo)}, title: "Fix it", summary: "Fixes it", built: "the fix", challenges: "none" });
    l.watch();
    console.log(JSON.stringify(history.read("demo")));`, bin);
  const log = execFileSync("cat", [join(home, "gh.log")], { encoding: "utf8" });
  assert.match(log, /pr create --base main --head t2 --title Fix it --body Fixes it\n\n\*\*Built:\*\* the fix\n\n\*\*Challenges:\*\* none/);
  assert.deepEqual([r[0].title, r[0].commit, r[0].link], ["Fix it", "abcdef1", "https://github.com/o/demo/pull/5"]);
});

test("a main checkout that can't be brought up is told once, retried, and told again once it's current", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  sh(home, "echo x > dirty.txt && git add dirty.txt", checkout);
  const demo = startSlot(home, "demo", "t3");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const r = withLandings(home, `
    l.land({ cwd: ${JSON.stringify(demo)}, summary: "s" });
    const stuck = Object.values(store.stuck).map((s) => s.why);
    l.watch();
    const told = [...arguments].length;
    (await import("node:child_process")).execFileSync("git", ["reset", "-q", "--hard"], { cwd: ${JSON.stringify(checkout)} });
    l.watch();
    console.log(JSON.stringify({ stuck, after: Object.keys(store.stuck), told: told }));`.replace("const told = [...arguments].length;", "").replace("told: told", "told"));
  assert.deepEqual(r.stuck, ["it has uncommitted changes"]);
  assert.deepEqual(r.after, []);
  assert.equal(r.told.filter((x) => x.startsWith("user:")).length, 2);
  assert.match(r.told[0], /couldn't be brought up to origin\/main after demo@t3 landed: it has uncommitted changes/);
  assert.match(r.told[1], /is current again/);
});

test("coord push pushes the slot's own branch, never the default one; a work PR is recorded on its slot", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t4");
  sh(home, "git commit -q --allow-empty -m wip", demo);
  const bin = gh(home, {});
  const r = withLandings(home, `
    const pushed = pushBranch(${JSON.stringify(demo)});
    const pr = workPr(${JSON.stringify(demo)}, { title: "Preview" });
    const { readSlot } = await import(${JSON.stringify(MOD + "/records.js")});
    console.log(JSON.stringify({ pushed, pr, record: readSlot("demo@t4").workPrs }));`, bin);
  assert.equal(r.pushed.branch, "t4");
  assert.equal(r.pr.url, "https://github.com/o/demo/pull/5");
  assert.deepEqual(r.record.map((p) => [p.title, p.head, p.base]), [["Preview", "t4", "main"]]);
  sh(home, "git checkout -q --ignore-other-worktrees main", demo);
  const refused = withLandings(home, `let e = null; try { pushBranch(${JSON.stringify(demo)}); } catch (x) { e = x.message; } console.log(JSON.stringify(e));`);
  assert.match(refused, /never main/);
});
