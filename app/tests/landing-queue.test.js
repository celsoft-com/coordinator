// A push repo's Landing Queue: landings there run one at a time, each slot that lands while another holds the repo's
// Turn waits in line, the hub lands it when its Turn comes, and a slot behind what landed before it rebases once,
// holding the Turn. A landing PR waits for no one: it opens as its branch stands, and is brought up to date with its
// base only on the user's Update.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, sh, env, MOD, node, slotRecord } from "./helpers.js";

const stateOf = (home) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state()));`);

// `land` as an agent sends it on the bus: hub-run.js as its slot.
const landAs = (home, slot, extra = {}) =>
  new Promise((resolve) =>
    execFile("node", [join(MOD, "hub/hub-run.js"), "land", "--summary", `lands ${slot}`], { cwd: home, env: { ...env(home), COORD_AS_SLOT: slot, ...extra } }, (e, out, err) =>
      resolve({ code: e ? e.code : 0, out, err })));

// Waits for the repo's Landing Queue to come to rest as `done` says (spawned Turns run on their own).
async function until(home, done, what) {
  for (let i = 0; i < 300; i++) {
    const s = stateOf(home);
    if (done(s)) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}: ${JSON.stringify(stateOf(home).queues)}`);
}

const commit = (home, w, file) => sh(home, `echo ${file} > ${file}.txt && git add ${file}.txt && git commit -q -m ${file}`, w);
const onMain = (home, repo) => sh(home, "git ls-tree --name-only origin/main", join(home, "Development/repos/org", repo)).split("\n").filter(Boolean);

test("three slots landing at once in one push repo land one at a time, each later one rebasing once", async (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const slots = ["a", "b", "c"].map((x) => {
    const w = startSlot(home, "demo", `q-${x}`);
    commit(home, w, x);
    return { slot: `demo@q-${x}`, w };
  });
  const first = await Promise.all(slots.map(({ slot }) => landAs(home, slot)));
  assert.equal(first.filter((r) => /^Landed demo@q-/.test(r.out)).length, 1, JSON.stringify(first));
  const rebased = {};
  // Every slot after the first is behind it: each holds the Turn to rebase in turn, one at a time.
  for (let round = 0; round < 2; round++) {
    const s = await until(home, (s) => s.queues?.demo?.turn?.step === "rebase", "a rebase Turn");
    const holder = s.queues.demo.turn.slot;
    assert.equal(s.queues.demo.waiting.length, 1 - round, "the others wait, never two Turns");
    assert.equal(slotRecord(home, holder).landing.state, "rebase");
    rebased[holder] = (rebased[holder] ?? 0) + 1;
    const { w } = slots.find((x) => x.slot === holder);
    sh(home, "git fetch -q origin && git rebase -q origin/main", w);
    const again = await landAs(home, holder);
    assert.equal(again.code, 0, again.err);
    assert.match(again.out, /^Landed /);
  }
  await until(home, (s) => !s.queues?.demo, "the queue to empty");
  assert.deepEqual(Object.values(rebased), [1, 1], "two slots rebased, each once");
  assert.ok(["a.txt", "b.txt", "c.txt"].every((f) => onMain(home, "demo").includes(f)));
  for (const { slot } of slots) assert.equal(slotRecord(home, slot).landing.state, "landed");
  assert.ok(history(home).every((c) => !c.approved), "no approval recorded for landings no one approved");
});

const history = (home) => node(home, `const { changes } = await import(mod + "/hub/changes.js"); console.log(JSON.stringify(changes().read("demo")));`);

// coord run on the hub as the user (as: null) or a slot, each in turn, messages sent kept: [{ code, out, err }], sent.
const runAll = (home, runs) => node(home, `
  const { runHere } = await import(mod + "/worker/coord.js");
  const sent = [], out = [];
  const methods = { send: async (p) => { sent.push(p.to + " from " + p.from.name + ": " + p.message); return {}; } };
  for (const [args, as] of ${JSON.stringify(runs)}) { const r = await runHere(args, { as, methods }); out.push({ code: r.code, out: r.stdout, err: r.stderr }); }
  console.log(JSON.stringify({ out, sent }));`);

// a lands first; b, approved, is behind it and holds the Turn to rebase.
function approvedBehind(t, approve) {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const a = startSlot(home, "demo", "v-a");
  commit(home, a, "a");
  const b = startSlot(home, "demo", "v-b");
  commit(home, b, "b");
  const first = runAll(home, [[["land", "--summary", "a"], "demo@v-a"], ...approve]);
  assert.match(first.out[0].out, /^Landed demo@v-a/);
  const refused = first.out.at(-1);
  assert.notEqual(refused.code, 0);
  assert.match(refused.err, /origin\/main has moved on: rebase onto it and check your work again\. Your landing is approved and stays approved, so land again with land; ask to land again \(ask_land\) only if/);
  const q = stateOf(home).queues.demo;
  assert.deepEqual([q.turn.slot, q.turn.step], ["demo@v-b", "rebase"]);
  return { home, b, first };
}

test("a landing the user approved with Land lands after its rebase without asking again, the approval on its Change Summary", async (t) => {
  const { home, b, first } = approvedBehind(t, [[["land", "ask", "--summary", "b"], "demo@v-b"], [["land", "approve", "demo@v-b"], null]]);
  assert.match(first.sent.at(-1), /^demo@v-b from the user: I approved your landing, but it needs a rebase first: origin\/main has moved on/);
  sh(home, "git fetch -q origin && git rebase -q origin/main", b);
  const again = await landAs(home, "demo@v-b");
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /^Landed demo@v-b/);
  assert.ok(onMain(home, "demo").includes("b.txt"));
  assert.deepEqual(history(home)[0].approved, { from: "coordinator" });
  assert.equal(slotRecord(home, "demo@v-b").ask, null, "the landing took the ask");
});

test("a landing approved in the session, with the user's words, lands after its rebase under those words", async (t) => {
  const { home, b } = approvedBehind(t, [[["land", "--summary", "b", "--words", "yes, land it"], "demo@v-b"]]);
  sh(home, "git fetch -q origin && git rebase -q origin/main", b);
  const again = await landAs(home, "demo@v-b");
  assert.equal(again.code, 0, again.err);
  assert.deepEqual(history(home)[0].approved, { words: "yes, land it" });
});

test("asking to land again while holding a rebase Turn gives the Turn up; the user's Land then lands it", (t) => {
  const { home, b } = approvedBehind(t, [[["land", "ask", "--summary", "b"], "demo@v-b"], [["land", "approve", "demo@v-b"], null]]);
  sh(home, "git fetch -q origin && git rebase -q origin/main", b);
  const r = runAll(home, [[["land", "ask", "--summary", "b, rebased"], "demo@v-b"]]);
  assert.equal(r.out[0].code, 0, r.out[0].err);
  assert.match(r.out[0].out, /You gave up demo's Turn, so the next slot lands meanwhile/);
  assert.equal(stateOf(home).queues?.demo, undefined, "the Turn is free while the user decides");
  assert.equal(slotRecord(home, "demo@v-b").landing.state, "lost");
  const landed = runAll(home, [[["land", "approve", "demo@v-b"], null]]);
  assert.equal(landed.out[0].code, 0, landed.out[0].err);
  assert.match(landed.out[0].out, /^Landed demo@v-b/);
  assert.deepEqual([history(home)[0].summary, history(home)[0].approved], ["b, rebased", { from: "coordinator" }]);
});

test("a slot waiting behind a landing in progress is told its place, and lands by itself when its Turn comes on top", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  // Before landing holds while ~/.hold-land is there, so the first landing keeps the Turn until the test lets go.
  writeFileSync(join(checkout, "hold.mjs"), `import { existsSync } from "node:fs";\nwhile (existsSync(process.env.HOME + "/.hold-land")) await new Promise((r) => setTimeout(r, 50));\n`);
  writeFileSync(join(checkout, ".coordinator/settings.json"), JSON.stringify({ land: "push", pre_land: "hold.mjs" }));
  sh(home, "git add -A && git commit -q -m hold && git push -q origin main", checkout);
  const a = startSlot(home, "demo", "h-a");
  commit(home, a, "a");
  // b builds on a's work, so once a lands b is on top of main.
  const b = startSlot(home, "demo", "h-b");
  sh(home, "git reset -q --hard h-a", b);
  commit(home, b, "b");
  writeFileSync(join(home, ".hold-land"), "");
  const landingA = landAs(home, "demo@h-a");
  await until(home, (s) => s.queues?.demo?.turn?.slot === "demo@h-a", "a's Turn");
  const waits = await landAs(home, "demo@h-b");
  assert.equal(waits.code, 0, waits.err);
  assert.match(waits.out, /demo@h-b waits 1st in line to land in demo, behind demo@h-a\..*don't rebase now/);
  assert.equal(slotRecord(home, "demo@h-b").landing.state, "waiting");
  // Landing again while waiting keeps its place.
  assert.match((await landAs(home, "demo@h-b")).out, /waits 1st/);
  assert.equal(stateOf(home).queues.demo.waiting.length, 1);
  rmSync(join(home, ".hold-land"));
  assert.match((await landingA).out, /^Landed demo@h-a/);
  await until(home, (s) => !s.queues?.demo, "b's Turn to land");
  assert.equal(slotRecord(home, "demo@h-b").landing.state, "landed", "landed with no agent asked to do anything");
  assert.ok(onMain(home, "demo").includes("b.txt"));
});

test("a slot refused before it can land never joins the line; one refused at its Turn gives it up", async (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const a = startSlot(home, "demo", "r-a");
  writeFileSync(join(a, "loose.txt"), "x");
  const r = await landAs(home, "demo@r-a");
  assert.notEqual(r.code, 0);
  assert.match(r.err, /uncommitted changes/);
  assert.equal(stateOf(home).queues?.demo, undefined);
  // Holding the Turn to rebase, then refused: the Turn goes to the next slot.
  const b = startSlot(home, "demo", "r-b");
  commit(home, b, "b");
  startSlot(home, "demo", "r-c");
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "watch.put", kind: "queues", key: "demo", value: { turn: { slot: "demo@r-a", since: new Date().toISOString(), step: "rebase", pid: null, land: {} }, waiting: [{ slot: "demo@r-c", at: new Date().toISOString(), land: { summary: "c" } }] } }); console.log("{}");`);
  assert.match((await landAs(home, "demo@r-a")).err, /uncommitted changes/);
  // r-c's Turn was started (it has nothing to land, so it's refused in turn and the queue empties).
  await until(home, (s) => !s.queues?.demo, "the Turn to pass on");
});

test("a Turn whose landing stopped, or held to rebase past its time or with no agent, goes to the next slot", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  for (const x of ["s-a", "s-b", "s-c"]) startSlot(home, "demo", x);
  const r = node(home, `
    const { Landings, logStore } = await import(mod + "/hub/land.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const started = [], told = [];
    const l = new Landings(logStore(), { hc: () => "", tell: (to, m) => told.push(to + ": " + m), addressOf: () => "t1", startTurn: (s) => started.push(s) });
    const long = new Date(Date.now() - 31 * 60_000).toISOString();
    const put = (q) => hubLog().append({ type: "watch.put", kind: "queues", key: "demo", value: q });
    const waiting = [{ slot: "demo@s-c", at: long, land: { summary: "c" } }];
    put({ turn: { slot: "demo@s-a", since: new Date().toISOString(), step: "landing", pid: 999999, land: {} }, waiting });
    l.watch();
    const dead = { started: [...started], q: hubLog().state().queues.demo };
    put({ turn: { slot: "demo@s-b", since: long, step: "rebase", pid: null, land: {} }, waiting });
    l.watch();
    const late = { started: [...started], q: hubLog().state().queues.demo };
    const gone = new Landings(logStore(), { hc: () => "", tell: (to, m) => told.push(to + ": " + m), addressOf: () => null, startTurn: (s) => started.push(s) });
    put({ turn: { slot: "demo@s-b", since: new Date().toISOString(), step: "rebase", pid: null, land: {} }, waiting });
    gone.watch();
    const noAgent = { started: [...started], q: hubLog().state().queues.demo };
    const busy = new Landings(logStore(), { hc: () => "", tell: () => {}, addressOf: () => "t1", startTurn: (s) => started.push(s) });
    put({ turn: { slot: "demo@s-b", since: new Date().toISOString(), step: "rebase", pid: null, land: {} }, waiting });
    busy.watch();
    console.log(JSON.stringify({ dead, late, noAgent, kept: hubLog().state().queues.demo, told }));`);
  assert.deepEqual(r.dead.started, ["demo@s-c"]);
  assert.equal(r.dead.q.turn.slot, "demo@s-c");
  assert.deepEqual(r.dead.q.waiting, []);
  assert.deepEqual(r.late.started, ["demo@s-c", "demo@s-c"]);
  assert.deepEqual(r.noAgent.started.length, 3);
  assert.equal(r.kept.turn.slot, "demo@s-b", "a fresh rebase Turn with its agent running is kept");
  assert.match(r.told[0], /^demo@s-a: Your landing in demo stopped/);
  assert.match(r.told[1], /^demo@s-b: You held demo's Turn to rebase for 30 minutes/);
  assert.match(r.told[2], /^demo@s-b: You held demo's Turn to rebase with no agent running/);
});

test("withdraw takes a slot's landing out of the queue: out of Waiting, or its Turn given to the next slot; refused while it lands", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  for (const x of ["w-a", "w-b", "w-c"]) startSlot(home, "demo", x);
  const r = node(home, `
    const { Landings, logStore } = await import(mod + "/hub/land.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const started = [];
    const l = new Landings(logStore(), { hc: () => "", tell: () => {}, addressOf: () => null, startTurn: (s) => started.push(s) });
    const now = new Date().toISOString();
    const put = (q) => hubLog().append({ type: "watch.put", kind: "queues", key: "demo", value: q });
    const queue = () => hubLog().state().queues?.demo ?? null;
    const w = (slot) => ({ slot, at: now, land: { summary: slot } });
    put({ turn: { slot: "demo@w-a", since: now, step: "rebase", pid: null, land: {} }, waiting: [w("demo@w-b"), w("demo@w-c")] });
    const waiting = { was: l.withdraw("demo", "demo@w-b"), q: queue(), started: [...started] };
    const turn = { was: l.withdraw("demo", "demo@w-a"), q: queue(), started: [...started] };
    const none = l.withdraw("demo", "demo@w-a");
    put({ turn: { slot: "demo@w-c", since: now, step: "landing", pid: process.pid, land: {} }, waiting: [] });
    let refused = null;
    try { l.withdraw("demo", "demo@w-c"); } catch (e) { refused = e.message; }
    console.log(JSON.stringify({ waiting, turn, none, refused, landing: hubLog().state().slots["demo@w-b"].landing.state, still: queue() }));`);
  assert.deepEqual(r.waiting.was, { place: 1 });
  assert.deepEqual(r.waiting.q.waiting.map((x) => x.slot), ["demo@w-c"]);
  assert.equal(r.waiting.q.turn.slot, "demo@w-a", "the Turn untouched");
  assert.deepEqual(r.waiting.started, []);
  assert.deepEqual(r.turn.was, { turn: true });
  assert.equal(r.turn.q.turn.slot, "demo@w-c", "the next Waiting slot takes the Turn");
  assert.deepEqual(r.turn.started, ["demo@w-c"]);
  assert.equal(r.none, null, "a slot not in the queue");
  assert.match(r.refused, /demo@w-c is landing in demo now/);
  assert.equal(r.still.turn.slot, "demo@w-c", "a running landing keeps its Turn");
  assert.equal(r.landing, "withdrawn");
});

// `withdraw` on the agents' bus (`as` a slot) or the console's (null), as coord runs it.
const { TYPES, USER_TYPES } = await import(join(MOD, "hub/bus.js"));
const withdrawArgs = (as, body) => (as ? TYPES : USER_TYPES).withdraw.args(body);
const head = (w) => execFileSync("git", ["rev-parse", "HEAD"], { cwd: w, encoding: "utf8" }).trim();

test("a slot withdraws the land it sent: out of the queue, its branch untouched; one holding the Turn gives it to the next slot, whose landing starts", async (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const [, , c] = ["a", "b", "c"].map((x) => {
    const w = startSlot(home, "demo", `x-${x}`);
    commit(home, w, x);
    return w;
  });
  const was = head(c);
  const r = runAll(home, [
    [["land", "--summary", "a"], "demo@x-a"],
    [["land", "--summary", "b"], "demo@x-b"],
    [["land", "--summary", "c"], "demo@x-c"],
    [withdrawArgs("demo@x-c", {}), "demo@x-c"],
  ]);
  assert.match(r.out[0].out, /^Landed demo@x-a/);
  assert.match(r.out[2].out, /^demo@x-c waits 1st in line/);
  assert.equal(r.out[3].code, 0, r.out[3].err);
  assert.deepEqual(JSON.parse(r.out[3].out).withdrawn, [{ slot: "demo@x-c", repo: "demo", place: 1 }]);
  assert.deepEqual(r.sent, [], "a slot withdrawing its own is told only by the answer");
  const q = stateOf(home).queues.demo;
  assert.deepEqual([q.turn.slot, q.turn.step, q.waiting], ["demo@x-b", "rebase", []]);
  assert.equal(head(c), was, "its branch untouched");
  assert.ok(!onMain(home, "demo").includes("c.txt"));
  assert.equal(slotRecord(home, "demo@x-c").landing.state, "withdrawn");
  // c waits again; b, holding the Turn, withdraws: c's landing starts, and being behind a it holds the Turn to rebase.
  const again = runAll(home, [[["land", "--summary", "c"], "demo@x-c"], [withdrawArgs("demo@x-b", {}), "demo@x-b"]]);
  assert.deepEqual(JSON.parse(again.out[1].out).withdrawn, [{ slot: "demo@x-b", repo: "demo", turn: true }]);
  const s = await until(home, (s) => s.queues?.demo?.turn?.slot === "demo@x-c" && s.queues.demo.turn.step === "rebase", "c's Turn");
  assert.deepEqual(s.queues.demo.waiting, []);
  assert.ok(!onMain(home, "demo").includes("b.txt"), "b never landed");
});

test("a lead withdraws a follower's queued landing, or with all every follower's, each told; another group's slot and a landing now are left", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  for (const x of ["l-lead", "f-1", "f-2", "f-3"]) startSlot(home, "demo", x, "team");
  startSlot(home, "demo", "o-1");
  const now = new Date().toISOString();
  const w = (slot) => ({ slot, at: now, land: { summary: slot } });
  // f-2 lands right now (its process, pid 1, alive); the rest wait.
  node(home, `const { logStore } = await import(mod + "/hub/land.js"); logStore().put("queues", "demo", ${JSON.stringify({ turn: { slot: "demo@f-2", since: now, step: "landing", pid: 1, land: {} }, waiting: [w("demo@o-1"), w("demo@f-1"), w("demo@f-3")] })}); console.log("{}");`);
  const r = runAll(home, [
    [["group", "lead", "team", "demo@l-lead"], null],
    [withdrawArgs("demo@l-lead", { slot: "demo@o-1" }), "demo@l-lead"],
    [withdrawArgs("demo@f-1", { slot: "demo@f-3" }), "demo@f-1"],
    [withdrawArgs("demo@l-lead", { slot: "demo@f-1" }), "demo@l-lead"],
    [withdrawArgs("demo@l-lead", { all: true }), "demo@l-lead"],
  ]);
  assert.equal(r.out[0].code, 0, r.out[0].err);
  assert.match(r.out[1].err, /demo@o-1 isn't a follower of yours/);
  assert.match(r.out[2].err, /demo@f-3 isn't a follower of yours/);
  assert.deepEqual(JSON.parse(r.out[3].out).withdrawn, [{ slot: "demo@f-1", repo: "demo", place: 2 }]);
  const all = JSON.parse(r.out[4].out).withdrawn;
  assert.deepEqual(all.map((x) => x.slot), ["demo@f-2", "demo@f-3"]);
  assert.match(all[0].landing, /demo@f-2 is landing in demo now/);
  assert.equal(all[1].place, 2);
  const told = r.sent.filter((m) => !/lead/.test(m.split(":")[0]));
  assert.deepEqual(told.map((m) => m.split(" from ")[0]), ["demo@f-1", "demo@f-3"]);
  assert.match(told[0], /demo@l-lead, your lead, took your landing out of demo's Landing Queue; your branch is as it was\. Land again only when your lead says so\./);
  let q = stateOf(home).queues.demo;
  assert.deepEqual([q.turn.slot, q.waiting.map((x) => x.slot)], ["demo@f-2", ["demo@o-1"]], "the landing now and another group's slot left");
  // The user withdraws any slot's, from the console.
  const u = runAll(home, [[withdrawArgs(null, { slot: "demo@o-1" }), null]]);
  assert.deepEqual(JSON.parse(u.out[0].out).withdrawn, [{ slot: "demo@o-1", repo: "demo", place: 1 }]);
  assert.match(u.sent[0], /^demo@o-1 from coordinator: The user took your landing out of demo's Landing Queue; .* Land again only when the user says so\./);
  q = stateOf(home).queues.demo;
  assert.deepEqual(q.waiting, []);
});

// A stand-in gh answering a PR's view from ~/.pr.json and its update-branch from ~/.update ("ok" or "conflict").
function fakeGh(home) {
  const bin = join(home, "gh-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), `#!/bin/sh
echo "$*" >> "$HOME/.gh.log"
case "$*" in
  "pr create"*) echo https://github.com/o/demo/pull/7 ;;
  "pr view https://github.com/o/demo/pull/7 --json mergeable") echo '{"mergeable":"CONFLICTING"}' ;;
  "pr view https://"*) cat "$HOME/.pr.json" ;;
  "pr update-branch"*) [ "$(cat "$HOME/.update")" = ok ] || { echo "conflicts" >&2; exit 1; } ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(bin, "gh"), 0o755);
  return { ...env(home), PATH: `${bin}:${env(home).PATH}` };
}

test("a landing PR opens without a rebase, is marked behind its base once, and is updated only on the user's Update", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo", "pr");
  const w = startSlot(home, "demo", "p-a");
  commit(home, w, "a");
  // main moves on: the PR's branch is behind it.
  sh(home, "echo m > m.txt && git add m.txt && git commit -q -m m && git push -q origin main", checkout);
  const e = fakeGh(home);
  const run = (code) => JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const { Landings, logStore } = await import(${JSON.stringify(MOD + "/hub/land.js")});
    const told = [];
    const l = new Landings(logStore(), { hc: () => "", tell: (to, m) => told.push(to + ": " + m), addressOf: () => null });
    ${code}`], { env: e, encoding: "utf8" }).trim().split("\n").pop());
  const opened = run(`console.log(JSON.stringify(l.land({ slot: "demo@p-a", summary: "a" })));`);
  assert.equal(opened.url, "https://github.com/o/demo/pull/7");
  writeFileSync(join(home, ".pr.json"), JSON.stringify({ state: "OPEN", mergeStateStatus: "BEHIND", mergeable: "MERGEABLE" }));
  const watched = run(`l.watch(); l.watch(); const { hubLog } = await import(${JSON.stringify(MOD + "/worker/hub-log.js")}); console.log(JSON.stringify({ told, behind: hubLog().state().landings["demo@p-a"].behind }));`);
  assert.equal(watched.behind, true);
  assert.deepEqual(watched.told, [], "behind is shown, never told");
  assert.ok(!sh(home, "cat .gh.log", home).includes("update-branch"), "nothing updated until the user asks");
  writeFileSync(join(home, ".update"), "ok");
  const updated = run(`const r = l.update("demo@p-a"); const { hubLog } = await import(${JSON.stringify(MOD + "/worker/hub-log.js")}); console.log(JSON.stringify({ r, behind: hubLog().state().landings["demo@p-a"].behind }));`);
  assert.deepEqual([updated.r.updated, updated.behind], [true, false]);
  assert.match(sh(home, "cat .gh.log", home), /pr update-branch https:\/\/github.com\/o\/demo\/pull\/7/);
  writeFileSync(join(home, ".update"), "conflict");
  const conflict = run(`console.log(JSON.stringify({ r: l.update("demo@p-a"), told }));`);
  assert.equal(conflict.r.conflict, true);
  assert.match(conflict.told[0], /^demo@p-a: The user asked to update https:\/\/github.com\/o\/demo\/pull\/7 with main, and it conflicts: rebase onto origin\/main.*It will need review again\./);
  assert.equal(stateOf(home).queues?.demo, undefined, "a PR repo has no Landing Queue");
});

test("only the user updates a landing PR: coord land update is refused as a slot, and the console's update_pr runs it", (t) => {
  const home = scratch(t);
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const bus = await import(${JSON.stringify(MOD + "/hub/bus.js")});
    const run = async () => ({ code: 0, stdout: "{}", stderr: "" });
    const agent = await bus.handle("demo@t9", "update_pr", { slot: "demo@t9" }, run);
    console.log(JSON.stringify({ agent: agent.code, user: bus.USER_TYPES.update_pr.args({ slot: "demo@t9" }), offBus: bus.OFF_BUS["land update"] }));`], { env: env(home), encoding: "utf8" }).trim());
  assert.notEqual(r.agent, 0, "an agent's bus has no update_pr");
  assert.deepEqual(r.user, ["land", "update", "demo@t9", "--json"]);
  makeHub(home);
  const asSlot = execFileSync("sh", ["-c", `node ${JSON.stringify(join(MOD, "hub/hub-run.js"))} land update demo@t9 2>&1 || true`], { env: { ...env(home), COORD_AS_SLOT: "demo@t9" }, encoding: "utf8" });
  assert.match(asSlot, /Only the user updates a landing PR/);
});
