// A repo's landed history (hub/changes.js): a Change Summary per landing, by push and by PR.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, sh } from "./helpers.js";
import { gh, withLandings } from "./landing-helpers.js";

test("a push landing records its Change Summary in the repo's history, newest first", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t1");
  sh(home, "git commit -q --allow-empty -m 'Add the thing'", demo);
  const r = withLandings(home, `
    const landed = await l.land({ cwd: ${JSON.stringify(demo)}, summary: "Adds the thing", built: "a thing", challenges: "" });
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
    await l.land({ cwd: ${JSON.stringify(demo)}, title: "Fix it", summary: "Fixes it", built: "the fix", challenges: "none" });
    await l.watch();
    console.log(JSON.stringify(history.read("demo")));`, bin);
  const log = execFileSync("cat", [join(home, "gh.log")], { encoding: "utf8" });
  assert.match(log, /pr create --base main --head t2 --title Fix it --body Fixes it\n\n\*\*Built:\*\* the fix\n\n\*\*Challenges:\*\* none/);
  assert.deepEqual([r[0].title, r[0].commit, r[0].link], ["Fix it", "abcdef1", "https://github.com/o/demo/pull/5"]);
});
