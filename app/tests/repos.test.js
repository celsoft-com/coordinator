// A repo's settings on a hub (the user's over the repo's over the defaults) and its landing scripts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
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
  assert.deepEqual([r.draft_prs, r.catch_up], [false, "rebase"], "PRs open ready and catch up by rebasing unless set");
  r = json(home, ["repo", "set", "demo", "--draft-prs", "on", "--catch-up", "merge"]);
  assert.deepEqual([r.draft_prs, r.catch_up, r.from.draft_prs, r.from.catch_up], [true, "merge", "yours", "yours"]);
  r = json(home, ["repo", "set", "demo", "--draft-prs", "off", "--clear", "catch_up"]);
  assert.deepEqual([r.draft_prs, r.catch_up, r.from.catch_up], [false, "rebase", "default"]);
  assert.match(coord(home, ["repo", "set", "demo", "--catch-up", "fax"]).err, /"rebase" or "merge"/);
  assert.match(coord(home, ["repo", "set", "demo", "--land", "fax"]).err, /"push" or "pr"/);
  const refused = coord(home, ["repo", "nope"]).err;
  assert.ok(refused.includes(`There's no nope in ${join(home, "Development", "repos")} here.`), refused);
  assert.doesNotMatch(refused, /=>/);
});

// A script committed to the repo's default branch, as the checkout has it.
function script(home, checkout, path, body) {
  writeFileSync(join(checkout, path), `#!/bin/sh\n${body}\n`);
  chmodSync(join(checkout, path), 0o755);
  sh(home, `git add ${path} && git commit -q -m "add ${path}" && git push -q origin HEAD:main`, checkout);
}

const land = (home, cwd) =>
  node(home, `
    const { Landings } = await import(mod + "/hub/land.js");
    const told = [];
    let result = null, error = null;
    try { result = await new Landings({ landings: {}, save() {} }, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null }).land({ cwd: ${JSON.stringify(cwd)} }); } catch (e) { error = e.message; }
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
    const { Landings } = await import(${JSON.stringify(MOD + "/hub/land.js")});
    const store = { landings: {}, save() {} };
    const l = new Landings(store, { hc: () => "", tell: () => {}, addressOf: () => null });
    await l.land({ cwd: ${JSON.stringify(demo)} });
    await l.watch();
    console.log(JSON.stringify(store.landings["demo@t3"].during));`], { env: { ...env(home), PATH: `${bin}:${env(home).PATH}` }, encoding: "utf8" });
  const during = JSON.parse(out);
  assert.equal(during.ok, true);
  assert.equal(during.output, "still open: during");
});

test("a repo's own settings and profiles are read by the hub into State when they change, and worked out there as the hub works them out", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo", "push");
  coord(home, ["repos", "add", "org/demo"]);
  const own = () => node(home, `const { hubState } = await import(mod + "/worker/hub-log.js"); const d = await import(mod + "/shared/derive.js");
    const s = hubState(); console.log(JSON.stringify({ own: s.repoOwn?.["org/demo"] ?? null, settings: d.repoSettingsOf(s, "demo"), actions: d.actionsOf(s, ["demo"]) }));`);
  const events = () => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().after(0).filter((e) => e.type === "repo.own").length));`);
  let r = own();
  assert.deepEqual([r.own.settings, r.settings.land, r.settings.from.land], [{ land: "push" }, "push", "repo"], "read when added");
  assert.deepEqual(JSON.parse(coord(home, ["repo", "demo", "--json"]).out).from, r.settings.from, "the same as the hub works it out");
  const before = events();
  coord(home, ["repos", "read"]);
  assert.equal(events(), before, "nothing new, nothing recorded");
  mkdirSync(join(checkout, ".coordinator/profiles"), { recursive: true });
  writeFileSync(join(checkout, ".coordinator/profiles/team.json"), JSON.stringify({ actions: [{ label: "Release", task: "Cut a release." }] }));
  sh(home, "git add .coordinator && git commit -q -m profile && git push -q", checkout);
  coord(home, ["repo", "set", "demo", "--land", "pr"]);
  coord(home, ["repos", "read"]);
  r = own();
  assert.deepEqual([r.settings.land, r.settings.from.land, r.actions.map((a) => a.label)], ["pr", "yours", ["Release"]], "the user's own over the repo's; the repo's new profile's action");
  writeFileSync(join(checkout, ".coordinator/settings.json"), "{ broken");
  sh(home, "git commit -qam broken && git push -q", checkout);
  coord(home, ["repos", "read"]);
  assert.match(own().settings.error, /settings\.json on origin\/main isn't valid JSON/, "a broken one says so");
});
