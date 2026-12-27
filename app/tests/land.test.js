// What landing leaves around it (hub/land.js): the main checkout brought up or kept as stuck, a branch pushed without
// landing, and work PRs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scratch, makeHub, makeRepo, startSlot, sh, MOD } from "./helpers.js";
import { gh, withLandings } from "./landing-helpers.js";

test("a main checkout that can't be brought up is kept, handed to a slot on each retry until it's current (rescue), and told to no one", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  sh(home, "echo x > dirty.txt && git add dirty.txt", checkout);
  const demo = startSlot(home, "demo", "t3");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const r = withLandings(home, `
    const landed = await l.land({ cwd: ${JSON.stringify(demo)}, summary: "s" });
    const stuck = Object.values(store.stuck).map((s) => s.why);
    await l.watch();
    (await import("node:child_process")).execFileSync("git", ["reset", "-q", "--hard"], { cwd: ${JSON.stringify(checkout)} });
    await l.watch();
    console.log(JSON.stringify({ landed, stuck, after: Object.keys(store.stuck), told, rescued }));`);
  assert.deepEqual(r.stuck, ["it has uncommitted changes (dirty.txt)"]);
  assert.equal(r.landed.checkout, "left as it was: it has uncommitted changes (dirty.txt); it's retried each minute", "the land answer says why");
  assert.deepEqual(r.after, []);
  assert.deepEqual(r.told, [], "the slot it's handed to says what happened, never this");
  assert.equal(r.rescued.length, 2, "handed off as it got stuck and on the retry while it still was, never once it's current");
  assert.ok(r.rescued.every((k) => k.endsWith("/repos/org/demo")), r.rescued.join());
});

test("a stuck checkout's reason is kept as it now is on each retry, told to no one again", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  sh(home, "echo x > dirty.txt && git add dirty.txt", checkout);
  const demo = startSlot(home, "demo", "t4");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const r = withLandings(home, `
    await l.land({ cwd: ${JSON.stringify(demo)}, summary: "s" });
    const before = Object.values(store.stuck).map((s) => s.why);
    (await import("node:fs")).writeFileSync(${JSON.stringify(checkout)} + "/.coordinator/settings.json", "{}\\n");
    await l.watch();
    const after = Object.values(store.stuck).map((s) => s.why);
    console.log(JSON.stringify({ before, after, entry: Object.values(store.stuck)[0], told }));`);
  assert.deepEqual(r.before, ["it has uncommitted changes (dirty.txt)"]);
  assert.equal(r.after.length, 1);
  assert.match(r.after[0], /^it has uncommitted changes \((\.coordinator\/settings\.json, dirty\.txt|dirty\.txt, \.coordinator\/settings\.json)\)$/);
  assert.equal(r.entry.slot, "demo@t4", "the rest of its record kept");
  assert.deepEqual(r.told, [], "told to no one");
});

test("untracked files in the main checkout (Claude Code's own .claude/worktrees/) never stop a push landing fast-forwarding it", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  sh(home, "mkdir -p .claude/worktrees/agent-1 && echo x > .claude/worktrees/agent-1/file.txt && echo y > notes.txt", checkout);
  const demo = startSlot(home, "demo", "t5");
  sh(home, "echo z > thing.txt && git add thing.txt && git commit -q -m 'Add the thing'", demo);
  const r = withLandings(home, `
    const landed = await l.land({ cwd: ${JSON.stringify(demo)}, summary: "s" });
    console.log(JSON.stringify({ landed, stuck: store.stuck, told }));`);
  assert.equal(r.landed.checkout, "fast-forwarded");
  assert.ok(sh(home, "git rev-parse HEAD", checkout).startsWith(r.landed.commit), "the main checkout is at what landed");
  assert.deepEqual(r.stuck, {});
  assert.ok(!r.told.some((x) => x.startsWith("user:")), r.told.join("\n"));
});

test("an untracked file a landing would overwrite leaves the main checkout as it was, git's reason in the land answer, and it's retried", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  sh(home, "echo mine > thing.txt", checkout);
  const demo = startSlot(home, "demo", "t6");
  sh(home, "echo theirs > thing.txt && git add thing.txt && git commit -q -m 'Add the thing'", demo);
  const r = withLandings(home, `
    const landed = await l.land({ cwd: ${JSON.stringify(demo)}, summary: "s" });
    const stuck = Object.values(store.stuck).map((s) => s.why);
    (await import("node:fs")).rmSync(${JSON.stringify(checkout)} + "/thing.txt");
    await l.watch();
    console.log(JSON.stringify({ landed, stuck, after: store.stuck, told }));`);
  assert.match(r.landed.checkout, /^left as it was: git won't fast-forward it to origin\/main: .*thing\.txt[\s\S]*; it's retried each minute$/);
  assert.match(r.stuck[0], /thing\.txt/);
  assert.deepEqual(r.after, {}, "current once the file's gone");
  assert.ok(!r.told.some((x) => /is current again/.test(x)), "current again is routine: told to no one");
});

test("push pushes the slot's own branch, never the default one; a work PR is recorded on its slot", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t4");
  sh(home, "git commit -q --allow-empty -m wip", demo);
  const bin = gh(home, {});
  const r = withLandings(home, `
    const pushed = await pushSlot("demo@t4");
    const pr = await workPr("demo@t4", { title: "Preview" });
    const { readSlot } = await import(${JSON.stringify(MOD + "/worker/records.js")});
    console.log(JSON.stringify({ pushed, pr, record: readSlot("demo@t4").workPrs }));`, bin);
  assert.equal(r.pushed.branch, "t4");
  assert.equal(r.pr.url, "https://github.com/o/demo/pull/5");
  assert.deepEqual(r.record.map((p) => [p.title, p.head, p.base]), [["Preview", "t4", "main"]]);
  sh(home, "git checkout -q --ignore-other-worktrees main", demo);
  const refused = withLandings(home, `let e = null; try { await pushSlot("demo@t4"); } catch (x) { e = x.message; } console.log(JSON.stringify(e));`);
  assert.match(refused, /never main/);
});
