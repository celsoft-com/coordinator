// No test reaches the real home: every test process, and what it starts, has a scratch HOME, and the hub's log
// refuses a folder inside the real home under test. Checked on a folder that's never made, never on the live log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { MOD, env, runningIn, scratch } from "./helpers.js";
import { slotView } from "./feature-helpers.js";

const REAL = process.env.COORD_TEST_REAL_HOME;

test("a test process and what it starts run with a scratch HOME, never the real one", () => {
  assert.ok(REAL, "the real home is named");
  for (const home of [homedir(), execFileSync(process.execPath, ["-p", "require('os').homedir()"], { encoding: "utf8" }).trim()]) {
    assert.notEqual(home, REAL);
    assert.ok(realpathSync(home).startsWith(realpathSync(tmpdir())), home);
  }
});

test("the hub's log refuses a folder in the real home under test, before making anything", async () => {
  const { openLog } = await import(MOD + "/worker/log.js");
  const dir = join(REAL, ".coord-test-guard-never-made", "log");
  assert.throws(() => openLog(dir), /A test may never open a log in the real home/);
  assert.equal(existsSync(join(REAL, ".coord-test-guard-never-made")), false);
});

test("the hub's log, opened as the hub opens it, is in the scratch home", async () => {
  assert.notEqual(homedir(), REAL);
  const { hubLog } = await import(MOD + "/worker/hub-log.js");
  hubLog();
  assert.ok(existsSync(join(homedir(), ".local/state/coordinator/log/events.jsonl")));
});

test("what a test left running in its scratch home, started with the home's real path, is ended before the home is removed", async (t) => {
  const ends = [];
  const home = scratch({ after: (fn) => ends.push(fn) });
  const real = realpathSync(home);
  const left = spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { detached: true, stdio: ["ignore", "pipe", "ignore"], env: env(real) });
  t.after(() => left.kill("SIGKILL"));
  const ended = new Promise((resolve) => left.on("exit", (_code, signal) => resolve(signal)));
  await new Promise((resolve) => left.stdout.once("data", resolve));
  for (const end of ends) await end();
  assert.equal(await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 2000, "still running"))]), "SIGKILL");
  assert.equal(existsSync(home), false);
});

test("what runs in a scratch home is found however much the machine's processes list", { skip: process.platform === "linux" }, async (t) => {
  const home = scratch(t);
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ps"), '#!/bin/sh\n/bin/ps "$@"\nhead -c 2097152 /dev/zero | tr "\\0" x\n', { mode: 0o755 });
  const left = spawn(process.execPath, ["-e", "console.log('up'); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "ignore"], env: env(home) });
  t.after(() => left.kill("SIGKILL"));
  await new Promise((resolve) => left.stdout.once("data", resolve));
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try { assert.deepEqual(runningIn(home), [left.pid]); } finally { process.env.PATH = path; }
});

test("a hub that refuses what a Slot view test asks has answered: the mod keeps its address", async () => {
  await slotView({}, { answer: (args) => {
    if (args[0] === "errors") throw new Error("The hub said no.");
    return {};
  } });
  const { coordAsIs } = await import(join(MOD, "install.js"));
  const { settings } = await import(join(MOD, "store.js"));
  const kept = settings().api.mini.url;
  assert.ok(kept);
  assert.deepEqual(await coordAsIs(["errors", "add"]), { code: 1, stdout: "", stderr: "The hub said no." });
  assert.equal(settings().api.mini.url, kept);
});
