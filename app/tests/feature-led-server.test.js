// A lead told of its followers through the hub's real server and the processes it starts, herdr-core its stand-in: typed
// in while its agent rests, and started again by itself each time it was shut down for resting.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { env, node, putTerminal, agentTerminals, MOD } from "./helpers.js";
import { resetFake, stateOf } from "./work-helpers.js";
import { LEAD, group, change, work } from "./led-helpers.js";

beforeEach(resetFake);

const until = async (what, ms = 45_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    const x = what();
    if (x) return x;
  }
  return null;
};

test("through the hub's server: a resting lead is typed what its follower waits for, and one shut down for resting, its issue closed, comes back by itself for the next, each time", async (t) => {
  // The server's socket is a file whose whole path the system keeps to about 100 characters.
  const was = process.env.TMPDIR;
  process.env.TMPDIR = "/tmp";
  let home;
  try {
    home = group(t, ["a", "b", "c"]);
  } finally {
    if (was === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = was;
  }
  change(home, ...["a", "b", "c"].map((s) => [`demo@${s}`, work("build")]));
  change(home, [LEAD, work("hand-out")]);
  const at = { [LEAD]: "x1", "demo@a": "x2", "demo@b": "x3", "demo@c": "x4" };
  for (const [slot, address] of Object.entries(at)) putTerminal(home, { address, cwd: home, labels: { "coord.slot": slot }, status: slot === LEAD ? "idle" : "working", state: "live", turn: 1 });
  const file = join(home, ".fake-hc.json");
  const set = (address, more) => {
    const k = JSON.parse(readFileSync(file, "utf8"));
    Object.assign(k.terminals.find((x) => x.address === address), more);
    writeFileSync(file, JSON.stringify(k));
  };
  const serve = spawn(process.execPath, [join(MOD, "worker/coord.js"), "serve", env(home).PATH], { cwd: home, env: { ...env(home), COORD_START_WAIT_MS: "2000" }, stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  serve.stderr.on("data", (d) => (err += d));
  t.after(() => serve.kill("SIGKILL"));
  assert.ok(await until(() => existsSync(join(home, ".local/state/coordinator/coord.sock"))), `the server listens: ${err}`);
  const leads = () => agentTerminals(home).filter((x) => x.labels["coord.slot"] === LEAD);
  const typed = (x, words) => (x?.typed ?? []).filter((m) => words.test(m));

  set("x2", { status: "done", turn: 2 });
  assert.ok(await until(() => typed(leads()[0], /demo@a \(demo#a\): its agent stopped with its task unfinished: build/).length), `told: ${JSON.stringify(leads())} ${err}`);
  node(home, `const i = await import(mod + "/worker/issues.js"); i.close("demo#lead", {}); console.log("{}");`);

  let last = "x1";
  for (const [slot, address] of [["demo@b", "x3"], ["demo@c", "x4"]]) {
    // Asked for its handoff, given, and shut down, as the hub does it (hub/feature-rest.js).
    change(home, [LEAD, { ask: "rested 55 minutes" }, "rest"]);
    hubRunIn(home, { address: last });
    assert.ok(await until(() => !leads().length), "its agent ended");
    set(address, { status: "done", turn: 2 });
    const back = await until(() => leads()[0]);
    assert.ok(back, `the lead came back by itself for ${slot}: ${err}`);
    assert.notEqual(back.address, last);
    const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/lead/launch.json"), "utf8"));
    assert.match(launch.first, new RegExp(`From coordinator[^\\n]*: A follower needs you:\\n- ${slot} `), "opening with who needs it");
    // Its Claude up: the hub takes the start as done, and it rests again.
    set(back.address, { status: "idle", turn: 1 });
    last = back.address;
    assert.ok(await until(() => !stateOf(home).slots[LEAD].plugins?.rest?.rested && stateOf(home).agents[LEAD]?.address === last), "started afresh, its rest over");
  }
  assert.equal(stateOf(home).messages.filter((m) => m.to === LEAD).length, 3, "one message for each follower, nothing told twice");
});
function hubRunIn(home, input) {
  return node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const r = await runHere(["feature", "rest", "${LEAD}", "--action", "shut"], { input: ${JSON.stringify(JSON.stringify(input))}, methods: {} }); if (r.code) throw new Error(r.stderr); console.log("{}");`);
}
