// Landing a slot on a machine that isn't the hub: the hub lands it, asking the slot's machine for each git step
// (coord step <name> there), and keeps the record, the issue, the history and the PR it watches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, coord, json, sh, env, MOD, slotRecord, node, setHub } from "./helpers.js";

// Landings on the hub, the slot recorded on machine "mini", whose steps run here (the same disk) and are logged.
const onMini = (home, code, bin) =>
  JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const { Landings } = await import(${JSON.stringify(MOD + "/hub/land.js")});
    const { here } = await import(${JSON.stringify(MOD + "/worker/steps.js")});
    const { writeSlot, readSlot } = await import(${JSON.stringify(MOD + "/worker/records.js")});
    const store = { landings: {}, stuck: {}, save() {} };
    const told = [], asked = [];
    const logged = (machine) => Object.fromEntries(Object.entries(here).map(([k, f]) => [k, (p) => { asked.push({ machine, step: k, cwd: p.cwd ?? null, name: p.name ?? null, mine: p.mine ?? null }); return f(p); }]));
    const l = new Landings(store, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null, stepsFor: (m) => logged(m) });
    ${code}`], { env: { ...env(home), PATH: `${bin ? bin + ":" : ""}${env(home).PATH}` }, encoding: "utf8" }).trim().split("\n").pop());

test("the hub lands a slot on another machine: its git work is done there, the record kept on the hub", (t) => {
  const home = scratch(t);
  makeHub(home);
  setHub(home, { machines: ["mini"] });
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t5");
  sh(home, "git commit -q --allow-empty -m 'Do it'", demo);
  const r = onMini(home, `
    writeSlot("demo@t5", { machine: "mini" });
    const landed = l.land({ slot: "demo@t5", summary: "Does it" });
    console.log(JSON.stringify({ landed, asked, record: readSlot("demo@t5") }));`);
  assert.equal(r.landed.method, "push");
  assert.deepEqual(r.asked.map((a) => [a.machine, a.step]), [["mini", "check"], ["mini", "work"], ["mini", "fastForward"]]);
  assert.equal(r.asked[0].cwd, null, "the machine finds the worktree itself");
  assert.equal(r.asked[0].name, "demo@t5");
  assert.deepEqual(r.asked[0].mine, {}, "the user's own settings for the repo, from the hub");
  assert.equal(r.record.landing.state, "landed");
  assert.equal(sh(home, "git rev-parse --short origin/main", demo).trim(), r.landed.commit);
});

test("a landing PR of a slot on another machine is watched from the hub, gh asked there", (t) => {
  const home = scratch(t);
  makeHub(home);
  setHub(home, { machines: ["mini"] });
  makeRepo(home, "demo", "pr");
  const demo = startSlot(home, "demo", "t6");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const bin = join(home, "gh-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), `#!/bin/sh\ncase "$*" in "pr create"*) echo https://github.com/o/demo/pull/6 ;; "pr view https://"*) echo '{"state":"MERGED","title":"work","mergeCommit":{"oid":"abcdef1234"}}' ;; *) exit 1 ;; esac\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const r = onMini(home, `
    writeSlot("demo@t6", { machine: "mini" });
    const opened = l.land({ slot: "demo@t6", summary: "s" });
    const kept = store.landings["demo@t6"];
    l.watch();
    console.log(JSON.stringify({ opened, kept, asked, left: Object.keys(store.landings), record: readSlot("demo@t6") }));`, bin);
  assert.equal(r.opened.url, "https://github.com/o/demo/pull/6");
  assert.equal(r.kept.machine, "mini");
  assert.deepEqual(r.asked.map((a) => [a.machine, a.step]), [["mini", "check"], ["mini", "work"], ["mini", "pr"], ["mini", "settings"], ["mini", "fastForward"]]);
  assert.deepEqual(r.left, []);
  assert.equal(r.record.landing.state, "landed");
});

test("coord step runs one step of a slot's local work on its machine, its JSON in and out; others are refused", (t) => {
  const home = scratch(t);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t7");
  sh(home, "git commit -q --allow-empty -m 'Do it'", demo);
  const r = coord(home, ["step", "work"], home, JSON.stringify({ name: "demo@t7", mine: {} }));
  assert.equal(r.code, 0, r.err);
  const out = JSON.parse(r.out);
  assert.equal(out.method, "push");
  assert.equal(out.title, "Do it");
  assert.equal(sh(home, "git rev-parse --short origin/main", demo).trim(), out.commit);
  assert.match(coord(home, ["step", "toString"], home, "{}").err, /no step toString/);
  assert.match(coord(home, ["step", "work"], home, JSON.stringify({ name: "demo@t7", mine: {} })).err, /Nothing to land/);
});

test("agents land, push, open work PRs and add secrets on the bus, each run on the hub as their slot", async (t) => {
  const home = scratch(t);
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const bus = await import(${JSON.stringify(MOD + "/hub/bus.js")});
    const ran = [];
    const run = async (args, env) => { ran.push(args.join(" ")); return { code: 0, stdout: "", stderr: "" }; };
    await bus.handle("demo@t8", "push", {}, run);
    await bus.handle("demo@t8", "pr", { title: "Preview" }, run);
    await bus.handle("demo@t8", "secrets", {}, run);
    await bus.handle("demo@t8", "secret", { name: "STRIPE_KEY" }, run);
    await bus.handle("demo@t8", "paused", {}, run);
    console.log(JSON.stringify(ran));`], { env: env(home), encoding: "utf8" }).trim());
  assert.deepEqual(r, ["push --slot demo@t8", "pr --slot demo@t8 --title Preview", "secrets demo@t8 --json", "secrets add STRIPE_KEY --slot demo@t8", "paused"]);
  // coord land off the hub is refused: agents land on the bus.
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t8");
  assert.match(coord(home, ["land", "--summary", "s"], demo).err, /agents land with land on the bus/);
});

test("land on the bus runs coord land as the asking slot", async (t) => {
  const home = scratch(t);
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const bus = await import(${JSON.stringify(MOD + "/hub/bus.js")});
    const ran = [];
    const run = async (args, env) => { ran.push({ args, env }); return { code: 0, stdout: "", stderr: "" }; };
    await bus.handle("demo@t9", "land", { summary: "Does it", more: true }, run);
    const bad = await bus.handle("demo@t9", "land", { summary: "s", more: "yes" }, run);
    console.log(JSON.stringify({ ran, bad }));`], { env: env(home), encoding: "utf8" }).trim());
  assert.deepEqual(r.ran, [{ args: ["land", "--summary", "Does it", "--more"], env: { COORD_AS_SLOT: "demo@t9" } }]);
  assert.match(r.bad.stderr, /more is true or false/);
});

test("off the hub, coord does its local work and never starts a server; an agent's start labels its own terminal from its launch file", (t) => {
  const home = scratch(t);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t10");
  env(home);
  writeFileSync(join(home, ".test-bin/hc"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${home}/hc.log"\n`);
  chmodSync(join(home, ".test-bin/hc"), 0o755);
  writeFileSync(join(home, ".test-bin/claude"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(home, ".test-bin/claude"), 0o755);
  assert.match(coord(home, ["send", "user", "hi"]).err, /isn't the hub/);
  const dir = join(home, ".local/state/coordinator/launch/demo/t10");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "launch.json"), JSON.stringify({ slot: { repo: "demo", group: "t10" }, full: "org/demo", mine: [], settings: {}, lead: "", first: "", hub: null, token: "x", stage: { name: "building", text: "the thing" } }));
  const r = execFileSync("node", [join(MOD, "worker/coord.js"), "agent"], { cwd: demo, env: { ...env(home), HC_TERMINAL_ID: "t5" }, encoding: "utf8" });
  const log = readFileSync(join(home, "hc.log"), "utf8");
  assert.match(log, /^label t5 coord\.stage=building coord\.stage_text=the thing coord\.slot=demo@t10$/m);
  assert.ok(!/^run /m.test(log), "no server started");
});

test("a landing PR opened on the hub keeps its summary while watched, for the history once it merges", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo", "pr");
  const demo = startSlot(home, "demo", "t12");
  sh(home, "git commit -q --allow-empty -m work", demo);
  env(home);
  writeFileSync(join(home, ".test-bin/gh"), `#!/bin/sh\ncase "$*" in "pr create"*) echo https://github.com/o/demo/pull/12 ;; *) exit 1 ;; esac\n`);
  chmodSync(join(home, ".test-bin/gh"), 0o755);
  const r = coord(home, ["land", "--summary", "Does it", "--title", "Do it"], demo);
  assert.equal(r.code, 0, r.err);
  const kept = node(home, `const { logStore } = await import(mod + "/hub/land.js"); console.log(JSON.stringify(logStore().get().landings));`)["demo@t12"];
  assert.equal(kept.url, "https://github.com/o/demo/pull/12");
  assert.deepEqual(kept.summary, { title: "Do it", summary: "Does it", built: null, challenges: null });
});

test("coord land lands in a process of its own, never the hub's server, and the watcher settles PRs the same way; the store they share keeps every change", async (t) => {
  const home = scratch(t);
  makeHub(home);
  setHub(home, { machines: ["mini"] });
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t11");
  sh(home, "git commit -q --allow-empty -m 'Do it'", demo);
  // No server runs: a landing needs none.
  const r = coord(home, ["land", "--summary", "Does it"], demo);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^Landed demo@t11 at \w+/);
  assert.equal(slotRecord(home, "demo@t11").landing.state, "landed");
  // The watcher, a process of its own, settles a merged PR and lets it go.
  const bin = join(home, "gh-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "gh"), `#!/bin/sh\ncase "$*" in "pr view https://"*) echo '{"state":"MERGED","title":"x","mergeCommit":{"oid":"abcdef1"}}' ;; *) exit 1 ;; esac\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const watched = () => node(home, `const { logStore } = await import(mod + "/hub/land.js"); console.log(JSON.stringify(logStore().get().landings));`);
  node(home, `const { logStore } = await import(mod + "/hub/land.js"); logStore().put("landings", "demo@t11", ${JSON.stringify({ url: "https://github.com/o/demo/pull/9", machine: null, checkout: join(home, "Development/repos/org/demo"), base: "main", more: false, told: {}, repo: "demo" })}); console.log("{}");`);
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "landings", "watch"], { cwd: home, env: { ...env(home), PATH: `${bin}:${env(home).PATH}` } });
  assert.deepEqual(watched(), {}, "settled and let go");
  // Two processes changing the shared store at once lose nothing.
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js");
    for (const who of ["a", "b"]) for (let i = 0; i < 25; i++) hubLog().append({ type: "group.saved", name: who + i, group: { repos: ["demo"], lead: null, created: "t", follower_requests: [] } });
    console.log("{}");`);
  const many = (who) => `const { logStore } = await import(${JSON.stringify(MOD + "/hub/land.js")}); const s = logStore(); for (let i = 0; i < 25; i++) s.put("landings", "demo@${who}" + i, { url: "u" + i });`;
  await Promise.all(["a", "b"].map((who) => new Promise((done, fail) => execFile("node", ["--input-type=module", "-e", many(who)], { env: env(home) }, (e) => (e ? fail(e) : done())))));
  assert.equal(Object.keys(watched()).length, 50);
});

test("a gated slot asks to land; the user's Land lands exactly the commit it asked at and tells its agent; a commit after the ask is refused", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t13");
  sh(home, "git commit -q --allow-empty -m 'Do it'", demo);
  const head = () => sh(home, "git rev-parse HEAD", demo).trim();
  const originMain = () => sh(home, `git --git-dir="${home}/remotes/demo.git" rev-parse main`).trim();
  const before = originMain();
  const asked = head();
  sh(home, "echo dirty > dirty.txt", demo);
  const r = node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const { readSlot } = await import(mod + "/worker/records.js");
    const { execFileSync } = await import("node:child_process");
    const sent = [];
    const methods = { send: async (p) => { sent.push(p.to + " from " + p.from.name + ": " + p.message); return {}; } };
    const run = async (args, as = null) => { const r = await runHere(args, { as, methods }); return { code: r.code, out: r.stdout, err: r.stderr }; };
    const git = (...a) => execFileSync("git", a, { cwd: ${JSON.stringify(demo)}, encoding: "utf8" }).trim();
    const out = {};
    out.dirty = await run(["land", "ask", "--summary", "Does it"], "demo@t13");
    git("clean", "-fq");
    out.first = await run(["land", "ask", "--summary", "Does it", "--built", "a thing", "--json"], "demo@t13");
    out.again = await run(["land", "ask", "--summary", "Does it all", "--json"], "demo@t13");
    out.ask = readSlot("demo@t13").ask;
    out.asSlot = await run(["land", "approve", "demo@t13"], "demo@t13");
    out.none = await run(["land", "approve", "api@t13"]);
    // A commit after the ask: refused, nothing landed, the ask kept, the agent told.
    git("commit", "-q", "--allow-empty", "-m", "More");
    out.moved = await run(["land", "approve", "demo@t13"]);
    out.movedAsk = readSlot("demo@t13").ask;
    out.movedSent = sent.splice(0);
    // Asked again, at what's there now: landed, the ask taken, the agent told.
    out.reasked = await run(["land", "ask", "--summary", "Does it all", "--json"], "demo@t13");
    out.landed = await run(["land", "approve", "demo@t13", "--json"]);
    out.after = readSlot("demo@t13");
    out.sent = sent.splice(0);
    const { changes } = await import(mod + "/hub/changes.js");
    out.history = changes().read("demo");
    console.log(JSON.stringify(out));`);
  assert.notEqual(r.dirty.code, 0);
  assert.match(r.dirty.err, /uncommitted changes: commit or discard them, then ask to land/);
  assert.equal(r.first.code, 0, r.first.err);
  assert.equal(JSON.parse(r.first.out).commit, asked);
  assert.deepEqual([r.ask.summary, r.ask.built, r.ask.commit], ["Does it all", null, asked], "a second ask replaces the first");
  assert.equal(r.asSlot.code, 2);
  assert.match(r.asSlot.err, /Only the user approves a landing/);
  assert.match(r.none.err, /api@t13 hasn't asked to land/);
  assert.notEqual(r.moved.code, 0);
  assert.match(r.moved.err, new RegExp(`branch has moved since it asked to land \\(it asked at ${asked.slice(0, 7)}`));
  assert.equal(r.movedAsk.commit, asked, "the ask stays for the agent to replace");
  assert.equal(r.movedSent.length, 1);
  assert.match(r.movedSent[0], /^demo@t13 from the user: I approved your landing, but the hub couldn't land it: demo@t13's branch has moved/);
  assert.equal(r.landed.code, 0, r.landed.err);
  assert.equal(originMain(), head(), "exactly the asked commit is on origin's main");
  assert.notEqual(originMain(), before);
  assert.equal(r.after.ask, null, "the landing took the ask");
  assert.equal(r.after.landing.state, "landed");
  assert.equal(r.sent.length, 1);
  assert.match(r.sent[0], /^demo@t13 from the user: I approved your landing\. Landed demo@t13 at \w+/);
  assert.deepEqual([r.history[0].summary, r.history[0].approved], ["Does it all", { from: "coordinator" }]);
});

test("land with the user's words from the session keeps them on its Change Summary, and takes an ask the slot made", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t14");
  sh(home, "git commit -q --allow-empty -m 'Do it'", demo);
  const r = node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const { readSlot } = await import(mod + "/worker/records.js");
    const methods = { send: async () => ({}) };
    await runHere(["land", "ask", "--summary", "Does it"], { as: "demo@t14", methods });
    const landed = await runHere(["land", "--summary", "Does it", "--words", "yes, land it"], { as: "demo@t14", methods });
    const { changes } = await import(mod + "/hub/changes.js");
    console.log(JSON.stringify({ landed, ask: readSlot("demo@t14").ask, history: changes().read("demo") }));`);
  assert.equal(r.landed.code, 0, r.landed.stderr);
  assert.equal(r.ask, null);
  assert.deepEqual(r.history[0].approved, { words: "yes, land it" });
});

test("an agent asks to land on the bus as its slot; only the console's approve_land lands it, never an agent's bus", async (t) => {
  const home = scratch(t);
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const bus = await import(${JSON.stringify(MOD + "/hub/bus.js")});
    const ran = [];
    const run = async (args, env) => { ran.push({ args, env }); return { code: 0, stdout: "{}", stderr: "" }; };
    await bus.handle("demo@t9", "ask_land", { summary: "Does it", more: true }, run);
    await bus.handle("demo@t9", "land", { summary: "Does it", words: "land it" }, run);
    const agent = await bus.handle("demo@t9", "approve_land", { slot: "demo@t9" }, run);
    console.log(JSON.stringify({ ran, agent, user: bus.USER_TYPES.approve_land.args({ slot: "demo@t9" }), offBus: bus.OFF_BUS["land approve"] }));`], { env: env(home), encoding: "utf8" }).trim());
  assert.deepEqual(r.ran, [
    { args: ["land", "ask", "--summary", "Does it", "--more", "--json"], env: { COORD_AS_SLOT: "demo@t9" } },
    { args: ["land", "--summary", "Does it", "--words", "land it"], env: { COORD_AS_SLOT: "demo@t9" } },
  ]);
  assert.notEqual(r.agent.code, 0, "an agent's bus has no approve_land");
  assert.deepEqual(r.user, ["land", "approve", "demo@t9", "--json"]);
  assert.equal(r.offBus, "the user's approval");
});
