// A running agent the hub's API refuses (its token isn't the one the hub keeps for its slot): the hub gives it a fresh
// token in its launch file, in place, or says it's locked out; a replaced older agent stays refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env, fakeTerminals, freePort, MOD, node, placeOn, putMachine, putTerminal, setHub, slotRecord } from "./helpers.js";
import { hubRun, keeperRead, resetFake, runningAgent, stateOf, workHub } from "./work-helpers.js";

test.beforeEach(resetFake);

const sha = (text) => createHash("sha256").update(text).digest("hex");
const COORD = ".local/state/coordinator";
const tokens = (home) => join(home, COORD, "hub/agents.json");
const launchAt = (home, slot) => join(home, COORD, "launch", ...slot.split("@"), "launch.json");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const tokenOf = (home, slot) => read(launchAt(home, slot)).token;

// The hub's token for the slot gone, as an overlapping start's rewrite of the file lost it.
function lose(home, slot) {
  const { [slot]: _, ...rest } = read(tokens(home));
  writeFileSync(tokens(home), JSON.stringify(rest), { mode: 0o600 });
}

// The slot's launch file made impossible to replace on its machine; answers what makes it possible again.
function block(home, slot) {
  const inWay = `${launchAt(home, slot)}.coord`;
  mkdirSync(inWay);
  return () => rmdirSync(inWay);
}

function setTerminal(home, address, fields) {
  const file = join(home, ".fake-hc.json");
  const kept = read(file);
  Object.assign(kept.terminals.find((x) => x.address === address), fields);
  writeFileSync(file, JSON.stringify(kept));
}

const until = async (what, ok) => {
  for (let i = 0; i < 300; i++) {
    const r = await ok();
    if (r) return r;
    await new Promise((d) => setTimeout(d, 100));
  }
  assert.fail(`Waited 30 seconds for ${what}`);
};

// Everything the hub and herdr-core wrote, but the two files that hold a token or its hash by design.
function written(home) {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : []));
  const files = [...walk(join(home, COORD)), join(home, "hc.log"), join(home, ".fake-hc.json")].filter((f) => !f.endsWith("/launch.json") && f !== tokens(home));
  return files.map((f) => [f, readFileSync(f, "utf8")]);
}
function assertSecret(home, secrets, said = "") {
  for (const [f, text] of [...written(home), ["output", said]])
    for (const s of secrets) assert.ok(!text.includes(s) && !text.includes(sha(s)), `no token or its hash in ${f}`);
}

// coord slot readmit as the hub's server runs it, its server's methods answered here: { code, sent, out }.
const readmit = (home) =>
  node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const sent = [];
    const out = await runHere(["slot", "readmit"], { methods: { send: (p) => (sent.push([p.to, p.message]), p) } });
    console.log(JSON.stringify({ code: out.code, out: out.stdout + out.stderr, sent }));`);

// The slot a token is the hub's for, as its API reads it.
const slotOf = (home, token) => node(home, `const { slotOfToken } = await import(mod + "/worker/start.js"); console.log(JSON.stringify(slotOfToken(${JSON.stringify(token)})));`);

// The agent's Port, running on its launch file as Claude runs it: ask(type, body) gives { text, isError }.
function port(t, home, slot) {
  const child = spawn("node", [join(MOD, "worker/port.js"), launchAt(home, slot)], { env: env(home), stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  let buf = "";
  let id = 0;
  child.stdout.on("data", (c) => (buf += c));
  return async (type, body = {}) => {
    const n = ++id;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: n, method: "tools/call", params: { name: "send", arguments: { type, body } } })}\n`);
    const line = await until(`the Port's answer to ${type}`, () => buf.split("\n").slice(0, -1).map((l) => JSON.parse(l)).find((l) => l.id === n));
    return { text: line.result.content[0].text, isError: line.result.isError };
  };
}

test("a running agent the hub refuses is given a fresh token where it runs: its next request works, its conversation never stopped, and it's told to send again what was refused", async (t) => {
  const home = workHub(t);
  const COORD_API_PORT = freePort();
  node(home, `(await import(mod + "/hub/api.js")).newToken(); console.log("{}");`, { COORD_API_PORT });
  const term = await runningAgent(t, home, "t30");
  const old = tokenOf(home, "demo@t30");
  assert.equal(slotOf(home, old), "demo@t30");

  const server = spawn("node", [join(MOD, "hub/hub-run.js"), "serve"], { cwd: home, env: { ...env(home), COORD_API_PORT } });
  t.after(() => server.kill("SIGKILL"));
  let said = "";
  server.stdout.on("data", (d) => (said += d));
  server.stderr.on("data", (d) => (said += d));
  const ask = port(t, home, "demo@t30");
  await until("the hub's API", async () => !(await ask("stage", { name: "building" })).isError);

  lose(home, "demo@t30");
  setTerminal(home, term.address, { status: "done" });
  const refused = await ask("stage", { name: "testing" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /The hub doesn't know this agent's token/);
  assert.match(refused.text, /gives it a fresh one/, "says what happens now");

  await until("the agent told", () => fakeTerminals(home).find((x) => x.address === term.address)?.typed?.some((x) => /fresh one/.test(x)));
  const again = await ask("stage", { name: "testing" });
  assert.equal(again.isError, false, again.text);
  assert.equal(slotRecord(home, "demo@t30").stage.name, "testing", "the same Port, its slot's again");
  const fresh = tokenOf(home, "demo@t30");
  assert.notEqual(fresh, old, "a fresh token, never the lost one taken back");
  assert.equal(slotOf(home, old), null);
  assert.deepEqual(fakeTerminals(home).filter((x) => x.labels["coord.slot"] === "demo@t30").map((x) => x.address), [term.address], "its Claude never ended or doubled");
  assert.ok(!slotRecord(home, "demo@t30").locked);
  assertSecret(home, [old, fresh], said + refused.text + again.text);
});

test("only the agent State has is given one: a replaced older agent on another machine stays refused, its launch file as it was", async (t) => {
  const home = workHub(t, { machines: ["m", "mini"] });
  putMachine(home, "mini");
  await runningAgent(t, home, "t31");
  const current = tokenOf(home, "demo@t31");
  const older = join(home, "m/mini");
  mkdirSync(join(launchAt(older, "demo@t31"), ".."), { recursive: true });
  writeFileSync(launchAt(older, "demo@t31"), JSON.stringify({ slot: { repo: "demo", group: "t31" }, token: "older-token" }));

  const right = readmit(home);
  assert.deepEqual([right.code, right.sent], [0, []]);
  assert.equal(tokenOf(older, "demo@t31"), "older-token");
  assert.equal(slotOf(home, "older-token"), null, "refused still");
  assert.equal(slotOf(home, current), "demo@t31", "the current agent's token left alone");

  // The older one still running when the current one is locked out: State's agent alone is given a token.
  lose(home, "demo@t31");
  const r = readmit(home);
  assert.equal(r.sent.length, 1);
  assert.equal(tokenOf(older, "demo@t31"), "older-token");
  assert.equal(slotOf(home, "older-token"), null);
  assert.equal(slotOf(home, tokenOf(home, "demo@t31")), "demo@t31");

  // State's agent on a machine its slot was started away from since (the older one, seen first): not the slot's.
  putTerminal(home, { address: "mini/t9", cwd: older, argv: ["claude"], status: "idle", labels: { "coord.slot": "demo@t31" } });
  setTerminal(home, fakeTerminals(home).find((x) => x.labels["coord.slot"] === "demo@t31").address, { status: null });
  assert.equal(keeperRead(home).agents["demo@t31"].machine, "mini");
  assert.deepEqual(readmit(home).sent, []);
  assert.equal(tokenOf(older, "demo@t31"), "older-token");
});

test("one that can't be given a token shows as locked out, never idle or done, its lead told once; the next try that works clears it", async (t) => {
  const home = workHub(t);
  const term = await runningAgent(t, home, "t32");
  hubRun(home, "group", "new", "team");
  placeOn(home, "demo", "boss", "team");
  hubRun(home, "group", "move", "demo@t32", "team");
  hubRun(home, "group", "lead", "team", "demo@boss");
  const old = tokenOf(home, "demo@t32");
  lose(home, "demo@t32");
  setTerminal(home, term.address, { status: "done" });
  const free = block(home, "demo@t32");

  const first = readmit(home);
  assert.equal(first.code, 3, "something's left to try again");
  assert.deepEqual(first.sent.map(([to]) => to), ["demo@boss"]);
  assert.match(first.sent[0][1], /demo@t32 is locked out/);
  assert.match(slotRecord(home, "demo@t32").locked.why, /EISDIR/);
  assert.equal(keeperRead(home).agents["demo@t32"].status, "locked");
  setTerminal(home, term.address, { status: "idle" });
  assert.equal(keeperRead(home).agents["demo@t32"].status, "locked");
  setTerminal(home, term.address, { status: "blocked" });
  assert.equal(keeperRead(home).agents["demo@t32"].status, "blocked", "what needs the user still says so");
  setTerminal(home, term.address, { status: "done" });
  assert.deepEqual(readmit(home).sent, [], "told once");

  free();
  const last = readmit(home);
  assert.equal(last.code, 0);
  assert.deepEqual(last.sent.map(([to]) => to), ["demo@t32"]);
  assert.ok(!slotRecord(home, "demo@t32").locked);
  assert.equal(keeperRead(home).agents["demo@t32"].status, "done");
  assert.equal(slotOf(home, tokenOf(home, "demo@t32")), "demo@t32");
  assertSecret(home, [old, tokenOf(home, "demo@t32")], first.out + last.out + JSON.stringify([first.sent, last.sent, stateOf(home)]));
});

test("starts of one slot at once leave its launch file and the hub with the same token, and one that can't deliver its launch file locks nobody out", async (t) => {
  const home = workHub(t);
  await runningAgent(t, home, "t33");
  const prepare = `const { prepare } = await import(mod + "/worker/start.js"); const start = () => prepare({ slot: "demo@t33", full: "org/demo", on: "m" });`;
  node(home, `${prepare} await Promise.all([start(), start(), start(), start()]); console.log("{}");`);
  const token = tokenOf(home, "demo@t33");
  assert.equal(slotOf(home, token), "demo@t33");

  block(home, "demo@t33");
  assert.equal(node(home, `${prepare} console.log(JSON.stringify(await start().then(() => "prepared", () => "failed")));`), "failed");
  assert.equal(slotOf(home, token), "demo@t33", "the agent running keeps the token it has");
});

test("however many requests are refused, the hub looks once at a time and not again too soon, and tries again by itself only while something's left", async () => {
  const { readmitter } = await import(join(MOD, "hub/readmit.js"));
  const wait = (ms) => new Promise((d) => setTimeout(d, ms));
  const looks = [];
  const refused = readmitter((done) => looks.push(done), { every: 200, retry: 400 });
  for (let i = 0; i < 50; i++) refused();
  await wait(50);
  assert.equal(looks.length, 1);
  for (let i = 0; i < 50; i++) refused();
  await wait(300);
  assert.equal(looks.length, 1, "none beside one still looking");
  looks[0](false);
  await until("the look asked for meanwhile", () => looks.length === 2);
  looks[1](true);
  await until("another try", () => looks.length === 3);
  looks[2](false);
  await wait(600);
  assert.equal(looks.length, 3, "nothing left, nothing asked: no look");
});
