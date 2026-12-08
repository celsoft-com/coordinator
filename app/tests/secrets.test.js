// Repo Secrets: kept by the hub per repo, edited write-only, given as input to each machine running a slot of the
// repo, and used by scripts and Python there through coord-secrets, a follower's included, with no user step.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hubHome, makeRepo, startSlot, placeOn, putMachine, setHub, coord, json, node, sh, env, MOD } from "./helpers.js";

const VALUE = "p@ss w'rd \"x\" $HOME";
const STORE = (home) => join(home, ".local/state/coordinator/hub/secrets");
const HELD = (home, m) => join(home, "m", m, ".local/state/coordinator/secrets");

// Every file under a folder, read whole.
const everything = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map((f) => join(dir, f)).filter((f) => statSync(f).isFile()).map((f) => readFileSync(f, "utf8")).join("\n") : "");

// A hub ("hub", its own computer, runs agents too) and machine box, with repo demo; demo@t1 on the hub, and a second
// slot of demo in the same group on box with its worktree there: { home, lead, follower, worktree }.
function twoMachines(t) {
  // Its real path, as git reports it (the system's temp folder is behind a link on macOS).
  const home = realpathSync(hubHome(t));
  const checkout = makeRepo(home, "demo");
  writeFileSync(join(checkout, "secrets.tmpl"), "API_KEY={{ op://x/y }}\nDB_URL=\n");
  setHub(home, { self: "hub", machines: ["hub", "box"] });
  putMachine(home, "box");
  const lead = startSlot(home, "demo", "t1", "team");
  const follower = placeOn(home, "demo", "t2", "team");
  const boxDev = join(home, "m/box/Development/repos/org/demo");
  mkdirSync(join(boxDev, ".."), { recursive: true });
  sh(home, `git clone -q "${home}/remotes/demo.git" "${boxDev}" && git -C "${boxDev}" worktree add -q -b t2 "${home}/m/box/.herdr/worktrees/demo/t2"`);
  return { home, lead, follower, worktree: join(home, "m/box/.herdr/worktrees/demo/t2") };
}

// The slot prepared on its machine as every start prepares it (start.js), its secrets given there first.
const prepare = (home, slot, on) => node(home, `const { prepare } = await import(mod + "/worker/start.js"); console.log(JSON.stringify(prepare({ slot: ${JSON.stringify(slot)}, full: "org/demo", on: ${JSON.stringify(on)} })));`);

// coord-secrets on box, as a script there runs it (its launcher, beside coord's): { code, out, err }.
function onBox(home, cwd, args) {
  const r = spawnSync(join(home, "m/box/.local/share/coordinator/bin/coord-secrets"), args, { cwd, env: { ...env(home), HOME: join(home, "m/box") }, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test("secrets set from a repo and from one of its slots land in the one store, names and states out, never a value", (t) => {
  const { home } = twoMachines(t);
  let v = JSON.parse(coord(home, ["secrets", "set", "demo", "--json"], home, JSON.stringify({ API_KEY: VALUE })).out);
  assert.deepEqual(v.keys, [{ name: "API_KEY", declared: true, state: "filled" }, { name: "DB_URL", declared: true, state: "missing" }]);
  v = JSON.parse(coord(home, ["secrets", "set", "demo@t2", "--json"], home, JSON.stringify({ DB_URL: "postgres://h/db", EXTRA: "" })).out);
  assert.deepEqual(v.keys.map((k) => [k.name, k.state]), [["API_KEY", "filled"], ["DB_URL", "filled"], ["EXTRA", "empty"]]);
  assert.deepEqual(json(home, ["secrets", "demo@t1"]).keys, v.keys, "every slot of the repo sees the repo's");
  const file = join(STORE(home), "demo.env");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(STORE(home)).mode & 0o777, 0o700);
  assert.equal(sh(home, `. "${file}" && printf %s "$API_KEY"`), VALUE, "an env file sh reads back exactly");
  // Removed by name; a bad name or a value that isn't text refused.
  v = JSON.parse(coord(home, ["secrets", "set", "demo", "--json"], home, JSON.stringify({ EXTRA: null })).out);
  assert.deepEqual(v.keys.map((k) => k.name), ["API_KEY", "DB_URL"]);
  assert.match(coord(home, ["secrets", "set", "demo"], home, JSON.stringify({ "bad-name": "x" })).err, /isn't a name a shell takes/);
  assert.match(coord(home, ["secrets", "set", "nope"], home, "{}").err, /isn't one of the hub's repos/);
  assert.ok(!JSON.stringify(v).includes("postgres"));
  // An agent never sets a value.
  const asAgent = spawnSync("node", [join(MOD, "hub/hub-run.js"), "secrets", "set", "demo"], { env: { ...env(home), COORD_AS_SLOT: "demo@t1" }, input: JSON.stringify({ API_KEY: "x" }), encoding: "utf8" });
  assert.match(asAgent.stderr, /Only the user sets/);
});

test("a follower slot of the repo on another machine runs a script and Python with the secret, nothing asked of the user", (t) => {
  const { home, follower, worktree } = twoMachines(t);
  coord(home, ["secrets", "set", "demo"], home, JSON.stringify({ API_KEY: VALUE }));
  assert.equal(existsSync(HELD(home, "box")), false, "nothing on box before a slot of demo starts there");
  prepare(home, follower, "box");
  const held = join(HELD(home, "box"), "demo.env");
  assert.equal(statSync(held).mode & 0o777, 0o600);
  assert.equal(statSync(HELD(home, "box")).mode & 0o777, 0o700);
  const launch = readFileSync(join(home, "m/box/.local/state/coordinator/launch/demo/t2/launch.json"), "utf8");
  assert.ok(!launch.includes("p@ss"), "the launch file holds no value");
  // A script and python3, run there through the package.
  const script = join(worktree, "use.sh");
  writeFileSync(script, `#!/bin/sh\n[ "$API_KEY" = '${VALUE.replaceAll("'", "'\\''")}' ] && echo used\n`, { mode: 0o755 });
  let r = onBox(home, worktree, ["run", "./use.sh"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "used\n");
  r = onBox(home, worktree, ["run", "python3", "-c", `import os, sys; sys.exit(0 if os.environ["API_KEY"] == ${JSON.stringify(VALUE)} else 3)`]);
  assert.equal(r.code, 0, r.err);
  assert.equal(onBox(home, worktree, ["run", "sh", "-c", "exit 7"]).code, 7, "the command's own exit");
  r = onBox(home, worktree, ["names"]);
  assert.equal(r.out, "API_KEY\tfilled\n");
  assert.equal(onBox(home, worktree, ["file"]).out.trim(), held);
  assert.match(onBox(home, join(home, "m/box"), ["run", "true"]).err, /isn't one with an origin/);
  // Its `secret` for the name the user filled asks nothing; one with no value is the user's to fill.
  assert.match(coord(home, ["secrets", "add", "API_KEY", "--slot", follower]).out, /has a value already/);
  assert.match(coord(home, ["secrets", "add", "STRIPE_KEY", "--slot", follower]).out, /Added STRIPE_KEY; the user was told/);
  assert.equal(onBox(home, worktree, ["names"]).out, "API_KEY\tfilled\nSTRIPE_KEY\tempty\n", "the added name given to box at once");
  // A change reaches box at once; a value is never in State, the hub's log, a launch file, or any command line.
  coord(home, ["secrets", "set", "demo"], home, JSON.stringify({ API_KEY: "rotated" }));
  assert.equal(onBox(home, worktree, ["run", "sh", "-c", 'test "$API_KEY" = rotated']).code, 0);
  const seen = [everything(join(home, ".local/state/coordinator/hub/log")), everything(join(home, ".local/state/coordinator/launch")), everything(join(home, "m/box/.local/state/coordinator/launch")),
    readFileSync(join(home, "hc.log"), "utf8"), existsSync(join(home, "ssh.log")) ? readFileSync(join(home, "ssh.log"), "utf8") : ""].join("\n");
  for (const v of ["p@ss", "rotated"]) assert.ok(!seen.includes(v), `${v} never kept or passed`);
});

test("the hub gives a machine only the repos it runs slots of, only when changed, and takes them back", (t) => {
  const { home, follower } = twoMachines(t);
  coord(home, ["secrets", "set", "demo"], home, JSON.stringify({ API_KEY: "a" }));
  prepare(home, follower, "box");
  let r = json(home, ["secrets", "give"]);
  assert.deepEqual(r.box, { given: [], forgot: [] }, "box's copy is current: nothing sent");
  assert.deepEqual(r.hub, { given: [], forgot: [] }, "given to the hub's own computer, which runs demo@t1, as the value was set");
  assert.ok(existsSync(join(home, ".local/state/coordinator/secrets/demo.env")));
  // The follower moved off box: box's copy taken back at the next give.
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); writeSlot(${JSON.stringify(follower)}, { machine: "hub" }); console.log("{}");`);
  r = json(home, ["secrets", "give"]);
  assert.deepEqual(r.box, { given: [], forgot: ["demo"] });
  assert.equal(existsSync(join(HELD(home, "box"), "demo.env")), false);
  // Switching a machine off takes every copy off it.
  prepare(home, follower, "box");
  assert.ok(existsSync(join(HELD(home, "box"), "demo.env")));
  node(home, `const { forgetOn } = await import(mod + "/worker/secrets-store.js"); forgetOn("box"); console.log("{}");`);
  assert.equal(existsSync(HELD(home, "box")), false);
});

test("once, the old .env.secrets are moved in: newest value wins, lossless worktree copies deleted, main checkouts left", (t) => {
  const { home, lead, follower } = twoMachines(t);
  const old = (file, text, secondsAgo) => {
    writeFileSync(file, text);
    const at = new Date(Date.now() - secondsAgo * 1000);
    utimesSync(file, at, at);
  };
  const checkout = join(home, "Development/repos/org/demo/.env.secrets");
  old(checkout, "export API_KEY=old\nDB_URL=\"postgres://u:p w@h/db\" # the db\nEMPTY=\n", 300);
  old(join(lead, ".env.secrets"), "API_KEY='new one'\nDB_URL=\"postgres://u:p w@h/db\"\n", 100);
  const boxTree = join(home, "m/box/.herdr/worktrees/demo/t2/.env.secrets");
  old(boxTree, "API_KEY=old\nONLY_BOX=b\n", 200);
  const r = json(home, ["secrets", "import"]);
  assert.equal(r.done, true);
  assert.deepEqual(r.repos.demo.names.sort(), ["API_KEY", "DB_URL", "EMPTY", "ONLY_BOX"]);
  assert.deepEqual(r.repos.demo.differed, ["API_KEY"]);
  const kept = node(home, `const { parse } = await import(mod + "/worker/secrets.js"); const fs = await import("node:fs"); console.log(JSON.stringify(Object.fromEntries(parse(fs.readFileSync(${JSON.stringify(join(STORE(home), "demo.env"))}, "utf8")))));`);
  assert.deepEqual(kept, { API_KEY: "new one", DB_URL: "postgres://u:p w@h/db", EMPTY: "", ONLY_BOX: "b" });
  assert.equal(existsSync(join(lead, ".env.secrets")), false, "a worktree copy the store holds whole is deleted");
  assert.equal(existsSync(boxTree), true, "box's held an older API_KEY, so it's left");
  assert.equal(existsSync(checkout), true, "the user's main checkout's is left");
  assert.deepEqual(r.left.map((l) => l.path).sort(), [boxTree, checkout].sort());
  assert.equal(r.dropped, 1);
  assert.deepEqual(json(home, ["secrets", "import"]), { done: false }, "only once");
  void follower;
});
