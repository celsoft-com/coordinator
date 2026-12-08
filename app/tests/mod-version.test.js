// The coordinator mod's version (shared/version.json) is raised only as a landing pushes: this repo's Before landing
// script (app/pre-land.mjs) raises it past origin's default branch, so branches never change it, never clash on it as
// they rebase, and never land two mods under one number. Run the real way: a scratch repo holding a copy of the mod
// and the script as its pre_land, landed through the hub's Landing Queue.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
// A change to one of the mod's files (its own, or one in a folder of coord's), committed as a branch makes it: its
// version left as it was.
const change = (home, w, file) => sh(home, `echo "// ${file}" >> app/mods/coordinator/${file} && git commit -q -am ${file.replace(/\W/g, "-")}`, w);
// The same change as branches made it before, its version raised with app-version.
const raised = (home, w, file) => sh(home, `echo "// ${file}" >> app/mods/coordinator/${file} && node app/mod-version.mjs && git commit -q -am ${file.replace(/\W/g, "-")}`, w);
const origin = (home, checkout, format) => sh(home, `git fetch -q origin && git log -1 --format=${format} origin/main`, checkout).trim();

test("two branches that each change the mod rebase onto each other without touching version.json, and land under different numbers, each raised past origin's", async (t) => {
  const home = scratch(t);
  const checkout = modRepo(home);
  const n = version(home, checkout).version;
  const a = startSlot(home, "coordinator", "va");
  const b = startSlot(home, "coordinator", "vb");
  change(home, a, "main.js");
  change(home, b, "hub/server.js");
  change(home, b, "shared/derive.js");
  assert.equal(sh(home, "git diff --name-only origin/main HEAD", b).includes("version.json"), false, "a branch never changes version.json");

  const first = await landAs(home, "coordinator@va");
  assert.match(first.out, /^Landed coordinator@va/, first.err);
  assert.equal(version(home, checkout, "origin/main").version, n + 1, "raised past origin's at landing");
  assert.deepEqual(version(home, checkout, "origin/main").hashes, await hashes(a));
  assert.equal(origin(home, checkout, "%s"), `chore(app): raise the mod to version ${n + 1}`);
  assert.equal(sh(home, "git diff --name-only origin/main~1 origin/main", checkout).trim(), FILE, "the added commit holds version.json alone");

  // b is behind: it holds the Turn to rebase, which git does with no clash, since only a's landing changed version.json.
  await landAs(home, "coordinator@vb");
  await until(home, (s) => s.queues?.coordinator?.turn?.step === "rebase", "b's rebase Turn");
  sh(home, "git fetch -q origin", b);
  const rebase = spawnSync("git", ["rebase", "-q", "origin/main"], { cwd: b, env: env(home), encoding: "utf8" });
  assert.equal(rebase.status, 0, `the rebase clashed: ${rebase.stdout}${rebase.stderr}`);
  assert.deepEqual(version(home, b), version(home, checkout, "origin/main"), "the rebase leaves b with origin's version.json");

  const again = await landAs(home, "coordinator@vb");
  assert.match(again.out, /^Landed coordinator@vb/, again.err);
  const landed = version(home, checkout, "origin/main");
  assert.equal(landed.version, n + 2, "raised past origin's at landing");
  assert.deepEqual(landed.hashes, await hashes(b), "its hashes are what landed");
  assert.equal(origin(home, checkout, "%s"), `chore(app): raise the mod to version ${n + 2}`);
});

test("a landing whose mod is origin's, or (a branch from before) already past it, adds no commit", async (t) => {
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
  raised(home, d, "shared/derive.js");
  raised(home, d, "worker/coord.js");
  assert.equal(version(home, d).version, n + 2, "raised twice while working, as branches did before");
  assert.match((await landAs(home, "coordinator@vd")).out, /^Landed coordinator@vd/);
  assert.equal(origin(home, checkout, "%s"), "worker-coord-js", "already past origin's with these hashes: no commit");
  assert.equal(version(home, checkout, "origin/main").version, n + 2, "never lowered");
});

test("app-check passes in a checkout whose mod changed with its version left as it was", (t) => {
  const home = scratch(t);
  const root = join(APP, "..");
  const copy = join(home, "repo");
  for (const d of ["app", "skills", "mise-tasks"]) cpSync(join(root, d), join(copy, d), { recursive: true });
  writeFileSync(join(copy, "app/mods/coordinator/main.js"), readFileSync(join(copy, "app/mods/coordinator/main.js"), "utf8") + "// changed\n");
  // herdr-core as app-check last checked it.
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "hc"), `#!/bin/sh\necho hc ${JSON.parse(readFileSync(join(APP, "tests/herdr-core-checked.json"), "utf8")).hc}\n`);
  chmodSync(join(bin, "hc"), 0o755);
  const r = spawnSync("zsh", [join(copy, "mise-tasks/app-check")], { env: { ...process.env, MISE_PROJECT_ROOT: copy, PATH: `${bin}:${process.env.PATH}` }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /every file parses/);
});
