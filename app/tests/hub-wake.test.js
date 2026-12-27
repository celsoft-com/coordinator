// The mod's copy of State when its computer wakes with a request to the hub out: the connection it went on died
// meanwhile, and a socket waiting to receive never fails on its own, so the request never settles. In a file of its
// own, since the request it follows with is one per loaded module.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fake } from "herdr";
import { fakeCx } from "gpui-kit";
import { scratch, makeHub, setHub, standIns, fakeHubApi, API, MOD, appMods } from "./helpers.js";
import { until } from "./until.js";

const LOG = ".local/state/coordinator/errors.log";
const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test("a request to the hub out while the computer slept is asked again as it wakes, never waited on for a minute or logged as the hub not answering", async (t) => {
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
  let dead = false;
  let asked = 0;
  t.after(() => { fake.bin = null; globalThis.fetch = served; Date.now = real; });
  // The request for Events out as the computer sleeps: its connection dies, and it never settles.
  globalThis.fetch = (url, init) => {
    if (!String(url).includes("/events")) return served(url, init);
    asked++;
    return dead ? new Promise(() => {}) : served(url, init);
  };
  Date.now = () => now;
  const { follow, hubStatus } = await import(join(MOD, "hub-state.js"));
  const cx = fakeCx();
  follow(cx, () => {});
  await cx.settle();
  assert.equal(hubStatus().ready, true);
  // The hub's answer to the tick just made, which every step after waits on.
  const answered = () => until(() => hubStatus().at === now, "the hub's answer to this tick");
  const awake = asked;
  dead = true;
  now += 1000;
  cx.tick();
  await until(() => asked > awake, "the request the sleep loses");
  dead = false;
  // Asleep for a quarter of an hour, then its view ticks again.
  now += 15 * 60_000;
  const before = asked;
  cx.tick();
  await answered();
  assert.ok(asked > before, "asked again at the first tick after waking");
  for (let i = 0; i < 70; i++) {
    now += 1000;
    cx.tick();
    await answered();
  }
  await pause(200);
  assert.equal(hubStatus().behind, false, "never behind: the hub answered as soon as it was asked again");
  assert.equal(lines(join(home, LOG)).filter((l) => l.source === "hub State").length, 0, "no stall logged for a request lost to sleep");
});
