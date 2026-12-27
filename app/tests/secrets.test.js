// Repo Secrets: kept by the hub per repo, edited write-only, never given to an agent: they reach only a managed script
// the user reviewed and approved (and landing scripts approved the same way), as input to its step on the slot's
// machine, put into that process's environment alone, its output masked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratch, hubHome, makeRepo, startSlot, placeOn, putMachine, setHub, coord, json, node, sh, env, MOD } from "./helpers.js";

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
const prepare = (home, slot, on) => node(home, `const { prepare } = await import(mod + "/worker/start.js"); console.log(JSON.stringify(await prepare({ slot: ${JSON.stringify(slot)}, full: "org/demo", on: ${JSON.stringify(on)} })));`);

// The hub's coord as the slot's agent sends it on the bus (hub-run.js as its slot): { code, out, err }.
function asAgent(home, slot, args, input) {
  const r = spawnSync("node", [join(MOD, "hub/hub-run.js"), ...args], { cwd: home, env: { ...env(home), COORD_AS_SLOT: slot }, input, encoding: "utf8" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const script = (home, slot, body) => asAgent(home, slot, ["feature", "scripts", slot, "--action", "run"], JSON.stringify(body));
const propose = (home, slot, body) => asAgent(home, slot, ["feature", "scripts", slot, "--action", "propose"], JSON.stringify(body));
const scriptsOf = (home) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state().repoPlugins?.demo?.plugins?.scripts ?? null));`);
// The user's decision, as the hub's server runs it, which delivers the messages it sends.
const decide = (home, change) => node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const r = await runHere(["feature", "scripts", "demo", "--change", ${JSON.stringify(JSON.stringify(change))}], { methods: { send: () => ({ state: "delivered" }) } }); console.log(JSON.stringify({ code: r.code ?? 0, err: r.stderr }));`);
const approve = (home, name) => decide(home, { approve: { name, hash: scriptsOf(home).items.find((x) => x.name === name).proposed.hash } });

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

test("managed scripts are one pool: any repo's slot runs the approved content itself with its own repo's secrets, masked, the ones it lacks named", (t) => {
  const { home, follower, worktree } = twoMachines(t);
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); writeSlot(${JSON.stringify(follower)}, { machine: "box" }); console.log("{}");`);
  makeRepo(home, "other");
  const bTree = startSlot(home, "other", "b1");
  const b = "other@b1";
  coord(home, ["secrets", "set", "demo"], home, JSON.stringify({ API_KEY: VALUE, DB_URL: "postgres://h/db" }));
  coord(home, ["secrets", "set", "other"], home, JSON.stringify({ API_KEY: "other-key-1" }));
  mkdirSync(join(worktree, "tools"));
  const content = `console.log("key", process.env.API_KEY, "db", process.env.DB_URL ?? "none", "args", process.argv.slice(2).join(","), "cwd", process.cwd());\n`;
  writeFileSync(join(worktree, "tools/show.mjs"), content);
  assert.match(script(home, follower, { name: "show" }).err, /There's no managed script show of demo/);
  // Proposed from the worktree with what it does; one that isn't one self-contained file is refused, saying why.
  assert.match(propose(home, follower, { name: "show", path: "tools/show.mjs" }).err, /Say what the script does/);
  writeFileSync(join(worktree, "tools/bad.mjs"), `import x from "lodash";\nimport { join } from "node:path";\n`);
  assert.match(propose(home, follower, { name: "bad", path: "tools/bad.mjs", description: "x" }).err, /It imports lodash: A managed script is one self-contained file/);
  writeFileSync(join(worktree, "tools/bad.py"), "print(1)\n");
  assert.match(propose(home, follower, { name: "bad", path: "tools/bad.py", description: "x" }).err, /Python without uv's inline/);
  assert.match(propose(home, follower, { name: "x", path: "../outside.mjs", description: "x" }).err, /isn't a file's path in the repo/);
  let r = propose(home, follower, { name: "show", path: "tools/show.mjs", description: "Shows its environment", args: "[words...]" });
  assert.equal(r.code, 0, r.err);
  let s = scriptsOf(home).items[0];
  assert.deepEqual([s.proposed.content, s.proposed.description, s.proposed.args, s.proposed.by, s.approved], [content, "Shows its environment", "[words...]", follower, undefined]);
  // Waiting, it runs for no caller; an agent can't approve it; the user approves exactly what they read.
  for (const [slot, name] of [[follower, "show"], [b, "demo/show"]]) assert.match(JSON.parse(script(home, slot, { name }).out).said, /waits for the user's review, as the task script(-2)? of your Runbook/);
  const waiting = node(home, `const { waitersOf } = await import(mod + "/shared/feature-scripts.js"); const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(waitersOf(hubLog().state(), "demo/show").map((w) => [w.slot, w.step.text])));`);
  assert.deepEqual(waiting, [[follower, "Approve demo/show for later use"], [follower, "Run demo/show"], [b, "Run demo/show"]], "each ask a task of its slot's Runbook until the user decides");
  assert.match(asAgent(home, follower, ["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name: "show", hash: s.proposed.hash } })]).err, /Only the user/);
  assert.match(coord(home, ["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name: "show", hash: "0".repeat(64) } })]).err, /changed since it was shown/);
  const ok = approve(home, "show");
  assert.equal(ok.code, 0, ok.err);
  assert.equal(scriptsOf(home).items[0].approved.description, "Shows its environment");
  // Approved, it runs as its content, landed or not, in a folder of its own removed after, its output masked.
  r = script(home, follower, { name: "show", args: ["a b", "c"] });
  assert.equal(r.code, 0, r.err);
  let out = JSON.parse(r.out);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.match(out.output, /^key \[API_KEY\] db \[DB_URL\] args a b,c cwd (\S*coord-script-\S*)$/);
  assert.equal(existsSync(/cwd (\S+)$/.exec(out.output)[1]), false, "its folder is gone");
  assert.equal(out.missing, undefined);
  // The repo's file changed: what runs is still what the user approved.
  writeFileSync(join(worktree, "tools/show.mjs"), "console.log(JSON.stringify(process.env));\n");
  assert.match(JSON.parse(script(home, follower, { name: "show" }).out).output, /^key \[API_KEY\] db \[DB_URL\]/);
  // A slot of another repo runs it by repo/name with its own repo's secrets, never demo's: DB_URL, which other lacks,
  // is absent and named; masking uses other's value.
  r = script(home, b, { name: "demo/show" });
  assert.equal(r.code, 0, r.err);
  out = JSON.parse(r.out);
  assert.match(out.output, /^key \[API_KEY\] db none args/);
  assert.deepEqual(out.missing, ["DB_URL"]);
  assert.match(out.said, /other has no value for DB_URL.*`secret`/);
  assert.ok(!r.out.includes("other-key-1") && !r.out.includes("p@ss"));
  assert.match(script(home, b, { name: "show" }).err, /There's no managed script show of other/, "a bare name is the caller's repo's");
  // Listing: a repo's own, then its visible list; a search covers every repo's.
  const list = (slot, body = {}) => JSON.parse(asAgent(home, slot, ["feature", "scripts", slot, "--action", "list"], JSON.stringify(body)).out);
  const visible = (slot, body) => asAgent(home, slot, ["feature", "scripts", slot, "--action", "visible"], JSON.stringify(body));
  assert.deepEqual(list(follower).scripts, [{ script: "demo/show", description: "Shows its environment", args: "[words...]", uses: ["API_KEY", "DB_URL"], missing: [] }]);
  assert.deepEqual(list(b).scripts, []);
  for (const find of ["environment", "db_url", "demo/sh"]) assert.deepEqual(list(b, { find }).scripts.map((x) => [x.script, x.missing]), [["demo/show", ["DB_URL"]]], find);
  assert.deepEqual(list(b, { find: "nothing like it" }).scripts, []);
  assert.equal(visible(b, { name: "demo/show" }).code, 0);
  assert.deepEqual(list(b).scripts.map((x) => [x.script, x.visible]), [["demo/show", true]]);
  assert.equal(visible(b, { name: "demo/show", remove: true }).code, 0);
  assert.deepEqual(list(b).scripts, []);
  assert.match(visible(b, { name: "demo/nope" }).err, /no managed script nope of demo/);
  // A repo's own are always listed: taking one off, by either name, is refused, and nothing changes.
  const before = scriptsOf(home);
  for (const name of ["demo/show", "show"]) {
    const no = visible(follower, { name, remove: true });
    assert.notEqual(no.code, 0, name);
    assert.match(no.err, /demo\/show is demo's own script, and a repo's own scripts are always listed/, name);
  }
  assert.deepEqual(scriptsOf(home), before);
  assert.deepEqual(list(follower).scripts.map((x) => x.script), ["demo/show"]);
  // An approved script's content proposed again, under another name or repo, is refused, naming it.
  writeFileSync(join(bTree, "dup.mjs"), content);
  assert.match(propose(home, b, { name: "dup", path: "dup.mjs", description: "x" }).err, /same content as demo\/show, approved already/);
  // A value is never in State, the hub's log, a launch file, or anything herdr-core or ssh was given.
  const seen = [everything(join(home, ".local/state/coordinator/hub/log")), everything(join(home, "m/box/.local/state/coordinator")),
    readFileSync(join(home, "hc.log"), "utf8"), existsSync(join(home, "ssh.log")) ? readFileSync(join(home, "ssh.log"), "utf8") : ""].join("\n");
  for (const v of ["p@ss", "postgres://h", "other-key-1"]) assert.ok(!seen.includes(v), `${v} never kept or passed`);
  // Declined, a waiting change goes and what was approved stays; removed, it's gone.
  propose(home, follower, { name: "show", path: "tools/show.mjs", description: "Shows it all" });
  assert.ok(scriptsOf(home).items[0].proposed);
  assert.equal(decide(home, { decline: "show" }).code, 0);
  assert.equal(scriptsOf(home).items[0].proposed, undefined);
  assert.ok(scriptsOf(home).items[0].approved);
  coord(home, ["feature", "scripts", "demo", "--change", JSON.stringify({ remove: "show" })]);
  assert.deepEqual(scriptsOf(home).items, []);
});

test("one decision answers every slot waiting on a script, a slot that can't be told keeping none of the others from it", (t) => {
  const { home, follower, worktree } = twoMachines(t);
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); writeSlot(${JSON.stringify(follower)}, { machine: "box" }); console.log("{}");`);
  mkdirSync(join(worktree, "tools"));
  writeFileSync(join(worktree, "tools/show.mjs"), "console.log(1);\n");
  assert.equal(propose(home, follower, { name: "show", path: "tools/show.mjs", description: "Shows 1" }).code, 0);
  assert.equal(script(home, "demo@t1", { name: "show" }).code, 0);
  const { hash } = scriptsOf(home).items[0].proposed;
  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
    let first = null;
    const send = (m) => { first ??= m.to; if (m.to === first) throw new Error("no answer from " + m.to); return { state: "delivered" }; };
    const r = await runHere(["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name: "show", hash: "${hash}" } })], { methods: { send } });
    console.log(JSON.stringify({ code: r.code, err: r.stderr, first, states: ["demo@t1", ${JSON.stringify(follower)}].map((k) => hubLog().state().slots[k].plugins.runbook.states.script.state) }));`);
  assert.deepEqual(r.states, ["done", "done"], JSON.stringify(r));
  assert.match(r.err, /no answer from/, "what failed is said");
});

test("a managed script's kind comes from its file alone, and a shell one runs by its #! line with only the secrets handed it", (t) => {
  const home = realpathSync(hubHome(t));
  const run = (path, content, more = {}) => node(home, `const { runContent, hashOf } = await import(mod + "/worker/scripts.js");
    const content = ${JSON.stringify(content)};
    console.log(JSON.stringify(runContent({ path: ${JSON.stringify(path)}, content, hash: hashOf(Buffer.from(content)), slot: "demo@t1", ...${JSON.stringify(more)} })));`, { STRAY: "from-the-machine" });
  assert.deepEqual(run("t.sh", '#!/bin/sh\necho "k=$API_KEY s=${STRAY:-none} $1"\n', { values: { API_KEY: "v1" }, unset: ["STRAY"], args: ["x"] }), { ok: true, status: 0, output: "k=[API_KEY] s=none x" });
  assert.deepEqual(run("t", 'echo plain "$STRAY"\n'.replace("echo", "#!/bin/sh\necho")), { ok: true, status: 0, output: "plain from-the-machine" });
  assert.throws(() => run("t.txt", "hello"), /one self-contained file/);
  assert.throws(() => node(home, `const { runContent } = await import(mod + "/worker/scripts.js"); runContent({ path: "a.sh", content: "echo", hash: "0".repeat(64), slot: "demo@t1" });`), /isn't what was approved/);
});

test("a managed script's output is answered whole, however long; with keep, output longer than that is kept whole in a private file instead", (t) => {
  const home = scratch(t);
  const content = 'for (let i = 1; i <= 2000; i++) console.log("line", i, process.env.API_KEY);\n';
  const run = (more = {}) => node(home, `const { runContent, hashOf } = await import(mod + "/worker/scripts.js");
    const content = ${JSON.stringify(content)};
    console.log(JSON.stringify(runContent({ path: "tools/big.mjs", content, hash: hashOf(Buffer.from(content)), slot: "demo@t1", values: { API_KEY: "v1" }, ...${JSON.stringify(more)} })));`);
  const whole = run();
  const lines = whole.output.split("\n");
  assert.equal(lines.length, 2000, "every line, none cut");
  assert.equal(lines[0], "line 1 [API_KEY]");
  const kept = run({ keep: 6000 });
  assert.equal(kept.output, null);
  assert.equal(kept.characters, whole.output.length);
  assert.ok(kept.file.startsWith(join(home, ".local/state/coordinator/script-output/")), kept.file);
  assert.equal(readFileSync(kept.file, "utf8"), `${whole.output}\n`, "kept whole, masked");
  assert.equal(statSync(kept.file).mode & 0o777, 0o600);
  assert.equal(statSync(dirname(kept.file)).mode & 0o777, 0o700);
  assert.equal(run({ keep: 1_000_000 }).output, whole.output, "short enough: answered as it is");
});

test("which secrets a script uses: the names it mentions and those it reads from its environment", async () => {
  const { usesOf, kindOf } = await import(join(MOD, "shared/feature-scripts.js"));
  assert.deepEqual(usesOf('const a = process.env.CF_TOKEN; process.env["B_KEY"]; process.env.HOME; process.env.COORD_SLOT; // API_KEY', ["API_KEY", "OTHER"], "x.mjs"), ["API_KEY", "CF_TOKEN", "B_KEY"]);
  assert.deepEqual(usesOf('# /// script\n# ///\nimport os\nos.environ["AWS_ACCESS_KEY_ID"]\nos.getenv("TF_VAR_x")\n', [], "x.py"), ["AWS_ACCESS_KEY_ID", "TF_VAR_x"]);
  assert.deepEqual(usesOf('#!/bin/bash\ncurl -H "$GITHUB_TOKEN" ${CLOUDFLARE_API_TOKEN} $HOME $x', [], "x.sh"), ["GITHUB_TOKEN", "CLOUDFLARE_API_TOKEN"]);
  assert.deepEqual(usesOf('#!/bin/sh\ncd "${MISE_PROJECT_ROOT:-.}"\necho ${OPT_A-a} ${OPT_B:+b} ${REQ_C:?needed}\n: "${SET_D:=d}"\necho "$SET_D" "${API_KEY}"\n', ["API_KEY", "OPT_A"], "x.sh"), ["API_KEY", "REQ_C"], "a variable read only with a default, or given one, isn't a secret it uses");
  assert.deepEqual(usesOf('#!/bin/sh\necho ${MY_TOKEN:-none} $MY_TOKEN\n', [], "x.sh"), ["MY_TOKEN"], "read plainly once, it counts");
  assert.deepEqual(kindOf("a.py", "#!/usr/bin/env -S uv run --script\n# /// script\n# dependencies = [\"httpx\"]\n# ///\n"), { kind: "uv" });
  assert.deepEqual(kindOf("deploy", "#!/usr/bin/env zsh\n"), { kind: "shell" });
  assert.deepEqual(kindOf("a.mjs", 'import { x } from "node:fs";\nconst y = await import("node:path");\n'), { kind: "node" });
  assert.match(kindOf("a.js", 'const z = require("./z");\n').why, /It imports \.\/z/);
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
