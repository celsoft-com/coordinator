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
    const landed = await l.land({ slot: "demo@t5", summary: "Does it" });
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
    const opened = await l.land({ slot: "demo@t6", summary: "s" });
    const kept = store.landings["demo@t6"];
    await l.watch();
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
    await bus.handle("demo@t8", "pr", { title: "Early", draft: true }, run);
    await bus.handle("demo@t8", "pr", { ready: true, head: "t8" }, run);
    await bus.handle("demo@t8", "repo", { repo: "demo", draft_prs: true, catch_up: "merge" }, run);
    await bus.handle("demo@t8", "secrets", {}, run);
    await bus.handle("demo@t8", "secret", { name: "STRIPE_KEY" }, run);
    await bus.handle("demo@t8", "paused", {}, run);
    console.log(JSON.stringify(ran));`], { env: env(home), encoding: "utf8" }).trim());
  assert.deepEqual(r, ["push --slot demo@t8", "pr --slot demo@t8 --title Preview", "pr --slot demo@t8 --title Early --draft", "pr --slot demo@t8 --ready --head t8", "repo set demo --catch-up merge --draft-prs on --json", "secrets demo@t8 --json", "secrets add STRIPE_KEY --slot demo@t8", "paused"]);
  // coord land off the hub is refused: agents land on the bus.
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t8");
  assert.match(coord(home, ["land", "--summary", "s"], demo).err, /agents land with land on the bus/);
});

test("land runs coord land as the slot only for a Runbook's Action Step; an agent's own bus has no land", async (t) => {
  const home = scratch(t);
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const bus = await import(${JSON.stringify(MOD + "/hub/bus.js")});
    const ran = [];
    const run = async (args, env) => { ran.push({ args, env }); return { code: 0, stdout: "", stderr: "" }; };
    const agent = await bus.handle("demo@t9", "land", { summary: "Does it" }, run);
    await bus.handle("demo@t9", "land", { summary: "Does it", more: true }, run, undefined, { runbook: true });
    const bad = await bus.handle("demo@t9", "land", { summary: "s", more: "yes" }, run, undefined, { runbook: true });
    console.log(JSON.stringify({ ran, bad, agent }));`], { env: env(home), encoding: "utf8" }).trim());
  assert.match(r.agent.stderr, /There's no type land/, "an agent can't land by itself");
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

test("a work PR asked for as a draft opens as one, and the answer says which it is, or that the open one was kept", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t13");
  sh(home, "git commit -q --allow-empty -m work", demo);
  env(home);
  const gh = (view) => {
    writeFileSync(join(home, ".test-bin/gh"), `#!/bin/sh\necho "$*" >> "${home}/gh.log"\ncase "$*" in "pr create"*) echo https://github.com/o/demo/pull/13 ;; "pr view"*) ${view} ;; *) exit 1 ;; esac\n`);
    chmodSync(join(home, ".test-bin/gh"), 0o755);
  };
  const pr = (...more) => {
    const r = coord(home, ["pr", "--title", "Preview", ...more], demo);
    assert.equal(r.code, 0, r.err);
    return r.out;
  };
  gh("exit 1");
  assert.match(pr("--draft"), /pull\/13: a work PR, a draft; not a landing/);
  assert.match(pr(), /pull\/13: a work PR, ready for review; not a landing/);
  const created = readFileSync(join(home, "gh.log"), "utf8").split("\n").filter((l) => l.startsWith("pr create"));
  assert.deepEqual(created.map((l) => l.endsWith("--draft")), [true, false]);
  gh(`echo '{"url":"https://github.com/o/demo/pull/13","state":"OPEN","isDraft":true}'`);
  assert.match(pr(), /pull\/13: a work PR, a draft, already open and kept as it is; not a landing/);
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

test("land with the user's words from the session keeps them on its Change Summary, and takes an ask the slot made before asks were retired", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t14");
  sh(home, "git commit -q --allow-empty -m 'Do it'", demo);
  const r = node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const { readSlot } = await import(mod + "/worker/records.js");
    const methods = { send: async () => ({}) };
    (await import(mod + "/worker/records.js")).writeSlot("demo@t14", { ask: { summary: "Does it", commit: "0".repeat(40), at: "t" } });
    const landed = await runHere(["land", "--summary", "Does it", "--words", "yes, land it"], { as: "demo@t14", methods });
    const { changes } = await import(mod + "/hub/changes.js");
    console.log(JSON.stringify({ landed, ask: readSlot("demo@t14").ask, history: changes().read("demo") }));`);
  assert.equal(r.landed.code, 0, r.landed.stderr);
  assert.equal(r.ask, null);
  assert.deepEqual(r.history[0].approved, { words: "yes, land it" });
});

test("landing has no ask of its own and no agent's path: neither bus has ask_land, approve_land or land", async (t) => {
  const home = scratch(t);
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const bus = await import(${JSON.stringify(MOD + "/hub/bus.js")});
    const run = async () => ({ code: 0, stdout: "{}", stderr: "" });
    const asks = await Promise.all(["ask_land", "land"].map((type) => bus.handle("demo@t9", type, { summary: "Does it" }, run)));
    console.log(JSON.stringify({ asks: asks.map((a) => a.code), user: Object.keys(bus.USER_TYPES).filter((x) => /^(approve_land|land)$/.test(x)) }));`], { env: env(home), encoding: "utf8" }).trim());
  assert.ok(r.asks.every((c) => c !== 0), "no ask_land, no land");
  assert.deepEqual(r.user, [], "nor the console's");
});
