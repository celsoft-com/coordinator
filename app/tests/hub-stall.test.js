// The mod's copy of State when a request to the hub never answers (a dead connection): in a file of its own, since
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

test("a request to the hub that never answers marks the view behind after a minute of the views' ticks, and the stall is logged once the hub answers again; a computer asleep is no stall", async (t) => {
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
  let drop = null;
  t.after(() => { fake.bin = null; globalThis.fetch = served; Date.now = real; });
  // A dead connection: the request for Events never answers (until `drop` fails it).
  globalThis.fetch = (url, init) => (hang && String(url).includes("/events") ? new Promise((_, no) => (drop = () => no(new TypeError("connection reset")))) : served(url, init));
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
  // A minute of ticks with the request out is a stall.
  hang = true;
  now += 1000;
  cx.tick();
  await new Promise((r) => setTimeout(r, 50));
  for (let i = 0; i < 31; i++) {
    now += 2000;
    cx.tick();
  }
  hang = false;
  cx.tick();
  for (let i = 0; i < 20 && hubStatus().behind; i++) await new Promise((r) => setTimeout(r, 10));
  let got = [];
  for (let i = 0; i < 100 && !got.some((l) => l.source === "hub State"); i++) {
    await new Promise((r) => setTimeout(r, 50));
    got = lines(join(home, LOG));
  }
  assert.equal(got.find((l) => l.source === "hub State")?.message, "a request to the hub went unanswered for 1 minute; the view was behind meanwhile");
  assert.equal(hubStatus().behind, false, "caught up from the hub once it answered");
});
