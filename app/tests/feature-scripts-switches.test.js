// A managed script's two switches, each the user's alone to set (shared/feature-scripts.js `asks`): `run`, each run waits
// for their click, which covers that run with those arguments; and `output`, a run's output waits for them to share it
// with the agent or keep it private, the agent told meanwhile only that it ran and whether it succeeded. Either is on
// without the other, for `script`, a Script Step and (the output alone) a landing's scripts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { textOf, find } from "gpui-kit";
import { scratch, makeHub, makeRepo, startSlot, coord, node, sh, env, slotRecord } from "./helpers.js";
import { withLandings, gh } from "./landing-helpers.js";
import { SLOT, slotView } from "./feature-helpers.js";
import { CONTENT, hash, run, change, answer, to, taskOf, askAs } from "./scripts-helpers.js";

// Notes each run in ~/ran.txt, and prints row42, which nothing else says, its content included.
const POST = `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(process.env.HOME + "/ran.txt", args.join(" ") + "\\n");
for (let i = 0; i < (args[0] === "big" ? 3000 : 1); i++) console.log("row" + (40 + 2), process.env.API_KEY, args.join(" "));
if (args[0] === "fail") process.exit(3);
`;
const POST2 = `${POST}// changed\n`;
const approve = (name, content, path = `${name}.mjs`) => [change({ propose: { name, path, content, hash: hash(content), description: "Posts it" } }), change({ approve: { name, hash: hash(content) } })];
const switches = (asks, name = "post") => change({ switch: { name, ...asks } });
// The hub with post approved and its switches as given.
const POSTING = (asks) => [...approve("post", POST), switches(asks)];
const script = (...args) => ["bus", "script", { name: "post", args }];
const action = (name, input, slot = SLOT) => ["user", ["feature", "scripts", slot, "--action", name], JSON.stringify(input)];
const once = (address, args, h = hash(POST), slot = SLOT) => action("once", { address, hash: h, args }, slot);
const output = (address, slot = SLOT) => action("output", { address }, slot);
const share = (address, yes, slot = SLOT) => action("share", { address, share: yes }, slot);
const runsOf = (r) => (existsSync(join(r.home, "ran.txt")) ? readFileSync(join(r.home, "ran.txt"), "utf8").split("\n").slice(0, -1) : []);
const STATE = ".local/state/coordinator";
const walk = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)])) : []);
// Every file of coord's on the hub that holds the output, but where it's held for the user, and those holding it there.
const LOOK = ["js", `const { existsSync, readdirSync, readFileSync, statSync } = await import("node:fs"); const { homedir } = await import("node:os");
  const walk = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(dir + "/" + e.name) : [dir + "/" + e.name])) : []);
  const all = walk(homedir() + "/${STATE}"); const held = all.filter((f) => f.includes("/hub/held/"));
  return { leaks: all.filter((f) => !held.includes(f) && readFileSync(f, "utf8").includes("row42")), held: held.map((f) => (statSync(f).mode & 0o777).toString(8)) };`];
// A task of the slot's Runbook's own, Coordinator's to run, run as the hub launches it.
const stepped = (item) => [["js", `(await import(mod + "/hub/feature-runbook.js")).setLaunch(() => {});`], ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ add: item })]]];
const launched = (address) => ["user", ["feature", "runbook", SLOT, "--action", "run"], JSON.stringify({ address })];
const POSTS = (...args) => ({ id: "post", kind: "script", text: "Post it.", with: { script: "post", args } });
const waits = ["js", `const { scriptTasks } = await import(mod + "/shared/feature-scripts.js"); const { asksUser } = await import(mod + "/shared/waits.js"); const s = hubLog().state(); return scriptTasks(s).filter((w) => asksUser(s, w.slot, w.step)).map((w) => w.step.address);`];
// What everything the slot's agent could see says: its answers, its messages and its slot's Runbook.
const seen = (r) => JSON.stringify([r.results.filter((x) => x?.stdout !== undefined), to(r, SLOT), r.slots]);

test("asked before it runs: `script` stops at a task showing the run's arguments, runs once on the user's click for exactly that run, and never on a decline", (t) => {
  const r = run(t, [
    ...POSTING({ run: true }),
    script("prod", "now"),
    waits,
    ["js", "return (await import('node:fs')).existsSync(process.env.HOME + '/ran.txt');"],
    once("script", ["test"]),
    once("script", ["prod", "now"], hash(CONTENT)),
    once("script", ["prod", "now"]),
    once("script", ["prod", "now"]),
    script("again"),
    action("once", { address: "script-2", decline: true }),
  ]);
  const asked = answer(r, 3);
  assert.deepEqual([asked.script, asked.asked, asked.task, asked.output], ["demo/post", true, "script", undefined]);
  assert.match(asked.said, /the user is asked before each run/i);
  assert.equal(r.slots[SLOT].sections[""][0].add.text, "Run demo/post with prod now");
  assert.deepEqual(r.results[4], ["script"]);
  assert.equal(r.results[5], false, "nothing ran yet");
  for (const i of [6, 7]) assert.match(r.results[i].stderr, /changed since it was shown/);
  answer(r, 8);
  assert.notEqual(r.results[9].code, 0, "a second click runs nothing");
  assert.deepEqual(runsOf(r), ["prod now"], "run once");
  assert.deepEqual([taskOf(r).state, taskOf(r).result], ["done", "row42 [API_KEY] prod now"]);
  assert.deepEqual([taskOf(r, "script-2").state, taskOf(r, "script-2").result], ["done", undefined]);
  assert.match(taskOf(r, "script-2").note, /declined it, so it didn't run/);
  assert.match(to(r, SLOT).at(-1), /declined it, so it didn't run/);
});

test("asked before it runs: a Script Step waits the same way, runs once on the user's click, and fails on a decline", (t) => {
  const start = [...POSTING({ run: true }), ...stepped(POSTS("prod")), launched("post"), waits];
  const yes = run(t, [...start, once("post", ["prod"]), once("post", ["prod"])]);
  assert.deepEqual(yes.results[6], ["post"]);
  assert.equal(taskOf(yes, "post").state, "done", JSON.stringify(yes.results.slice(5)));
  assert.equal(taskOf(yes, "post").result, "row42 [API_KEY] prod");
  assert.notEqual(yes.results[8].code, 0);
  assert.deepEqual(runsOf(yes), ["prod"]);
  const no = run(t, [...start, action("once", { address: "post", decline: true })]);
  assert.deepEqual(runsOf(no), []);
  assert.match(taskOf(no, "post").failed[0].why, /declined/);
  assert.equal(taskOf(no, "fix-1").state ?? taskOf(no, Object.keys(no.slots[SLOT].states).find((a) => a.startsWith("fix-"))).state, "running", "the agent's to sort out");
});

test("asked before the agent sees the output: `script` runs at once and says only that it ran and succeeded; the user reads it whole, and Share gives it as the task's result", (t) => {
  const r = run(t, [...POSTING({ output: true }), script("prod"), waits, LOOK, output("script"), ["bus", "slot", {}], ["bus", "read", {}], share("script", true), LOOK]);
  const ran = answer(r, 3);
  assert.deepEqual([ran.ok, ran.status, ran.task, ran.output], [true, 0, "script", undefined]);
  assert.deepEqual(runsOf(r), ["prod"], "it ran at once");
  assert.deepEqual(r.results[4], ["script"]);
  assert.deepEqual(r.results[5], { leaks: [], held: ["600"] }, "only in its private file");
  const shown = answer(r, 6);
  assert.deepEqual([shown.output, shown.ok], ["row42 [API_KEY] prod", true], "its secrets masked already");
  for (const i of [3, 7, 8]) assert.ok(!r.results[i].stdout.includes("row42"), `the agent's answer ${i}`);
  answer(r, 9);
  assert.deepEqual([taskOf(r).state, taskOf(r).note, taskOf(r).result], ["done", "It succeeded.", "row42 [API_KEY] prod"]);
  assert.ok(to(r, SLOT).at(-1).includes("row42 [API_KEY] prod"), "told to the agent");
  assert.deepEqual(r.results[10].held, [], "its file gone once decided");
});

test("Keep private: the agent never gets a word of the output, of a run that succeeded, failed or printed more than a message holds", (t) => {
  for (const [arg, how] of [["prod", /succeeded/], ["fail", /failed \(exit status 3\)/], ["big", /succeeded/]]) {
    const r = run(t, [...POSTING({ output: true }), script(arg), LOOK, share("script", false), LOOK]);
    assert.equal(answer(r, 3).ok, arg !== "fail");
    assert.deepEqual([r.results[4], r.results[6]], [{ leaks: [], held: ["600"] }, { leaks: [], held: [] }], arg);
    assert.deepEqual([taskOf(r).state, taskOf(r).result], ["done", undefined]);
    assert.match(taskOf(r).note, how);
    assert.match(taskOf(r).note, /kept its output private/);
    assert.ok(!seen(r).includes("row42"), arg);
  }
});

test("an output too long for a message is shared as it would have been: whole in a file on the slot's machine, made only then", (t) => {
  const r = run(t, [...POSTING({ output: true }), script("big"), output("script"), share("script", true)]);
  assert.equal(answer(r, 4).output.split("\n").length, 3000, "the user reads every line");
  const m = /kept whole in (\S+\.txt)/.exec(taskOf(r).note);
  assert.ok(m, taskOf(r).note);
  assert.equal(readFileSync(m[1], "utf8").trimEnd().split("\n").length, 3000);
});

test("a Script Step whose output waits isn't finished, so nothing after it starts; shared it ends as it would have, a failed one in its fix Step; kept private, with no result and no text", (t) => {
  const after = (n) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ add: { id: "after", kind: "work", text: "Use {post.result}." } })], n];
  const go = (arg, yes) => run(t, [...POSTING({ output: true }), ...stepped(POSTS(arg)), after(), launched("post"), waits, LOOK, ["bus", "step", {}], ["js", "return hubLog().state().slots['demo@t1'].plugins.runbook.states;"], share("post", yes), LOOK]);
  const shared = go("prod", true);
  assert.deepEqual(shared.results[7], ["post"]);
  assert.deepEqual(shared.results[8], { leaks: [], held: ["600"] });
  assert.match(shared.results[9].stdout, /ran and succeeded/, "its agent told that much");
  assert.ok(!shared.results[9].stdout.includes("row42"));
  assert.deepEqual([shared.results[10].post.state, shared.results[10].after], ["running", undefined]);
  assert.deepEqual([taskOf(shared, "post").state, taskOf(shared, "post").result, taskOf(shared, "after").state], ["done", "row42 [API_KEY] prod", "running"]);
  assert.ok(to(shared, SLOT).at(-1).includes("Use row42 [API_KEY] prod."));

  const kept = go("prod", false);
  assert.deepEqual([taskOf(kept, "post").state, taskOf(kept, "post").result, taskOf(kept, "after").state], ["done", undefined, "running"]);
  assert.ok(!seen(kept).includes("row42"));

  const failed = go("fail", true);
  assert.match(taskOf(failed, "post").failed[0].why, /failed \(exit status 3\)[\s\S]*row42 \[API_KEY\] fail/);
  const quiet = go("fail", false);
  assert.match(taskOf(quiet, "post").failed[0].why, /failed \(exit status 3\)[\s\S]*kept its output private/);
  assert.ok(!seen(quiet).includes("row42"));
  assert.deepEqual(quiet.results.at(-1), { leaks: [], held: [] });
  for (const r of [shared, kept, failed, quiet]) assert.equal(runsOf(r).length, 1, "never run again to show it");
});

test("both on: one click before it runs and another before the agent sees its output; both off, it runs and answers as it always did", (t) => {
  const r = run(t, [...POSTING({ run: true, output: true }), script("prod"), once("script", ["prod"]), waits, LOOK, share("script", true), switches({ run: false, output: false }), script("free")]);
  assert.equal(answer(r, 3).asked, true);
  answer(r, 4);
  assert.deepEqual(r.results[5], ["script"], "it waits again, for its output");
  assert.deepEqual(r.results[6], { leaks: [], held: ["600"] });
  assert.equal(taskOf(r).result, "row42 [API_KEY] prod");
  assert.equal(answer(r, 9).output, "row42 [API_KEY] free");
  assert.deepEqual(runsOf(r), ["prod", "free"]);
});

test("only the user sets a switch, or decides a run or an output; a script's switches stay as its content changes, and approving new content runs nothing that asks first", (t) => {
  const asAgent = (args, input) => ["js", `return go(${JSON.stringify(args)}, ${JSON.stringify(SLOT)}, ${JSON.stringify(input)});`];
  const r = run(t, [
    ...POSTING({ run: true, output: true }),
    asAgent(["feature", "scripts", "demo", "--change", JSON.stringify({ switch: { name: "post", run: false, output: false } })]),
    script("prod"),
    asAgent(["feature", "scripts", SLOT, "--action", "once"], JSON.stringify({ address: "script", hash: hash(POST), args: ["prod"] })),
    once("script", ["prod"]),
    asAgent(["feature", "scripts", SLOT, "--action", "output"], JSON.stringify({ address: "script" })),
    asAgent(["feature", "scripts", SLOT, "--action", "share"], JSON.stringify({ address: "script", share: true })),
    asAgent(["feature", "runbook", SLOT, "--change", JSON.stringify({ close: "script", result: "x" })]),
    share("script", false),
    ["js", `(await import("node:fs")).writeFileSync(process.env.HOME + "/.herdr/worktrees/demo/t1/tools/post.mjs", ${JSON.stringify(POST2)});`],
    ["bus", "script", { name: "post", path: "tools/post.mjs", args: ["new"] }],
    change({ approve: { name: "post", hash: hash(POST2) } }),
    waits,
    ["js", "return (await import('node:fs')).readFileSync(process.env.HOME + '/ran.txt', 'utf8');"],
    once("script-2", ["new"], hash(POST2)),
    ["user", ["feature", "scripts", "demo", "--action", "write"], JSON.stringify({ name: "post", kind: "node", content: POST })],
    ["bus", "scripts", {}],
  ]);
  for (const i of [3, 5, 7, 8]) assert.match(r.results[i].stderr, /Only the user can/, `call ${i}`);
  assert.match(r.results[9].stderr, /waits for the user to read/, "nor is it closed past them");
  answer(r, 4);
  assert.deepEqual(r.repos.demo.scripts.items[0].asks, { run: true, output: true });
  assert.deepEqual(r.results[14], ["script-2"], "approved, its run still asks");
  assert.equal(r.results[15], "prod\n", "approving ran nothing");
  assert.deepEqual(runsOf(r), ["prod", "new"]);
  assert.deepEqual(answer(r, 18).scripts[0].asks_user, ["before it runs", "before you see its output"], "an agent sees it in `scripts`");
});

test("an output nothing waits on any more, its slot gone, is deleted from the hub", (t) => {
  const r = run(t, [...POSTING({ output: true }), script("prod"), LOOK, ["js", `(await import(mod + "/worker/groups.js")).dropSlot("demo@t1");
    const { utimesSync, readdirSync } = await import("node:fs"); const dir = process.env.HOME + "/${STATE}/hub/held";
    for (const f of readdirSync(dir)) utimesSync(dir + "/" + f, new Date(0), new Date(0));
    (await import(mod + "/hub/feature-scripts.js")).watcher(() => {})({ state: hubLog().state(), now: Date.now() });`], LOOK]);
  assert.deepEqual(r.results[4].held, ["600"]);
  assert.deepEqual(r.results[6].held, []);
});

test("an agent's own tools are kept out of where outputs are held", async () => {
  const src = readFileSync(new URL("../mods/coordinator/worker/launch.js", import.meta.url), "utf8");
  assert.ok(src.includes("~/.local/state/coordinator/hub/held/**"));
});

// A repo of the hub's whose script `file` runs at `phase` of a landing, approved with its output asked for, and a slot
// with a commit to land.
function landing(t, land, setting, file, content) {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo", land);
  writeFileSync(join(checkout, file), content, { mode: 0o755 });
  sh(home, `git add ${file} && git commit -q -m script && git push -q origin main`, checkout);
  const cwd = startSlot(home, "demo", "t1");
  sh(home, "git commit -q --allow-empty -m work", cwd);
  for (const args of [["repo", "set", "demo", setting, file], ["feature", "scripts", "demo", "--change", JSON.stringify({ propose: { name: "check", path: file, content, hash: hash(content) } })], ["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name: "check", hash: hash(content) } })], ["feature", "scripts", "demo", "--change", JSON.stringify({ switch: { name: "check", run: true, output: true } })]]) {
    const r = coord(home, args);
    assert.equal(r.code, 0, r.err);
  }
  return { home, cwd };
}
const PRINTS = (code) => `#!/bin/sh\necho "row$((40 + 2)) $COORD_PHASE"\nexit ${code}\n`;
const heldIn = (home) => walk(join(home, STATE, "hub/held"));
const leaksIn = (home) => walk(join(home, STATE)).filter((f) => !f.includes("/hub/held/") && readFileSync(f, "utf8").includes("row42"));
const sharedIn = (home, address) => node(home, `const { runHere } = await import(mod + "/worker/coord.js");
  console.log(JSON.stringify(await runHere(["feature", "scripts", ${JSON.stringify(SLOT)}, "--action", "share"], { as: null, input: ${JSON.stringify(JSON.stringify({ address, share: true }))}, methods: { send: () => ({ state: "delivered" }) } })));`);

test("a landing runs its scripts without asking; a failed Before landing one stops it saying no more than that, its output waiting for the user", (t) => {
  const { home, cwd } = landing(t, "push", "--pre-land", "check.sh", PRINTS(1));
  const r = coord(home, ["land"], cwd);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /Before landing \(check\.sh\) failed, so nothing was pushed/);
  assert.ok(!`${r.out}${r.err}`.includes("row42"), r.err);
  assert.deepEqual([leaksIn(home), heldIn(home).length], [[], 1]);
  const [address, s] = Object.entries(slotRecord(home, SLOT).plugins.runbook.states).find(([, s]) => s.waiting?.output);
  assert.equal(s.waiting.ok, false);
  const yes = sharedIn(home, address);
  assert.equal(yes.code, 0, yes.stderr);
  assert.equal(slotRecord(home, SLOT).plugins.runbook.states[address].result, "row42 before");
});

test("a failed After landing script's output waits for the user too, neither the slot nor the user's messages holding it", (t) => {
  const { home, cwd } = landing(t, "push", "--post-land", "check.sh", PRINTS(1));
  const r = coord(home, ["land"], cwd);
  assert.equal(r.code, 0, r.err);
  assert.ok(!`${r.out}${r.err}`.includes("row42"));
  assert.deepEqual([leaksIn(home), heldIn(home).length], [[], 1]);
  assert.ok(Object.values(slotRecord(home, SLOT).plugins.runbook.states).some((s) => s.waiting?.output));
});

test("a During landing script never asks: what's kept of its last run is only whether it succeeded", (t) => {
  const { home, cwd } = landing(t, "pr", "--during-land", "check.sh", PRINTS(0));
  const bin = gh(home, { state: "OPEN" });
  const during = withLandings(home, `await l.land({ cwd: ${JSON.stringify(cwd)} }); await l.watch(); console.log(JSON.stringify(store.landings["demo@t1"].during));`, bin);
  assert.deepEqual([during.ok, during.output], [true, null]);
  assert.equal(heldIn(home).length, 0);
});

const AT = "2026-12-27T10:00:00.000Z";
const POOL = (asks) => ({ repos: ["org/demo"], imported: ["script-asks"], repoPlugins: { demo: { plugins: { scripts: { items: [{ name: "post", approved: { path: "post.mjs", hash: "a".repeat(64), content: POST, description: "Posts it", args: "<env>", at: AT }, ...(asks ? { asks } : {}) }] } } } } });
const waiting = (state, more = {}) => ({ runbook: { template: null, held: false, next: 9, copies: {}, sections: { "": [{ add: { id: "script", kind: "wait", text: "Run demo/post with prod", with: { for: "script", script: "demo/post", args: ["prod"], approved: true }, beside: true }, after: null, by: SLOT, at: AT }] }, states: { script: { state: "running", at: AT, ...state } }, ...more } });
const last = (v) => v.calls.filter((c) => c[0] === "feature").at(-1).filter((a) => a !== "--json");

test("the user's two switches on a script's page in the Scripts popup, each set alone", async () => {
  const v = await slotView({}, { state: POOL({ run: true }) });
  const list = v.popup({ dialog: "scripts", script: "demo/post" });
  const text = textOf(list.render(v.cx));
  for (const want of ["Ask me before it runs", "Ask me before the agent sees its output", "Only you can change these."]) assert.ok(text.includes(want), `${want} in ${text}`);
  find(list.render(v.cx), "scripts-asks-output").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(last(v), ["feature", "scripts", "demo", "--change", JSON.stringify({ switch: { name: "post", output: true } })]);
  find(list.render(v.cx), "scripts-asks-run").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(last(v), ["feature", "scripts", "demo", "--change", JSON.stringify({ switch: { name: "post", run: false } })]);
});

test("a run waiting for the user: Review shows the script and that run's arguments, Run once sends exactly what's shown, and Decline", async () => {
  const v = await slotView(waiting({}), { state: POOL({ run: true }) });
  find(v.view.render(v.theme), "slot-step-script-review").handlers.on_click(null, v.cx);
  const p = v.popup(v.fake.overlays.at(-1).props);
  const text = textOf(p.render(v.cx));
  for (const want of ["demo/post", `${SLOT} asks to run it with prod.`, "Approved: post.mjs", "this one run"]) assert.ok(text.includes(want), `${want} in ${text}`);
  assert.ok(!find(p.render(v.cx), "script-review-approve"), "nothing of its content to approve");
  find(p.render(v.cx), "script-review-once").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(last(v), ["feature", "scripts", SLOT, "--action", "once"]);
  assert.deepEqual(JSON.parse(v.calls.at(-1).input), { address: "script", hash: "a".repeat(64), args: ["prod"] });
  const again = v.popup({ dialog: "script-review", slot: SLOT, address: "script" });
  find(again.render(v.cx), "script-review-decline").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(JSON.parse(v.calls.at(-1).input), { address: "script", decline: true });
});

test("approving new content that asks before each run: the same popup then shows that run, and closes once it's declined", async () => {
  const pool = POOL({ run: true });
  const item = pool.repoPlugins.demo.plugins.scripts.items[0];
  const { approved } = item;
  const start = { ...pool, repoPlugins: { demo: { plugins: { scripts: { items: [{ ...item, approved: undefined, proposed: { ...approved, by: SLOT } }] } } } } };
  const ask = waiting({});
  delete ask.runbook.sections[""][0].add.with.approved;
  const v = await slotView(ask, { state: start });
  const p = v.popup({ dialog: "script-review", slot: SLOT, address: "script" });
  assert.ok(textOf(p.render(v.cx)).includes("Ask me before it runs"), "its switches are set there too");
  find(p.render(v.cx), "script-review-approve").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.equal(v.fake.closed.length, 0, "it stays for the run");
  // The hub's Event, which the popup's own following brings.
  v.fake.hubEvents.push({ type: "plugin.changed", repo: "demo", feature: "scripts", change: { approve: { name: "post", hash: approved.hash } }, by: null, at: AT, seq: v.fake.hubState.seq + 1 });
  v.cx.tick();
  await v.cx.settle();
  // One view asks for them all; the rest are told at their next tick.
  v.cx.tick();
  await v.cx.settle();
  assert.ok(textOf(p.render(v.cx)).includes("this one run"), textOf(p.render(v.cx)));
  find(p.render(v.cx), "script-review-decline").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(JSON.parse(v.calls.at(-1).input), { address: "script", decline: true });
  assert.equal(v.fake.closed.length, 1);
});

test("an output waiting for the user: Review shows it whole, read from the hub, with Share and Keep private; a refusal stays in the popup", async () => {
  let refuse = null;
  const v = await slotView(waiting({ waiting: { output: "o1", ok: true, status: 0 } }), { state: POOL({ output: true }), answer: (args) => {
    if (refuse && args.includes("share")) throw new Error(refuse);
    return args.includes("output") ? { output: "row42 [API_KEY] prod", ok: true, status: 0 } : {};
  } });
  assert.ok(textOf(find(v.view.render(v.theme), "slot-step-script")).includes("Run demo/post with prod"));
  find(v.view.render(v.theme), "slot-step-script-review").handlers.on_click(null, v.cx);
  const p = v.popup(v.fake.overlays.at(-1).props);
  await v.cx.settle();
  const text = textOf(p.render(v.cx));
  for (const want of ["Output of demo/post", "with prod", "It succeeded", "hasn't seen", "row42 [API_KEY] prod"]) assert.ok(text.includes(want), `${want} in ${text}`);
  refuse = "The hub said no.";
  find(p.render(v.cx), "script-review-private").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.ok(textOf(p.render(v.cx)).includes("The hub said no."));
  refuse = null;
  find(p.render(v.cx), "script-review-share").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(last(v), ["feature", "scripts", SLOT, "--action", "share"]);
  assert.deepEqual(JSON.parse(v.calls.at(-1).input), { address: "script", share: true });
  assert.equal(v.fake.closed.length, 1, "decided, it closes");
});
