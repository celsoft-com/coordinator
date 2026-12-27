// A Stuck Checkout handed to a slot (hub/checkout.js, `coord landings rescue`), as the hub runs it after a real
// landing with real git: an issue opened and started in a new slot on the checkout's machine, in the landing slot's
// group when it has a lead, else a loose slot; uncommitted files in the way moved, byte for byte, into that slot's
// branch, and the main checkout restored and brought up to date; never while they're being edited or as they change.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { env, node } from "./helpers.js";
import { resetFake, slots, workHub, ledTeam, stateOf, branches, hubRun } from "./work-helpers.js";

beforeEach(resetFake);

const git = (home, cwd, ...args) => execFileSync("git", args, { cwd, env: env(home), encoding: "utf8" }).trim();

// A hub whose demo main checkout holds a.txt and b.txt, and a slot demo@w1 (in `group` when named) whose landing adds
// thing.txt; `dirty(checkout)` runs before it lands. The landing's answer and the Stuck Checkout's key.
async function landed(t, { group = null, dirty }) {
  const home = workHub(t);
  if (group) await ledTeam(home);
  const checkout = join(home, "Development/repos/org/demo");
  writeFileSync(join(checkout, "a.txt"), "a\n");
  writeFileSync(join(checkout, "b.txt"), "b\n");
  git(home, checkout, "add", "a.txt", "b.txt");
  git(home, checkout, "commit", "-q", "-m", "files");
  git(home, checkout, "push", "-q", "origin", "main");
  hubRun(home, "issue", "new", "w1", "Work", "--repos", "demo");
  await slots.startIssue("~/Development", { id: "demo#w1" }, { on: "m", ...(group ? { group } : {}) });
  const worktree = join(home, ".herdr/worktrees/demo/w1");
  writeFileSync(join(worktree, "thing.txt"), "theirs\n");
  git(home, worktree, "add", "thing.txt");
  git(home, worktree, "commit", "-q", "-m", "Add the thing");
  dirty(checkout);
  const r = node(home, `const { Landings, logStore } = await import(mod + "/hub/land.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const rescued = [];
    const landed = await new Landings(logStore(), { hc: () => "", tell: () => {}, addressOf: () => null, rescue: (key) => rescued.push(key) }).land({ slot: "demo@w1" });
    // A one-off follower closed as its landed Runbook's finish Step closes it.
    if (${JSON.stringify(Boolean(group))}) (await import(mod + "/hub/work.js")).close("demo@w1", {});
    console.log(JSON.stringify({ landed, rescued, stuck: hubLog().state().stuck }));`);
  assert.equal(r.rescued.length, 1, "handed off as it got stuck");
  return { home, checkout, key: r.rescued[0], landed: r.landed, stuck: r.stuck[r.rescued[0]] };
}

// coord landings rescue run as the hub's server starts it, its server's methods answered here, then each Runbook Step
// it launched run as its own process would: { out, calls }.
const rescueRun = (home, key, quiet = "0") =>
  node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const calls = [];
    const launched = []; (await import(mod + "/hub/feature-runbook.js")).setLaunch((slot, address) => launched.push([slot, address]));
    const log = (k) => (p) => (calls.push([k, p]), k === "peek" ? "" : k === "admit" ? { held: false } : {});
    const methods = { peek: log("peek"), take: log("take"), admit: log("admit"), send: log("send") };
    const out = await runHere(["landings", "rescue", ${JSON.stringify(key)}], { methods });
    if (out.code !== 0) throw new Error(out.stderr);
    for (const [slot, address] of launched.splice(0)) await runHere(["feature", "runbook", slot, "--action", "run"], { input: JSON.stringify({ address }), methods });
    console.log(JSON.stringify({ out: JSON.parse(out.stdout.trim().split("\\n").pop()), calls }));`, { COORD_START_WAIT_MS: "300", COORD_RESCUE_QUIET_MS: quiet });

const dirtyFiles = (checkout) => {
  writeFileSync(join(checkout, "a.txt"), "a, edited by hand\n\u00e9\r\n");
  rmSync(join(checkout, "b.txt"));
  writeFileSync(join(checkout, "thing.txt"), "mine\n");
  writeFileSync(join(checkout, "notes.txt"), "not in the way\n");
};

test("a loose slot's landing left behind by uncommitted files: they move byte for byte into a new loose slot's branch, the main checkout is restored and current, the issue started there, and the user told", async (t) => {
  const { home, checkout, key } = await landed(t, { dirty: dirtyFiles });
  const head = git(home, checkout, "rev-parse", "HEAD");
  const { out, calls } = rescueRun(home, key);
  assert.deepEqual(out.moved.sort(), ["a.txt", "b.txt", "thing.txt"], "the changed, the deleted and the untracked file in the way; never notes.txt");
  const branch = out.slot.split("@")[1];
  assert.match(out.issue, /^demo#main-checkout-\d{8}-\d{4}$/);
  assert.equal(git(home, checkout, "rev-parse", `${branch}^`), head, "its branch starts at the checkout's own commit");
  assert.equal(execFileSync("git", ["cat-file", "blob", `${branch}:a.txt`], { cwd: checkout }).toString(), "a, edited by hand\n\u00e9\r\n", "byte for byte");
  assert.equal(execFileSync("git", ["cat-file", "blob", `${branch}:thing.txt`], { cwd: checkout }).toString(), "mine\n");
  assert.throws(() => execFileSync("git", ["cat-file", "-e", `${branch}:b.txt`], { cwd: checkout, stdio: "ignore" }), "b.txt deleted there");
  assert.equal(git(home, checkout, "rev-parse", "HEAD"), git(home, checkout, "rev-parse", "origin/main"), "the main checkout is current");
  assert.equal(git(home, checkout, "status", "--porcelain"), "?? notes.txt", "clean but for the untracked file that wasn't in the way");
  assert.equal(readFileSync(join(checkout, "thing.txt"), "utf8"), "theirs\n", "what landed is there now");
  const state = stateOf(home);
  assert.deepEqual(state.stuck, {}, "let go once current");
  assert.equal(state.slots[out.slot].issue, out.issue, "the slot works on the issue");
  assert.ok(state.groups[branch]?.loose, "a loose slot in the default group");
  assert.ok(existsSync(join(home, ".herdr/worktrees/demo", branch, "thing.txt")), "its worktree is on that branch");
  assert.equal(readFileSync(join(home, ".herdr/worktrees/demo", branch, "thing.txt"), "utf8"), "mine\n");
  assert.ok(calls.some(([k, p]) => k === "send" && p.to === "user" && p.message.includes(out.issue)), "the user told, by its rescue Runbook");
  assert.ok(!Object.keys(state.slots[out.slot].plugins.runbook.states).some((a) => a.startsWith("change")), "its rescue Runbook, in place of start's");
  assert.equal(rescueRun(home, key).out, null, "nothing more to do");
});

test("a led group's follower left behind: the slot joins that group, even after the follower closed, and its lead is told, not the user", async (t) => {
  const { home, key, stuck } = await landed(t, { group: "team", dirty: dirtyFiles });
  assert.equal(stuck.group, "team");
  assert.ok(!stateOf(home).slots["demo@w1"], "the one-off follower closed as it landed");
  const { out, calls } = rescueRun(home, key);
  const state = stateOf(home);
  assert.equal(state.slots[out.slot].group, "team", "moved into the lead's group");
  const told = calls.filter(([k]) => k === "send").map(([, p]) => p.to);
  assert.deepEqual(told.filter((to) => to === "api@lead" || to === "user"), ["api@lead"]);
});

test("files changed within the quiet time are left as they are: nothing moved, no issue, still stuck", async (t) => {
  const { home, checkout, key } = await landed(t, { dirty: dirtyFiles });
  const before = git(home, checkout, "status", "--porcelain");
  const { out } = rescueRun(home, key, String(30 * 60_000));
  assert.deepEqual(out, { recent: true });
  assert.equal(git(home, checkout, "status", "--porcelain"), before);
  const state = stateOf(home);
  assert.ok(state.stuck[key] && !state.stuck[key].issue);
  assert.deepEqual(state.issues.demo["main-checkout"], undefined);
  assert.ok(!branches(home).some((b) => b.startsWith("main-checkout-")));
});

test("a file that changes while it's moved stops the move: the branch deleted, the main checkout untouched, still stuck", async (t) => {
  // A clean filter that edits the file as git reads it, as a person typing at that moment would.
  const { home, checkout, key } = await landed(t, { dirty: (c) => writeFileSync(join(c, "a.txt"), "a, edited\n") });
  writeFileSync(join(checkout, ".git/info/attributes"), "a.txt filter=typing\n");
  execFileSync("git", ["config", "filter.typing.clean", `sh -c 'cat; printf more >> "$1"' _ %f`], { cwd: checkout });
  const { out } = rescueRun(home, key);
  assert.deepEqual(out.changed, ["a.txt"]);
  assert.ok(readFileSync(join(checkout, "a.txt"), "utf8").startsWith("a, edited\n"), "left as it was, with what was typed");
  assert.ok(!branches(home).some((b) => b.startsWith("main-checkout-")), "the branch deleted");
  assert.ok(!stateOf(home).stuck[key].issue, "no issue: the next retry starts over");
});

test("a main checkout on another branch: an issue and a slot, nothing moved, and the record keeps the issue so it's handed off once", async (t) => {
  const { home, checkout, key } = await landed(t, { dirty: (c) => execFileSync("git", ["checkout", "-q", "-b", "elsewhere"], { cwd: c }) });
  const { out } = rescueRun(home, key);
  assert.deepEqual(out.moved, []);
  assert.equal(git(home, checkout, "branch", "--show-current"), "elsewhere", "left as it was");
  const state = stateOf(home);
  assert.equal(state.stuck[key].issue, out.issue, "kept, naming its issue");
  assert.match(state.issues.demo[out.issue.split("#")[1]].body, /it's on elsewhere, not main/);
  assert.equal(rescueRun(home, key).out, null, "never a second issue or slot");
  const node2 = node(home, `const { Landings, logStore } = await import(mod + "/hub/land.js");
    const rescued = [];
    await new Landings(logStore(), { hc: () => "", tell: () => {}, addressOf: () => null, rescue: (key) => rescued.push(key) }).watch();
    console.log(JSON.stringify({ rescued }));`);
  assert.deepEqual(node2.rescued, [], "the minute's retry hands off no more once it has its issue");
});

test("a main checkout left behind only because origin couldn't be fetched is let go once it can be: no issue, no slot", async (t) => {
  let url;
  const { home, checkout, key, stuck } = await landed(t, {
    dirty: (c) => {
      // The landing reaches origin through its push address; only fetching from this checkout fails, once it has landed.
      url = execFileSync("git", ["remote", "get-url", "origin"], { cwd: c, encoding: "utf8" }).trim();
      writeFileSync(join(c, ".git/hooks/pre-push"), `#!/bin/sh\ngit config remote.origin.pushurl "${url}"\ngit config remote.origin.url "${c}/gone.git"\n`, { mode: 0o755 });
    },
  });
  assert.match(stuck.why, /^origin can't be fetched: /);
  const issues = Object.keys(stateOf(home).issues.demo);
  assert.throws(() => rescueRun(home, key), /origin can't be fetched/, "still out of reach");
  assert.ok(stateOf(home).stuck[key], "still retried");
  execFileSync("git", ["config", "remote.origin.url", url], { cwd: checkout });
  assert.equal(rescueRun(home, key).out, null);
  const state = stateOf(home);
  assert.deepEqual([state.stuck, Object.keys(state.issues.demo)], [{}, issues]);
  assert.equal(git(home, checkout, "rev-parse", "HEAD"), git(home, checkout, "rev-parse", "origin/main"));
});
