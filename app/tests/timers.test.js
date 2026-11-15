// Views redraw only when the hub's State changes or the user acts: nothing in the mod runs on a timer but Mod sync's
// check, the replication of State and the Slot view's look at which space is focused, and a check that finds nothing
// new writes nothing shared (a shared write redraws every view).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fake } from "herdr";
import { MOD } from "./helpers.js";

// The mod's own files with a timer, each for its reason.
const TIMERS = {
  "main.js": "Mod sync's check of the repo's mod folder",
  "hub-state.js": "State's replication, one request to the hub at a time",
  "slot-view.js": "which space is focused, from Herdr's own live data",
};

test("no mod file runs on a timer but Mod sync's check, State's replication and the Slot view's focus check", () => {
  for (const f of readdirSync(MOD).filter((f) => f.endsWith(".js"))) {
    const src = readFileSync(join(MOD, f), "utf8");
    if (/timer\.every\(|setInterval\(/.test(src)) assert.ok(f in TIMERS, `${f} runs on a timer: views redraw on State's Events and the user's actions only`);
  }
});

test("no mod file uses setTimeout, which Herdr's mods don't have", () => {
  for (const f of readdirSync(MOD).filter((f) => f.endsWith(".js")))
    assert.ok(!/setTimeout\(/.test(readFileSync(join(MOD, f), "utf8")), `${f} uses setTimeout: Herdr's mods have only cx.timer`);
});

test("a hub's setup check before it can run coord writes shared state only when its problems change", async () => {
  const { bootCheck, bootChecked } = await import(join(MOD, "bootstrap.js"));
  fake.exec = async () => ({ code: 255, stdout: "", stderr: "ssh: connect to host far: refused" });
  try {
    await bootCheck("far", "~/Development");
    const kept = fake.shared["coordinator.bootCheck"];
    assert.equal(bootChecked("far").problems[0].id, "reach");
    await bootCheck("far", "~/Development");
    assert.equal(fake.shared["coordinator.bootCheck"], kept, "the same problems: nothing written, so no view redraws");
    fake.exec = async () => ({ code: 0, stdout: "node\tv22.1.0\n", stderr: "" });
    await bootCheck("far", "~/Development");
    assert.equal(bootChecked("far"), null);
  } finally {
    fake.exec = null;
  }
});

test("Coordinator's settings are reloaded only when settings.json changes, not for what Mod sync or the State cache write beside it", async () => {
  const { followSettings } = await import(join(MOD, "store.js"));
  const { fakeCx } = await import("gpui-kit");
  const home = (await import("./helpers.js")).scratch();
  const kept = { appHome: fake.appHome, exec: fake.exec, watching: fake.watching };
  fake.appHome = home;
  let probes = 0;
  fake.exec = async (_cmd, args) => {
    if ((args ?? []).join(" ").includes("hub settings")) probes++;
    return { code: 9, stdout: "", stderr: "" };
  };
  fake.watching = [[`${home}/coordinator/sync-files.json`], [`${home}/coordinator/hub-state.json`], [`${home}/coordinator/settings.json`]];
  let loads = 0;
  try {
    const cx = fakeCx();
    followSettings(cx, () => loads++);
    for (let i = 0; i < 20 && fake.watching.length; i++) await cx.settle();
    await cx.settle();
    assert.equal(loads, 2, "once as it starts, once for settings.json; never for the files beside it");
  } finally {
    Object.assign(fake, kept);
  }
});
