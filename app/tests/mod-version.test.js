// This repo's Before landing script (app/pre-land.mjs) raises the coordinator mod's version past origin's default
// branch as each landing pushes, so a rebase never lands two different mods under one number. Run the real way: a
// scratch repo holding a copy of the mod and the script as its pre_land, landed through the hub's Landing Queue.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { scratch, makeHub, makeRepo, startSlot, sh, env, MOD, node } from "./helpers.js";

const APP = join(MOD, "../..");
const FILE = "app/mods/coordinator/shared/version.json";
const { hashes } = await import(pathToFileURL(join(APP, "mod-version.mjs")).href);

const stateOf = (home) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state()));`);
const landAs = (home, slot) =>
  new Promise((resolve) =>
    execFile("node", [join(MOD, "hub/hub-run.js"), "land", "--summary", `lands ${slot}`], { cwd: home, env: { ...env(home), COORD_AS_SLOT: slot } }, (e, out, err) =>
      resolve({ code: e ? e.code : 0, out, err })));
async function until(home, done, what) {
  for (let i = 0; i < 300; i++) {
    const s = stateOf(home);
    if (done(s)) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}: ${JSON.stringify(stateOf(home).queues)}`);
}

// A push repo holding a copy of the mod, its version recorded, with app/pre-land.mjs as its Before landing script.
function modRepo(home) {
  makeHub(home);
  const checkout = makeRepo(home, "coordinator");
  cpSync(MOD, join(checkout, "app/mods/coordinator"), { recursive: true });
  for (const f of ["mod-version.mjs", "pre-land.mjs"]) cpSync(join(APP, f), join(checkout, "app", f));
  writeFileSync(join(checkout, ".coordinator/settings.json"), JSON.stringify({ land: "push", pre_land: "app/pre-land.mjs" }));
  sh(home, "node app/mod-version.mjs && git add -A && git commit -q -m mod && git push -q origin main", checkout);
  return checkout;
}
const version = (home, cwd, ref = "HEAD") => JSON.parse(sh(home, `git show ${ref}:${FILE}`, cwd));
// A change to one of the mod's files (its own, or one in a folder of coord's), recorded with app-version, committed.
const change = (home, w, file) => sh(home, `echo "// ${file}" >> app/mods/coordinator/${file} && node app/mod-version.mjs && git add -A && git commit -q -m ${file.replace(/\W/g, "-")}`, w);
const origin = (home, checkout, format) => sh(home, `git fetch -q origin && git log -1 --format=${format} origin/main`, checkout).trim();

test("two branches that each raised the mod to one number, one landed and the other rebased onto it, land under different numbers", async (t) => {
  const home = scratch(t);
  const checkout = modRepo(home);
  const n = version(home, checkout).version;
  const a = startSlot(home, "coordinator", "va");
  const b = startSlot(home, "coordinator", "vb");
  change(home, a, "main.js");
  change(home, b, "hub/server.js");
  assert.deepEqual([version(home, a).version, version(home, b).version], [n + 1, n + 1], "each raised N to N+1 on its own");

  const first = await landAs(home, "coordinator@va");
  assert.match(first.out, /^Landed coordinator@va/, first.err);
  assert.equal(origin(home, checkout, "%s"), "main-js", "a branch already past origin's lands as it is");
  assert.equal(version(home, checkout, "origin/main").version, n + 1);

  // b is behind: it holds the Turn to rebase, which git merges cleanly, both sides raising the number alike.
  await landAs(home, "coordinator@vb");
  await until(home, (s) => s.queues?.coordinator?.turn?.step === "rebase", "b's rebase Turn");
  sh(home, "git fetch -q origin && git rebase -q origin/main", b);
  assert.equal(version(home, b).version, n + 1, "the rebase leaves b at origin's number, with other hashes");
  assert.notDeepEqual(version(home, b).hashes, version(home, checkout, "origin/main").hashes);

  const again = await landAs(home, "coordinator@vb");
  assert.match(again.out, /^Landed coordinator@vb/, again.err);
  const landed = version(home, checkout, "origin/main");
  assert.equal(landed.version, n + 2, "raised past origin's at landing");
  assert.deepEqual(landed.hashes, await hashes(b), "its hashes are what landed");
  assert.equal(origin(home, checkout, "%s"), `chore(app): raise the mod to version ${n + 2}`);
  assert.equal(sh(home, "git diff --name-only origin/main~1 origin/main", checkout).trim(), FILE, "the added commit holds version.json alone");
});

test("a landing whose mod is origin's, or already past it, adds no commit", async (t) => {
  const home = scratch(t);
  const checkout = modRepo(home);
  const n = version(home, checkout).version;
  const c = startSlot(home, "coordinator", "vc");
  sh(home, "echo x > notes.txt && git add notes.txt && git commit -q -m notes", c);
  assert.match((await landAs(home, "coordinator@vc")).out, /^Landed coordinator@vc/);
  assert.equal(origin(home, checkout, "%s"), "notes", "the mod untouched: no commit");
  assert.equal(version(home, checkout, "origin/main").version, n);

  const d = startSlot(home, "coordinator", "vd");
  sh(home, "git fetch -q origin && git reset -q --hard origin/main", d);
  change(home, d, "shared/derive.js");
  change(home, d, "worker/coord.js");
  assert.equal(version(home, d).version, n + 2, "raised twice while working");
  assert.match((await landAs(home, "coordinator@vd")).out, /^Landed coordinator@vd/);
  assert.equal(origin(home, checkout, "%s"), "worker-coord-js", "already past origin's with these hashes: no commit");
  assert.equal(version(home, checkout, "origin/main").version, n + 2, "never lowered");
});

test("a branch that never recorded its change lands with its version raised past origin's", async (t) => {
  const home = scratch(t);
  const checkout = modRepo(home);
  const n = version(home, checkout).version;
  const e = startSlot(home, "coordinator", "ve");
  writeFileSync(join(e, "app/mods/coordinator/main.js"), readFileSync(join(e, "app/mods/coordinator/main.js"), "utf8") + "// e\n");
  sh(home, "git commit -q -am e", e);
  assert.match((await landAs(home, "coordinator@ve")).out, /^Landed coordinator@ve/);
  assert.equal(version(home, checkout, "origin/main").version, n + 1);
  assert.deepEqual(version(home, checkout, "origin/main").hashes, await hashes(e));
});
