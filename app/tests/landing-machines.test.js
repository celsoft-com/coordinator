// Landing a slot on a machine that isn't the hub: the hub lands it, asking the slot's machine for each git step
// (coord landing <step> there), and keeps the record, the issue, the history and the PR it watches.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, coord, sh, env, MOD } from "./helpers.js";

// Landings on the hub, the slot recorded on machine "mini", whose steps run here (the same disk) and are logged.
const onMini = (home, code, bin) =>
  JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const { Landings, here } = await import(${JSON.stringify(MOD + "/land.js")});
    const { writeSlot, readSlot } = await import(${JSON.stringify(MOD + "/records.js")});
    const store = { landings: {}, stuck: {}, save() {} };
    const told = [], asked = [];
    const logged = (machine) => Object.fromEntries(Object.entries(here).map(([k, f]) => [k, (p) => { asked.push({ machine, step: k, cwd: p.cwd ?? null, name: p.name ?? null, mine: p.mine ?? null }); return f(p); }]));
    const l = new Landings(store, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null, stepsFor: (m) => logged(m) });
    ${code}`], { env: { ...env(home), PATH: `${bin ? bin + ":" : ""}${env(home).PATH}` }, encoding: "utf8" }).trim().split("\n").pop());

test("the hub lands a slot on another machine: its git work is done there, the record kept on the hub", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t5");
  sh(home, "git commit -q --allow-empty -m 'Do it'", demo);
  const r = onMini(home, `
    writeSlot("demo@t5", { machine: "mini" });
    const landed = l.land({ slot: "demo@t5", summary: "Does it" });
    console.log(JSON.stringify({ landed, asked, record: readSlot("demo@t5") }));`);
  assert.equal(r.landed.method, "push");
  assert.deepEqual(r.asked.map((a) => [a.machine, a.step]), [["mini", "work"], ["mini", "fastForward"]]);
  assert.equal(r.asked[0].cwd, null, "the machine finds the worktree itself");
  assert.equal(r.asked[0].name, "demo@t5");
  assert.deepEqual(r.asked[0].mine, {}, "the user's own settings for the repo, from the hub");
  assert.equal(r.record.landing.state, "landed");
  assert.equal(sh(home, "git rev-parse --short origin/main", demo).trim(), r.landed.commit);
});

test("a landing PR of a slot on another machine is watched from the hub, gh asked there", (t) => {
  const home = scratch(t);
  makeHub(home);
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
  assert.deepEqual(r.asked.map((a) => [a.machine, a.step]), [["mini", "work"], ["mini", "pr"], ["mini", "settings"], ["mini", "fastForward"]]);
  assert.deepEqual(r.left, []);
  assert.equal(r.record.landing.state, "landed");
});

test("coord landing runs one step of a landing's git work on a machine, its JSON in and out; others are refused", (t) => {
  const home = scratch(t);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t7");
  sh(home, "git commit -q --allow-empty -m 'Do it'", demo);
  const r = coord(home, ["landing", "work"], home, JSON.stringify({ name: "demo@t7", mine: {} }));
  assert.equal(r.code, 0, r.err);
  const out = JSON.parse(r.out);
  assert.equal(out.method, "push");
  assert.equal(out.title, "Do it");
  assert.equal(sh(home, "git rev-parse --short origin/main", demo).trim(), out.commit);
  assert.match(coord(home, ["landing", "toString"], home, "{}").err, /no landing step toString/);
  assert.match(coord(home, ["landing", "work"], home, JSON.stringify({ name: "demo@t7", mine: {} })).err, /Nothing to land/);
});

test("coord land in an agent's shell asks the hub to land it, with the agent's own token from its launch file", async (t) => {
  const home = scratch(t);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t8");
  const seen = [];
  const hub = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ auth: req.headers.authorization, url: req.url, ...JSON.parse(body) });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 0, stdout: "Landed demo@t8 at abc1234.", stderr: "" }));
    });
  }).listen(0, "127.0.0.1");
  t.after(() => hub.close());
  await new Promise((r) => hub.once("listening", r));
  const dir = join(home, ".local/state/coordinator/launch/demo/t8");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "launch.json"), JSON.stringify({ hub: { url: `http://127.0.0.1:${hub.address().port}` }, token: "agent-token" }), { mode: 0o600 });
  const child = spawn("node", [join(MOD, "coord.js"), "land", "--summary", "Does it", "--more"], { cwd: demo, env: env(home) });
  let out = "";
  child.stdout.on("data", (c) => (out += c));
  const code = await new Promise((r) => child.on("exit", r));
  assert.equal(code, 0);
  assert.equal(out.trim(), "Landed demo@t8 at abc1234.");
  assert.deepEqual(seen, [{ auth: "Bearer agent-token", url: "/bus", type: "land", body: { more: true, summary: "Does it" } }]);
  assert.ok(!child.spawnargs.join(" ").includes("agent-token"));
});

test("land on the bus runs coord land as the asking slot", async (t) => {
  const home = scratch(t);
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const bus = await import(${JSON.stringify(MOD + "/bus.js")});
    const ran = [];
    const run = async (args, env) => { ran.push({ args, env }); return { code: 0, stdout: "", stderr: "" }; };
    await bus.handle("demo@t9", "land", { summary: "Does it", more: true }, run);
    const bad = await bus.handle("demo@t9", "land", { summary: "s", more: "yes" }, run);
    console.log(JSON.stringify({ ran, bad }));`], { env: env(home), encoding: "utf8" }).trim());
  assert.deepEqual(r.ran, [{ args: ["land", "--summary", "Does it", "--more"], env: { COORD_AS_SLOT: "demo@t9" } }]);
  assert.match(r.bad.stderr, /more is true or false/);
});
