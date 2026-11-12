// A repo's settings on a hub (the user's over the repo's over the defaults) and its landing scripts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, coord, json, node, sh, env, MOD } from "./helpers.js";

test("the user's settings for a repo win over the repo's, which win over the defaults; each says where it's from", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo", "push");
  let r = json(home, ["repo", "demo"]);
  assert.equal(r.land, "push");
  assert.equal(r.from.land, "repo");
  assert.equal(r.from.during_every, "default");
  r = json(home, ["repo", "set", "demo", "--land", "pr", "--during-every", "5"]);
  assert.deepEqual([r.land, r.from.land, r.during_every], ["pr", "yours", 5]);
  r = json(home, ["repo", "set", "demo", "--clear", "land"]);
  assert.deepEqual([r.land, r.from.land], ["push", "repo"]);
  assert.match(coord(home, ["repo", "set", "demo", "--land", "fax"]).err, /"push" or "pr"/);
  assert.match(coord(home, ["repo", "nope"]).err, /no nope/);
});

// A script committed to the repo's default branch, as the checkout has it.
function script(home, checkout, path, body) {
  writeFileSync(join(checkout, path), `#!/bin/sh\n${body}\n`);
  chmodSync(join(checkout, path), 0o755);
  sh(home, `git add ${path} && git commit -q -m "add ${path}" && git push -q origin HEAD:main`, checkout);
}

const land = (home, cwd) =>
  node(home, `
    const { Landings } = await import(mod + "/land.js");
    const told = [];
    let result = null, error = null;
    try { result = new Landings({ landings: {}, save() {} }, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null }).land({ cwd: ${JSON.stringify(cwd)} }); } catch (e) { error = e.message; }
    console.log(JSON.stringify({ result, error, told }));`);

test("a failing before-landing script refuses the landing, with its output, and nothing is pushed", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  script(home, checkout, "check.sh", 'echo "checking $COORD_SLOT ($COORD_PHASE)"; echo "tests failed" >&2; exit 1');
  coord(home, ["repo", "set", "demo", "--pre-land", "check.sh"]);
  const demo = startSlot(home, "demo", "t1");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const r = land(home, demo);
  assert.match(r.error, /Before landing \(check.sh\) failed, so nothing was pushed:\nchecking demo@t1 \(before\)\ntests failed/);
  const remote = execFileSync("git", ["rev-parse", "origin/main"], { cwd: checkout, encoding: "utf8" }).trim();
  sh(home, "git fetch -q origin", checkout);
  assert.equal(execFileSync("git", ["rev-parse", "origin/main"], { cwd: checkout, encoding: "utf8" }).trim(), remote);
});

test("a passing before-landing script lets it land; a failing after-landing one is told, and the work stays landed", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  script(home, checkout, "check.sh", "exit 0");
  script(home, checkout, "deploy.sh", 'echo "deploy broke" >&2; exit 2');
  coord(home, ["repo", "set", "demo", "--pre-land", "check.sh", "--post-land", "deploy.sh"]);
  const demo = startSlot(home, "demo", "t2");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const r = land(home, demo);
  assert.equal(r.error, null);
  assert.equal(r.result.method, "push");
  assert.deepEqual(r.told.map((x) => x.split(":")[0]), ["demo@t2", "user"]);
  assert.match(r.told[1], /After landing \(deploy.sh\) failed for demo@t2; the work stays landed:\ndeploy broke/);
});

test("a during-landing script runs while its PR is open, its last run kept", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo", "pr");
  script(home, checkout, "watch.sh", 'echo "still open: $COORD_PHASE"');
  coord(home, ["repo", "set", "demo", "--during-land", "watch.sh"]);
  const demo = startSlot(home, "demo", "t3");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const bin = join(home, "gh-bin");
  sh(home, `mkdir -p "${bin}"`);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\ncase "$*" in "pr create"*) echo https://github.com/o/demo/pull/1 ;; "pr view https://"*) echo '{"state":"OPEN"}' ;; *) exit 1 ;; esac\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const out = execFileSync("node", ["--input-type=module", "-e", `
    const { Landings } = await import(${JSON.stringify(MOD + "/land.js")});
    const store = { landings: {}, save() {} };
    const l = new Landings(store, { hc: () => "", tell: () => {}, addressOf: () => null });
    l.land({ cwd: ${JSON.stringify(demo)} });
    l.watch();
    console.log(JSON.stringify(store.landings["demo@t3"].during));`], { env: { ...env(home), PATH: `${bin}:${env(home).PATH}` }, encoding: "utf8" });
  const during = JSON.parse(out);
  assert.equal(during.ok, true);
  assert.equal(during.output, "still open: during");
});
