// One restart of a hub's server at a time, and none while coord's files are being installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { scratch, MOD } from "./helpers.js";

const { exclusive, waitWhile, lockedSync } = await import(join(MOD, "worker/lock.js"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("two at once: one does the work, the other waits for it instead", async (t) => {
  const lock = join(scratch(t), "restart.lock");
  const did = [];
  const a = exclusive(lock, {}, async () => { did.push("a works"); await sleep(50); }, async () => did.push("a waits"));
  const b = exclusive(lock, {}, async () => did.push("b works"), async () => did.push("b waits"));
  assert.deepEqual(await Promise.all([a, b]), [true, false]);
  assert.deepEqual(did.sort(), ["a works", "b waits"]);
  assert.equal(await exclusive(lock, {}, async () => {}, async () => {}), true, "free again after");
});

test("a lock left by a process that died is taken over once stale", async (t) => {
  const lock = join(scratch(t), "restart.lock");
  mkdirSync(lock);
  const old = (Date.now() - 60000) / 1000;
  utimesSync(lock, old, old);
  assert.equal(await exclusive(lock, { stale: 15000 }, async () => {}, async () => {}), true);
});

test("coord waits while an install is marked, and not for a stale mark", async (t) => {
  const mark = join(scratch(t), ".installing");
  writeFileSync(mark, "");
  const started = Date.now();
  setTimeout(() => rmSync(mark), 150);
  await waitWhile(mark);
  assert.ok(Date.now() - started >= 140);
  writeFileSync(mark, "");
  const old = (Date.now() - 120000) / 1000;
  utimesSync(mark, old, old);
  const again = Date.now();
  await waitWhile(mark);
  assert.ok(Date.now() - again < 100);
});

test("a lock whose folder is gone is an error at once, never waited on", async (t) => {
  const gone = join(scratch(t), "gone", "log", ".lock");
  const started = Date.now();
  assert.throws(() => lockedSync(gone, () => "ran"), /Can't take the lock .*gone\/log\/\.lock: ENOENT/);
  assert.ok(Date.now() - started < 1000, "at once");
  await assert.rejects(exclusive(gone, {}, async () => {}, async () => {}), /ENOENT/);
});

test("a lock another process holds is waited on up to max, then given up with an error, never taken over", (t) => {
  const lock = join(scratch(t), ".lock");
  mkdirSync(lock);
  const started = Date.now();
  assert.throws(() => lockedSync(lock, () => "ran", { stale: 60000, max: 200 }), /Gave up after 200 ms waiting for the lock/);
  assert.ok(Date.now() - started >= 200);
  assert.throws(() => mkdirSync(lock), /EEXIST/, "still the holder's");
  rmSync(lock, { recursive: true });
  assert.equal(lockedSync(lock, () => "ran", { stale: 60000, max: 200 }), "ran", "taken once free");
});
