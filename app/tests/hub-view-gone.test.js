// The mod's copy of State when the view whose request is out closes: Herdr never settles a request whose view is gone
// (its task's owner dropped), so another view asks again. In a file of its own, since the request it follows with is
// one per loaded module.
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

test("a view closed with its request to the hub out has another view ask again within seconds, never marked behind or logged as the hub not answering", async (t) => {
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
  let orphan = false;
  let asked = 0;
  t.after(() => { fake.bin = null; globalThis.fetch = served; Date.now = real; });
  // The closed view's request for Events: Herdr leaves it pending for ever.
  globalThis.fetch = (url, init) => {
    if (!String(url).includes("/events")) return served(url, init);
    asked++;
    return orphan ? new Promise(() => {}) : served(url, init);
  };
  Date.now = () => now;
  const { follow, hubStatus } = await import(join(MOD, "hub-state.js"));
  const dialog = fakeCx();
  follow(dialog, () => {});
  await dialog.settle();
  assert.equal(hubStatus().ready, true);
  // The dialog asks for Events, then closes before they come: its timer stops and its request never settles.
  const open = asked;
  orphan = true;
  now += 1000;
  dialog.tick();
  await until(() => asked > open, "the request the dialog closes on");
  orphan = false;
  dialog.timers.length = 0;
  const panel = fakeCx();
  follow(panel, () => {});
  const before = asked;
  for (let i = 0; i < 12; i++) {
    now += 1000;
    panel.tick();
  }
  const answered = () => until(() => hubStatus().at === now, "the hub's answer to this tick");
  await answered();
  assert.ok(asked > before, "the panel asked the hub again once the dialog's timer had stopped");
  for (let i = 0; i < 70; i++) {
    now += 1000;
    panel.tick();
    await answered();
  }
  await pause(200);
  assert.equal(hubStatus().behind, false, "never behind: the hub answered all along");
  assert.equal(lines(join(home, LOG)).filter((l) => l.source === "hub State").length, 0, "no stall logged for a closed view's request");
});
