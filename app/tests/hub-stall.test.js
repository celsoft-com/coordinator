// The mod's copy of State when a request to the hub is out past a minute: every host call Herdr makes is bounded (its
// fetch times out at 30 seconds, an exec at its timeout), and hubGet retries the hub out of reach (another address, its
// server started), so a request that slow was the hub out of reach, never a fault to log. In a file of its own, since
// the request it follows with is one per loaded module.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fake } from "herdr";
import { fakeCx } from "gpui-kit";
import { scratch, makeHub, setHub, standIns, fakeHubApi, API, MOD, appMods } from "./helpers.js";

const LOG = ".local/state/coordinator/errors.log";
const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

test("a request to the hub out for a minute of the views' ticks marks the view behind and is asked again, and nothing is logged once the hub answers: it was the hub out of reach; a computer asleep is no stall", async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.exec = null;
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = ["m"];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.bin = standIns(home);
  fake.hubState = { seq: 5, slots: {}, groups: {}, issues: {} };
  fake.hubEvents = [];
  const served = globalThis.fetch;
  const real = Date.now;
  let now = real();
  let hang = false;
  let drops = [];
  const drop = () => { for (const d of drops.splice(0)) d(); };
  t.after(() => { fake.bin = null; globalThis.fetch = served; Date.now = real; });
  // The hub out of reach: each request for State or Events fails, but only once `drop` is called (Herdr's timeout).
  globalThis.fetch = (url, init) => (hang && /\/(state|events)/.test(String(url)) ? new Promise((_, no) => drops.push(() => no(new TypeError("connection timed out")))) : served(url, init));
  Date.now = () => now;
  const { follow, hubStatus } = await import(join(MOD, "hub-state.js"));
  const cx = fakeCx();
  follow(cx, () => {});
  await cx.settle();
  assert.equal(hubStatus().ready, true);
  hang = true;
  cx.tick();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(hubStatus().behind, false, "a request out for less than a minute is waited on");
  // The computer sleeps six minutes with the request out; on waking its connection fails, and the next step answers.
  now += 360_000;
  cx.tick();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(hubStatus().behind, false, "time asleep isn't time the hub didn't answer");
  hang = false;
  drop();
  for (let i = 0; i < 5; i++) {
    now += 1000;
    cx.tick();
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(lines(join(home, LOG)).filter((l) => l.source === "hub State").length, 0, "no stall logged for a sleep");
  // A minute of ticks with the request out marks the view behind, and the request is asked again.
  hang = true;
  for (let i = 0; i < 2; i++) {
    now += 1000;
    cx.tick();
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(drops.length > 0, "a slow request is out");
  for (let i = 0; i < 31; i++) {
    now += 2000;
    cx.tick();
  }
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(hubStatus().behind, true, "behind while no answer came for a minute");
  // The requests out fail as Herdr's timeout ends them, and the next step is answered.
  hang = false;
  drop();
  for (let i = 0; i < 5; i++) {
    now += 1000;
    cx.tick();
    await new Promise((r) => setTimeout(r, 50));
  }
  for (let i = 0; i < 40 && hubStatus().behind; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(hubStatus().behind, false, "caught up from the hub once it answered");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(lines(join(home, LOG)).filter((l) => l.source === "hub State").length, 0, "the hub out of reach is never logged");
});
