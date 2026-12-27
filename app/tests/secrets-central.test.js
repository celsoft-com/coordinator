// One list of secrets for every repo (worker/secrets-store.js): a value set once reaches each approved script that
// names it, whichever repo's slot runs it, and no other secret does; the lists each repo had before are moved into it
// as the hub's server starts, with no value lost; and only the user sets, picks or removes one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, coord, json, node, sh, env, freePort, MOD } from "./helpers.js";

const STORE = (home) => join(home, ".local/state/coordinator/hub/secrets");
const LIST = (home) => join(STORE(home), "secrets.json");
const A = "demo@t1";
const B = "other@b1";

// A hub with repos demo and other, a slot of each.
function twoRepos(t) {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  makeRepo(home, "other");
  const demo = startSlot(home, "demo", "t1");
  startSlot(home, "other", "b1");
  return { home, checkout, demo };
}
const set = (home, values) => coord(home, ["secrets", "set", "--json"], home, JSON.stringify(values));
// The script `name` of demo's, approved by the user.
function approved(home, name, path, content) {
  const hash = createHash("sha256").update(content).digest("hex");
  for (const change of [{ propose: { name, path, content, hash, description: "Shows it" } }, { approve: { name, hash } }]) {
    const r = coord(home, ["feature", "scripts", "demo", "--change", JSON.stringify(change)]);
    assert.equal(r.code, 0, r.err);
  }
}
// A bus type sent by a slot's agent: { code, stdout, stderr }.
const bus = (home, slot, type, body = {}) => node(home, `
  const { handle } = await import(mod + "/hub/bus.js"); const { runHere } = await import(mod + "/worker/coord.js");
  const r = await handle(${JSON.stringify(slot)}, ${JSON.stringify(type)}, ${JSON.stringify(body)}, (args, env, input) => runHere(args, { as: env.COORD_AS_SLOT, input, methods: { send: () => ({ state: "delivered" }) } }));
  console.log(JSON.stringify(r));`);
const ran = (home, slot) => JSON.parse(bus(home, slot, "script", { name: "demo/show" }).stdout);
// The lists each repo had before there was one: hub/secrets/<repo>.env.
function before(home, lists) {
  mkdirSync(STORE(home), { recursive: true, mode: 0o700 });
  for (const [repo, text] of Object.entries(lists)) writeFileSync(join(STORE(home), `${repo}.env`), text, { mode: 0o600 });
}
// The hub's server started, until `done` says so, then ended.
async function serving(t, home, done) {
  const server = spawn("node", [join(MOD, "hub/hub-run.js"), "serve"], { cwd: home, env: { ...env(home), COORD_API_PORT: String(freePort()) }, stdio: "ignore" });
  const ended = new Promise((r) => server.on("exit", r));
  t.after(() => server.kill("SIGKILL"));
  for (let i = 0; i < 600 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(done(), "the server did it as it started");
  server.kill("SIGKILL");
  await ended;
}

// API_KEY named plainly, REGION only with a default, and OTHER_TOKEN never: found by its value's shape alone.
const SHOW = '#!/bin/sh\necho "key ${API_KEY} region ${REGION:-none}"\nenv | grep -c "^OTHER_" || true\n';

test("a secret set once reaches a script that names it, for slots of two repos, and none it doesn't name; removed, later runs no longer get it", (t) => {
  const { home } = twoRepos(t);
  const v = JSON.parse(set(home, { API_KEY: "s3cret-1", REGION: "r3gion-1", OTHER_TOKEN: "0ther-1" }).out);
  assert.deepEqual(v.keys.map((k) => [k.name, k.state]), [["API_KEY", "filled"], ["OTHER_TOKEN", "filled"], ["REGION", "filled"]]);
  assert.equal(statSync(LIST(home)).mode & 0o777, 0o600);
  assert.equal(statSync(STORE(home)).mode & 0o777, 0o700);
  approved(home, "show", "show.sh", SHOW);
  for (const slot of [A, B]) {
    const r = ran(home, slot);
    assert.equal(r.output, "key [API_KEY] region [REGION]\n0", `${slot}: every secret it names, one read with a default too, and no other`);
    assert.equal(r.missing, undefined);
  }
  assert.equal(set(home, { API_KEY: null }).code, 0);
  for (const slot of [A, B]) {
    const r = ran(home, slot);
    assert.match(r.output, /^key  region \[REGION\]/);
    assert.deepEqual(r.missing, ["API_KEY"]);
  }
});

test("a landing script the user approved gets the secrets it names and no other", (t) => {
  const { home, checkout } = twoRepos(t);
  set(home, { API_KEY: "s3cret-1", OTHER_TOKEN: "0ther-1" });
  writeFileSync(join(checkout, "after.sh"), SHOW);
  chmodSync(join(checkout, "after.sh"), 0o755);
  assert.equal(coord(home, ["repo", "set", "demo", "--post-land", "after.sh"]).code, 0);
  approved(home, "after", "after.sh", SHOW);
  const r = node(home, `const { landingSecret } = await import(mod + "/hub/feature-scripts.js"); const { here } = await import(mod + "/worker/steps.js");
    const secret = landingSecret("demo", "post_land");
    console.log(JSON.stringify({ names: Object.keys(secret.values), ...here.script({ path: "after.sh", root: ${JSON.stringify(checkout)}, cwd: ${JSON.stringify(checkout)}, slot: "demo@t1", phase: "after", secret }) }));`);
  assert.deepEqual(r.names, ["API_KEY"]);
  assert.equal(r.output, "key [API_KEY] region none\n0");
});

test("the lists repos had are moved into the one as the hub's server starts: one value under a name becomes one secret, differing ones are all kept and given to no script until the user picks", async (t) => {
  const { home, demo } = twoRepos(t);
  approved(home, "show", "show.sh", SHOW);
  before(home, {
    demo: "API_KEY=from-demo\nREGION='it'\\''s one'\nEMPTY=\nPRIVATE_NAMES='zorblax\nplonk'\n",
    other: "API_KEY=from-other\nREGION='it'\\''s one'\nEMPTY=filled-here\n",
    // A repo no longer on the hub's list, its value the same as demo's.
    gone: "API_KEY=from-demo\nONLY_GONE=kept-too\n",
  });
  const told = () => existsSync(LIST(home)) && !readdirSync(STORE(home)).some((f) => f.endsWith(".env")) && JSON.stringify(node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state().messages ?? []));`)).includes("API_KEY");
  await serving(t, home, told);
  const list = () => json(home, ["secrets"]).keys;
  assert.deepEqual(list().map((k) => [k.name, k.state]), [["API_KEY", "differs"], ["EMPTY", "filled"], ["ONLY_GONE", "filled"], ["PRIVATE_NAMES", "filled"], ["REGION", "filled"]]);
  assert.deepEqual(list()[0].from, [["demo", "gone"], ["other"]], "each value by the repos that had it");
  const said = node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state().messages.filter((m) => m.to === "user").map((m) => m.text ?? m.message)));`);
  assert.equal(said.length, 1);
  assert.match(said[0], /API_KEY/);
  assert.doesNotMatch(JSON.stringify([said, list()]), /from-(demo|other)|zorblax/);

  // Nothing is given, and neither value lost, until the user picks; setting or removing it isn't a pick.
  assert.deepEqual([ran(home, A).missing, ran(home, B).missing], [["API_KEY"], ["API_KEY"]]);
  for (const v of ["new", "", null]) assert.match(set(home, { API_KEY: v }).err, /API_KEY.*different values.*pick/i);
  const held = readFileSync(LIST(home), "utf8");
  assert.ok(held.includes("from-demo") && held.includes("from-other"));
  assert.match(coord(home, ["secrets", "keep", "API_KEY", "demo2"]).err, /demo2/);
  assert.match(coord(home, ["secrets", "keep", "REGION", "demo"]).err, /REGION/);
  assert.equal(coord(home, ["secrets", "keep", "API_KEY", "other"]).code, 0);
  assert.equal(list()[0].state, "filled");
  assert.equal(node(home, `console.log(JSON.stringify((await import(mod + "/worker/secrets-store.js")).values(["API_KEY"])));`).API_KEY, "from-other");
  assert.ok(!readFileSync(LIST(home), "utf8").includes("from-demo"));
  assert.equal(ran(home, A).output, "key [API_KEY] region [REGION]\n0");

  // PRIVATE_NAMES came along whole: what demo pushes is checked with it, and refused once there's no list.
  writeFileSync(join(home, "Development/repos/org/demo/.coordinator/settings.json"), JSON.stringify({ land: "push", private_names: true }));
  sh(home, "git add -A && git commit -q -m settings && git push -q origin main", join(home, "Development/repos/org/demo"));
  sh(home, "git fetch -q && git reset -q --hard origin/main && echo Plonk > n.txt && git add n.txt && git commit -q -m n", demo);
  const push = () => bus(home, A, "push");
  assert.match(push().stderr, /holds private names[\s\S]*n\.txt, line 1/);
  sh(home, "git reset -q --hard HEAD^ && echo fine > n.txt && git add n.txt && git commit -q -m n", demo);
  set(home, { PRIVATE_NAMES: null });
  assert.match(push().stderr, /PRIVATE_NAMES has no value/);
  set(home, { PRIVATE_NAMES: "zorblax" });
  assert.equal(push().code, 0, push().stderr);
});

test("a move cut off after the one list was written, before a repo's went, is finished as the server next starts, with no value twice", (t) => {
  const { home } = twoRepos(t);
  const move = () => node(home, `console.log(JSON.stringify((await import(mod + "/worker/secrets-store.js")).moveIn()));`);
  before(home, { demo: "API_KEY=a\nREGION=x\n", other: "API_KEY=b\n" });
  assert.deepEqual(move().differing, ["API_KEY"]);
  before(home, { demo: "API_KEY=a\nREGION=x\n" });
  move();
  assert.deepEqual(json(home, ["secrets"]).keys.map((k) => [k.name, k.state, k.from]), [["API_KEY", "differs", [["demo"], ["other"]]], ["REGION", "filled", undefined]]);
  assert.deepEqual(readdirSync(STORE(home)), ["secrets.json"]);
  assert.deepEqual(move(), { moved: false, differing: [] }, "nothing left to do, nothing written");
});

test("an agent sees names alone and can't set, pick or remove a value", (t) => {
  const { home } = twoRepos(t);
  before(home, { demo: "API_KEY=from-demo\n", other: "API_KEY=from-other\nDB_URL=pg://x\n" });
  node(home, `console.log(JSON.stringify((await import(mod + "/worker/secrets-store.js")).moveIn()));`);
  const held = readFileSync(LIST(home), "utf8");
  const listed = bus(home, A, "secrets");
  assert.equal(listed.code ?? 0, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout).keys.map((k) => k.name), ["API_KEY", "DB_URL"]);
  assert.doesNotMatch(listed.stdout, /from-|pg:/);
  const as = (args, input) => node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const r = await runHere(${JSON.stringify(args)}, { as: "demo@t1", input: ${JSON.stringify(input ?? "")}, methods: {} }); console.log(JSON.stringify(r));`);
  for (const [args, input] of [[["secrets", "set"], '{"DB_URL":"x"}'], [["secrets", "set"], '{"DB_URL":null}'], [["secrets", "keep", "API_KEY", "demo"]]]) {
    const r = as(args, input);
    assert.notEqual(r.code ?? 0, 0, args.join(" "));
    assert.match(r.stderr, /Only the user/);
    assert.doesNotMatch(r.stdout + r.stderr, /from-|pg:/);
  }
  assert.equal(readFileSync(LIST(home), "utf8"), held, "nothing changed");
  const types = node(home, `const { TYPES, USER_TYPES } = await import(mod + "/hub/bus.js"); console.log(JSON.stringify([...Object.keys(TYPES), ...Object.keys(USER_TYPES)]));`);
  assert.deepEqual([...new Set(types.filter((x) => /secret/.test(x)))].sort(), ["secret", "secrets"]);
});
