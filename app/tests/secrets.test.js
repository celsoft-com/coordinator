// Repo Secrets: kept by the hub per repo, edited write-only, never given to an agent: they reach only a managed script
// the user reviewed and approved (and landing scripts approved the same way), as input to its step on the slot's
// machine, put into that process's environment alone, its output masked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hubHome, makeRepo, startSlot, placeOn, putMachine, setHub, coord, json, node, sh, env, MOD } from "./helpers.js";

const VALUE = "p@ss w'rd \"x\" $HOME";
const STORE = (home) => join(home, ".local/state/coordinator/hub/secrets");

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

// The slot prepared on its machine as every start prepares it (start.js).
const prepare = (home, slot, on) => node(home, `const { prepare } = await import(mod + "/worker/start.js"); console.log(JSON.stringify(prepare({ slot: ${JSON.stringify(slot)}, full: "org/demo", on: ${JSON.stringify(on)} })));`);

// The hub's coord as the slot's agent sends it on the bus (hub-run.js as its slot): { code, out, err }.
function asAgent(home, slot, args, input) {
  const r = spawnSync("node", [join(MOD, "hub/hub-run.js"), ...args], { cwd: home, env: { ...env(home), COORD_AS_SLOT: slot }, input, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const script = (home, slot, body) => asAgent(home, slot, ["feature", "scripts", slot, "--action", "run"], JSON.stringify(body));
const propose = (home, slot, body) => asAgent(home, slot, ["feature", "scripts", slot, "--action", "propose"], JSON.stringify(body));
const scriptsOf = (home) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state().repoPlugins?.demo?.plugins?.scripts ?? null));`);
const approve = (home, name) => coord(home, ["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name, hash: scriptsOf(home).items.find((x) => x.name === name).proposed.hash } })]);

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

test("no agent has a way to run a command with the secrets: no coord-secrets, no `secrets run`, nothing in its brief, bus or PATH", async (t) => {
  const { home, follower } = twoMachines(t);
  coord(home, ["secrets", "set", "demo"], home, JSON.stringify({ API_KEY: VALUE }));
  prepare(home, follower, "box");
  for (const m of [home, join(home, "m/box")]) {
    assert.equal(existsSync(join(m, ".local/share/coordinator/bin/coord-secrets")), false);
    assert.equal(existsSync(join(m, ".local/state/coordinator/secrets")), false, "no machine holds a copy");
  }
  for (const args of [["secrets", "run", "printenv"], ["secrets", "file"], ["secrets", "names"]]) {
    const r = asAgent(home, follower, args);
    assert.ok(!`${r.out}${r.err}`.includes("p@ss"), args.join(" "));
    assert.notEqual(r.code, 0, `${args.join(" ")} is no command`);
  }
  const { brief } = await import(join(MOD, "shared/shared.js"));
  const { TYPES, AGENT_TOOL } = await import(join(MOD, "hub/bus.js"));
  const said = [brief("demo", "t2"), JSON.stringify(TYPES), JSON.stringify(AGENT_TOOL())].join("\n");
  assert.ok(!said.includes("coord-secrets"), "nothing tells an agent of coord-secrets");
  assert.ok(!Object.keys(TYPES).some((k) => /approve|scripts?_(set|add|change)/.test(k) && k !== "approved"), "no bus type approves or changes a managed script");
});

test("a managed script runs with the secrets only as the user approved it, from the main checkout on the slot's machine, its output masked", (t) => {
  const { home, follower, worktree } = twoMachines(t);
  coord(home, ["secrets", "set", "demo"], home, JSON.stringify({ API_KEY: VALUE, DB_URL: "postgres://h/db" }));
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); writeSlot(${JSON.stringify(follower)}, { machine: "box" }); console.log("{}");`);
  const main = join(home, "m/box/Development/repos/org/demo");
  mkdirSync(join(worktree, "tools"));
  writeFileSync(join(worktree, "tools/show.mjs"), `console.log("key", process.env.API_KEY, "args", process.argv.slice(2).join(","), "cwd", process.cwd());\nconsole.error("db", process.env.DB_URL);\n`);
  // Not declared: refused, naming none.
  assert.match(script(home, follower, { name: "show" }).err, /There's no managed script show of demo; it has none/);
  // Proposed from the worktree: its exact content kept for the user, who's told.
  let r = propose(home, follower, { name: "show", path: "tools/show.mjs" });
  assert.equal(r.code, 0, r.err);
  let s = scriptsOf(home).items[0];
  assert.equal(s.proposed.content, readFileSync(join(worktree, "tools/show.mjs"), "utf8"));
  assert.equal(s.proposed.by, follower);
  assert.equal(s.approved, undefined);
  assert.match(propose(home, follower, { name: "x", path: "../outside.mjs" }).err, /isn't a file's path in the repo/);
  // Waiting, it doesn't run; an agent can't approve it, by --change or any bus type.
  assert.match(script(home, follower, { name: "show" }).err, /waits for the user's review/);
  assert.match(asAgent(home, follower, ["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name: "show", hash: s.proposed.hash } })]).err, /Only the user/);
  assert.match(script(home, follower, { name: "nope" }).err, /There's no managed script nope of demo; there are show/);
  // The user approves exactly what they read: a stale hash refused.
  assert.match(coord(home, ["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name: "show", hash: "0".repeat(64) } })]).err, /changed since it was shown/);
  assert.equal(approve(home, "show").code, 0);
  assert.equal(scriptsOf(home).items[0].approved.content, s.proposed.content);
  // Only in the worktree, it isn't in the main checkout: nothing runs.
  r = script(home, follower, { name: "show" });
  assert.match(r.out, /There's no tools\/show.mjs in the repo/);
  // Landed: it runs there, in the main checkout, with the secrets in its environment, its output masked.
  sh(home, `git add tools && git commit -q -m show && git push -q origin HEAD:main && git -C "${main}" pull -q`, worktree);
  r = script(home, follower, { name: "show", args: ["a b", "c"] });
  assert.equal(r.code, 0, r.err);
  const out = JSON.parse(r.out);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.output, `key [API_KEY] args a b,c cwd ${main}\ndb [DB_URL]`);
  // A change made only in the worktree never runs: the main checkout's approved file does.
  writeFileSync(join(worktree, "tools/show.mjs"), `console.log(JSON.stringify(process.env));\n`);
  assert.match(JSON.parse(script(home, follower, { name: "show" }).out).output, /^key \[API_KEY\]/);
  // The main checkout's file changed: refused, run with nothing, and its new content waits for the user.
  writeFileSync(join(main, "tools/show.mjs"), `console.log("changed", process.env.API_KEY);\n`);
  r = script(home, follower, { name: "show" });
  assert.match(r.err, /isn't what the user approved, so it didn't run/);
  s = scriptsOf(home).items[0];
  assert.equal(s.proposed.content, `console.log("changed", process.env.API_KEY);\n`);
  assert.ok(s.approved, "what was approved stays approved until the user decides");
  assert.equal(approve(home, "show").code, 0);
  assert.equal(JSON.parse(script(home, follower, { name: "show" }).out).output, "changed [API_KEY]");
  // A value is never in State, the hub's log, a launch file, or anything herdr-core or ssh was given.
  const seen = [everything(join(home, ".local/state/coordinator/hub/log")), everything(join(home, "m/box/.local/state/coordinator")),
    readFileSync(join(home, "hc.log"), "utf8"), existsSync(join(home, "ssh.log")) ? readFileSync(join(home, "ssh.log"), "utf8") : ""].join("\n");
  for (const v of ["p@ss", "postgres://h"]) assert.ok(!seen.includes(v), `${v} never kept or passed`);
  // Declined, a waiting change goes and what was approved stays; removed, it's gone.
  writeFileSync(join(main, "tools/show.mjs"), "console.log(1);\n");
  script(home, follower, { name: "show" });
  coord(home, ["feature", "scripts", "demo", "--change", JSON.stringify({ decline: "show" })]);
  assert.equal(scriptsOf(home).items[0].proposed, undefined);
  coord(home, ["feature", "scripts", "demo", "--change", JSON.stringify({ remove: "show" })]);
  assert.deepEqual(scriptsOf(home).items, []);
});

test("a landing script gets the secrets only while the user's approval holds, its output masked", (t) => {
  const { home } = twoMachines(t);
  coord(home, ["secrets", "set", "demo"], home, JSON.stringify({ API_KEY: VALUE }));
  const checkout = join(home, "Development/repos/org/demo");
  writeFileSync(join(checkout, "after.mjs"), `console.log("after", process.env.API_KEY ?? "none");\nprocess.exit(1);\n`);
  assert.equal(coord(home, ["repo", "set", "demo", "--post-land", "after.mjs"]).code, 0);
  const run = () => node(home, `const { landingSecret } = await import(mod + "/hub/feature-scripts.js"); const { here } = await import(mod + "/worker/steps.js");
    console.log(JSON.stringify(here.script({ path: "after.mjs", root: ${JSON.stringify(checkout)}, cwd: ${JSON.stringify(checkout)}, slot: "demo@t1", phase: "after", secret: landingSecret("demo", "post_land") })));`);
  assert.equal(run().output, "after none", "not approved: run with none");
  const content = readFileSync(join(checkout, "after.mjs"), "utf8");
  const pr = coord(home, ["feature", "scripts", "demo", "--change", JSON.stringify({ propose: { name: "after", path: "after.mjs", content, hash: createHash("sha256").update(content).digest("hex") } })]);
  assert.equal(approve(home, "after").code, 0, JSON.stringify(scriptsOf(home)));
  assert.equal(run().output, "after [API_KEY]", "approved: run with them, masked");
  writeFileSync(join(checkout, "after.mjs"), `console.log("after", process.env.API_KEY ?? "none");\n`);
  assert.equal(run().output, "after none", "changed since: run with none");
});

test("a landing's Before landing script the user approved runs with the secrets as the slot lands", (t) => {
  const { home, lead } = twoMachines(t);
  coord(home, ["secrets", "set", "demo"], home, JSON.stringify({ API_KEY: VALUE }));
  const checkout = join(home, "Development/repos/org/demo");
  const content = `import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.HOME + "/before.txt", String(process.env.API_KEY === ${JSON.stringify(VALUE)}));\n`;
  writeFileSync(join(checkout, "before.mjs"), content);
  sh(home, "git add before.mjs && git commit -q -m before && git push -q origin HEAD:main", checkout);
  assert.equal(coord(home, ["repo", "set", "demo", "--pre-land", "before.mjs", "--land", "push"]).code, 0);
  coord(home, ["feature", "scripts", "demo", "--change", JSON.stringify({ propose: { name: "before", path: "before.mjs", content, hash: createHash("sha256").update(content).digest("hex") } })]);
  assert.equal(approve(home, "before").code, 0);
  sh(home, "git pull -q --rebase origin main && echo x > x.txt && git add x.txt && git commit -q -m x", lead);
  const r = asAgent(home, "demo@t1", ["land", "--summary", "x"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(readFileSync(join(home, "before.txt"), "utf8"), "true");
});

test("nothing in the mod or the skills it ships reads or writes a .env.secrets", () => {
  const files = (dir) => readdirSync(dir, { recursive: true }).map((f) => join(dir, f)).filter((f) => statSync(f).isFile());
  const root = join(MOD, "../../..");
  const named = [...files(MOD), ...files(join(root, "skills/default")), ...files(join(root, "skills/extra"))].filter((f) => readFileSync(f, "utf8").includes(".env.secrets"));
  assert.deepEqual(named, []);
});
