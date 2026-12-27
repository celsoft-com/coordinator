// Every agent's token kept, however many starts overlap: the hub prepares each start in a process of its own
// (worker/start.js), all of them writing the one file its API knows agents by.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hubHome, makeRepo, setHub, env, node, MOD, freePort, placeOn, slotRecord } from "./helpers.js";

const STARTS = 12;
const ROUNDS = 3;

// A script run as a process of the hub's, resolved with the JSON it prints last.
const run = (t, home, code, more = {}) => {
  const p = spawn("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)}; const { existsSync, writeFileSync } = await import("node:fs");
    const until = async (file) => { while (!existsSync(file)) await new Promise((r) => setTimeout(r, 1)); };
    ${code}`], { env: { ...env(home), ...more }, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => p.kill("SIGKILL"));
  let out = "";
  let err = "";
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (err += d));
  return new Promise((resolve, reject) => p.on("close", (c) => (c === 0 ? resolve(JSON.parse(out.trim().split("\n").pop())) : reject(new Error(err)))));
};
const until = async (ok) => {
  for (let i = 0; i < 3000; i++) if (ok()) return; else await new Promise((r) => setTimeout(r, 10));
  throw new Error("Waited 30 seconds for the processes to be ready");
};

test("many slots prepared at once, each in a process of its own: every agent's token answers as its own slot, and an agent already running is never refused meanwhile", async (t) => {
  const home = hubHome(t);
  makeRepo(home, "demo");
  setHub(home, { self: "hub", machines: ["hub"] });
  const slots = Array.from({ length: STARTS }, (_, i) => placeOn(home, "demo", `t${i}`));
  const running = placeOn(home, "demo", "running");
  const prepare = (slot) => `await prepare({ slot: ${JSON.stringify(slot)}, full: "org/demo", on: "hub" });`;
  node(home, `const { prepare } = await import(mod + "/worker/start.js"); ${prepare(running)} console.log("{}");`);
  const token = (slot) => JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch", ...slot.split("@"), "launch.json"), "utf8")).token;

  // The hub's API: the running agent's token looked up as each call does, all the while the others start; then a call
  // on the bus from each agent, setting a property on its own slot.
  const file = (name) => join(home, `.${name}`);
  const api = run(t, home, `const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const { readFileSync } = await import("node:fs");
    const set = async ({ slot, token }) => (await fetch(made.url + "/bus", { method: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify({ type: "property", body: { name: "Set by", value: slot } }) })).status;
    const { slotOfToken } = await import(mod + "/worker/start.js");
    let refused = 0;
    writeFileSync(${JSON.stringify(file("ready-api"))}, "");
    while (!existsSync(${JSON.stringify(file("prepared"))})) {
      for (let i = 0; i < 200; i++) if (slotOfToken(process.env.RUNNING) !== ${JSON.stringify(running)}) refused++;
      await new Promise((r) => setImmediate(r));
    }
    const answered = {};
    for (const agent of JSON.parse(readFileSync(${JSON.stringify(file("prepared"))}, "utf8"))) answered[agent.slot] = await set(agent);
    s.forEach((x) => x.close()); console.log(JSON.stringify({ refused, answered }));`, { RUNNING: token(running), COORD_API_PORT: freePort() });

  // Each start ready to go, then all let go at once, a few times over.
  const starts = slots.map((slot, i) => run(t, home, `const { prepare } = await import(mod + "/worker/start.js"); const { hubState } = await import(mod + "/worker/hub-log.js"); hubState();
    for (let round = 0; round < ${ROUNDS}; round++) {
      writeFileSync(${JSON.stringify(file(`ready-${i}-`))} + round, "");
      await until(${JSON.stringify(file("go-"))} + round);
      ${prepare(slot)}
    }
    console.log("{}");`));
  const ended = Promise.all([api, ...starts]);
  ended.catch(() => {});
  const go = (async () => {
    await until(() => existsSync(file("ready-api")));
    for (let round = 0; round < ROUNDS; round++) {
      await until(() => slots.every((_, i) => existsSync(file(`ready-${i}-${round}`))));
      writeFileSync(file(`go-${round}`), "");
    }
    await Promise.all(starts);
    writeFileSync(file("prepared.tmp"), JSON.stringify([running, ...slots].map((slot) => ({ slot, token: token(slot) }))));
    renameSync(file("prepared.tmp"), file("prepared"));
  })();
  await Promise.race([ended, go]);
  await go;
  const { refused, answered } = await api;
  assert.deepEqual(answered, Object.fromEntries([running, ...slots].map((slot) => [slot, 200])), "no agent's token is refused");
  for (const slot of [running, ...slots]) assert.match(JSON.stringify(slotRecord(home, slot).plugins.properties), new RegExp(`"${slot}"`), `${slot}'s token acts as ${slot}`);
  assert.equal(refused, 0, "the agent already running is known throughout");
  assert.equal(statSync(join(home, ".local/state/coordinator/hub/agents.json")).mode & 0o777, 0o600, "private to the user");
});
