// A GitHub run (a release workflow, say) that fails on a commit Coordinator just landed is told, with its link, to the
// lead of the group its slot worked in, else the slot, else the user, once; runs are looked at only for a commit that
// landed within the hour, and no more once they finish.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, coord, sh, env, MOD, node } from "./helpers.js";

const LINK = "https://github.com/org/demo/actions/runs/";
const run = (id, conclusion, more = {}) => ({ databaseId: id, workflowName: "release", status: conclusion ? "completed" : "in_progress", conclusion: conclusion ?? "", url: `${LINK}${id}`, ...more });

// A gh answering `run list` with ~/.runs.json (refusing while there's none) and a PR's view with ~/.pr.json, each call
// logged.
function withGh(home) {
  const bin = join(home, "gh-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), `#!/bin/sh
echo "$*" >> "$HOME/gh.log"
case "$*" in
  "run list"*) cat "$HOME/.runs.json" ;;
  "pr create"*) echo https://github.com/org/demo/pull/7 ;;
  "pr view https://"*) cat "$HOME/.pr.json" ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(bin, "gh"), 0o755);
  return { ...env(home), PATH: `${bin}:${env(home).PATH}` };
}

const runsAre = (home, runs) => writeFileSync(join(home, ".runs.json"), JSON.stringify(runs));
const asked = (home) => (existsSync(join(home, "gh.log")) ? readFileSync(join(home, "gh.log"), "utf8").split("\n").filter((l) => l.startsWith("run list")) : []);
const stateOf = (home) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state()));`);

// A slot's work landed as its Runbook's land Step lands it.
function land(home, e, w, slot) {
  sh(home, `git commit -q --allow-empty -m 'work in ${slot}'`, w);
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "land", "--summary", "s"], { cwd: home, env: { ...e, COORD_AS_SLOT: slot }, stdio: "pipe" });
  return sh(home, "git rev-parse HEAD", w).trim();
}

// The minute's watch as the hub's server starts it, `passed` minutes after the landings, with the agents of `live`
// running: what it sent, as the hub's messages delivered or kept it: ["to: text"].
function watch(home, e, live = [], passed = 1) {
  return JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const mod = ${JSON.stringify(MOD)}, live = ${JSON.stringify(live)};
    const { runHere } = await import(mod + "/worker/coord.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { messages } = await import(mod + "/hub/messages.js");
    const log = hubLog();
    log.append({ type: "agents.read", agents: Object.fromEntries(live.map((s, n) => [s, { machine: "hub", address: "t" + n, status: "idle" }])) });
    const now = Date.now;
    Date.now = () => now() + ${passed} * 60_000;
    const agents = () => live.map((slot, n) => ({ slot, address: "t" + n }));
    const mail = messages({ log, agents, hc: () => "" });
    const before = log.state().messages.length;
    const r = await runHere(["landings", "watch"], { methods: { ls: agents, send: (p) => mail.send(p) } });
    if (r.code) throw new Error(r.stderr);
    console.log(JSON.stringify(log.state().messages.slice(before).map((m) => m.to + ": " + m.message)));`], { env: e, encoding: "utf8" }).trim().split("\n").pop());
}

// demo@f1, a follower in the group team led by api@lead.
function team(t, land = "push") {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo", land);
  makeRepo(home, "api");
  coord(home, ["issue", "new", "f1", "Follow", "--repos", "demo"]);
  startSlot(home, "api", "lead", "team");
  const w = startSlot(home, "demo", "f1", "team");
  const led = coord(home, ["group", "lead", "team", "api@lead"]);
  assert.equal(led.code, 0, led.err);
  return { home, w, e: withGh(home) };
}

const drop = (home, slot) => node(home, `const g = await import(mod + "/worker/groups.js"); g.dropSlot(${JSON.stringify(slot)}); console.log("{}");`);

test("a run that fails on a follower's landed commit is told once to its group's lead with its link, the follower closed by then", (t) => {
  const { home, w, e } = team(t);
  const commit = land(home, e, w, "demo@f1");
  drop(home, "demo@f1");
  assert.ok(!stateOf(home).slots["demo@f1"], "closed as a one-off follower is");
  runsAre(home, [run(1, null), run(2, "success", { workflowName: "lint" })]);
  assert.deepEqual(watch(home, e, ["api@lead"]), [], "still running");
  runsAre(home, [run(1, "failure"), run(2, null, { workflowName: "lint" })]);
  const told = watch(home, e, ["api@lead"], 2);
  assert.equal(told.length, 1);
  assert.match(told[0], /^api@lead: .*release.*demo@f1/);
  assert.ok(told[0].includes(`${LINK}1`), "its link");
  assert.deepEqual(watch(home, e, ["api@lead"], 3), [], "told once, while another still runs");
  runsAre(home, [run(1, "failure"), run(2, "timed_out", { workflowName: "lint" })]);
  assert.match(watch(home, e, ["api@lead"], 4)[0], /lint/, "each failed run");
  const looks = asked(home).length;
  assert.equal(looks, 4);
  assert.ok(asked(home).every((l) => l.includes(`--commit ${commit} `) && l.includes("--branch main ")), asked(home)[0]);
  assert.deepEqual(watch(home, e, ["api@lead"], 5), []);
  assert.equal(asked(home).length, looks, "none looked at once they've finished");
  assert.deepEqual(stateOf(home).runs, {});
});

test("with no lead a failed run is told to the slot that landed it, and to the user when nothing would bring that slot back", (t) => {
  const { home, w, e } = team(t);
  coord(home, ["group", "lead", "team", "none"]);
  runsAre(home, [run(1, "failure")]);
  land(home, e, w, "demo@f1");
  assert.match(watch(home, e, ["demo@f1"])[0], /^demo@f1: /);
  land(home, e, w, "demo@f1");
  assert.match(watch(home, e)[0], /^user: /, "landed, with no agent");
  land(home, e, w, "demo@f1");
  drop(home, "demo@f1");
  assert.match(watch(home, e)[0], /^user: /, "closed");
});

test("a lead asked for its handoff, about to end, is told of a failed run only once it has", (t) => {
  const { home, w, e } = team(t);
  land(home, e, w, "demo@f1");
  runsAre(home, [run(1, "failure")]);
  const rest = (change) => node(home, `const { changeFeature } = await import(mod + "/worker/records.js"); changeFeature("api@lead", "rest", ${JSON.stringify(change)}); console.log("{}");`);
  rest({ ask: "rested 55 minutes" });
  assert.deepEqual(watch(home, e, ["api@lead"], 1), []);
  rest({ given: true });
  assert.match(watch(home, e, ["api@lead"], 2)[0], /^api@lead: /);
  assert.deepEqual(stateOf(home).runs, {});
});

test("runs that succeed or were cancelled say nothing, and a commit that started none is looked at once", (t) => {
  const { home, w, e } = team(t);
  land(home, e, w, "demo@f1");
  runsAre(home, [run(1, "success"), run(2, "cancelled"), run(3, "skipped")]);
  assert.deepEqual(watch(home, e, ["api@lead"]), []);
  assert.deepEqual(stateOf(home).runs, {});
  land(home, e, w, "demo@f1");
  runsAre(home, []);
  assert.deepEqual(watch(home, e, ["api@lead"], 0), []);
  assert.equal(asked(home).length, 1, "not before GitHub has had time to start one");
  assert.deepEqual(watch(home, e, ["api@lead"], 1), []);
  assert.deepEqual(watch(home, e, ["api@lead"], 2), []);
  assert.equal(asked(home).length, 2);
});

test("nothing landed asks GitHub nothing, and runs not finished an hour after their landing are let go", (t) => {
  const { home, w, e } = team(t);
  runsAre(home, [run(1, null)]);
  assert.deepEqual(watch(home, e, ["api@lead"]), []);
  assert.equal(asked(home).length, 0);
  land(home, e, w, "demo@f1");
  rmSync(join(home, ".runs.json"));
  watch(home, e, ["api@lead"], 1);
  assert.equal(Object.keys(stateOf(home).runs).length, 1, "looked at again when gh couldn't say");
  runsAre(home, [run(1, null)]);
  watch(home, e, ["api@lead"], 59);
  assert.equal(asked(home).length, 2);
  watch(home, e, ["api@lead"], 61);
  watch(home, e, ["api@lead"], 62);
  assert.equal(asked(home).length, 2);
  assert.deepEqual(stateOf(home).runs, {});
});

test("a merged landing PR's commit has its runs looked at too", (t) => {
  const { home, w, e } = team(t, "pr");
  const oid = "abcdef1234abcdef1234abcdef1234abcdef1234";
  land(home, e, w, "demo@f1");
  writeFileSync(join(home, ".pr.json"), JSON.stringify({ state: "MERGED", title: "x", mergeCommit: { oid } }));
  runsAre(home, [run(1, "startup_failure")]);
  watch(home, e, ["api@lead"], 0);
  assert.match(watch(home, e, ["api@lead"], 1)[0], /^api@lead: .*abcdef1/);
  assert.match(asked(home)[0], new RegExp(`--commit ${oid} `));
});
