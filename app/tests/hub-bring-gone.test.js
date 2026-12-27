// The mod's copy of State when the view that first asked the hub after a load closes while the hub's coord is checked
// against this mod's version: Herdr never settles that check's host call (its task's owner gone), and every later
// request to the hub waits on it, so another view asks again with the check made afresh. In a file of its own, since
// the check is once per loaded module.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fake } from "herdr";
import { fakeCx } from "gpui-kit";
import { scratch, makeHub, setHub, standIns, fakeHubApi, API, MOD, appMods } from "./helpers.js";

const asksVersion = (args) => String(args?.[4] ?? "").includes('install-code.js" --check "$c"');

test("a view closed while the hub's coord is checked against this mod's version has another view check again and follow the hub within seconds", { timeout: 120_000 }, async (t) => {
  const home = realpathSync(scratch(t));
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fake.homes = { m: home };
  fakeHubApi(fake);
  fake.shared = { "coordinator.settings": { hub: "m", seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } } };
  fake.coordCurrent = [];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.bin = standIns(home);
  fake.hubState = { seq: 5, slots: {}, groups: {}, issues: {} };
  fake.hubEvents = [];
  const real = Date.now;
  let now = real();
  let checks = 0;
  t.after(() => { fake.bin = null; fake.exec = null; fake.coordCurrent = []; Date.now = real; });
  // The dialog's check of the hub's version: Herdr leaves it pending for ever once the dialog closes.
  const asked = new Promise((resolve) => {
    fake.exec = (_cmd, args) => {
      if (!asksVersion(args)) throw new Error("only the version check is asked here");
      checks++;
      resolve();
      return new Promise(() => {});
    };
  });
  Date.now = () => now;
  const { follow, hubStatus } = await import(join(MOD, "hub-state.js"));
  const dialog = fakeCx();
  follow(dialog, () => {});
  await asked;
  assert.equal(checks, 1);
  dialog.timers.length = 0;
  // Every check after it answers: the hub's coord is this mod's.
  fake.exec = null;
  fake.coordCurrent = ["m"];
  const panel = fakeCx();
  follow(panel, () => {});
  for (let i = 0; i < 15; i++) {
    now += 1000;
    panel.tick();
  }
  await panel.settle();
  assert.equal(hubStatus().ready, true, "the panel checked again and loaded State once the dialog's timer had stopped");
});
