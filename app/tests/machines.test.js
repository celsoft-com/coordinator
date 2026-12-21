// The machines under the hub: added to its herdr-core with their host keys, coord kept there as the hub has it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, coord, json, node, MOD, hubHome, setHub } from "./helpers.js";

const KEYS = "ssh-ed25519 AAAAC3Nzabc root@box\necdsa-sha2-nistp256 AAAAE2Vjabc root@box\n";

test("known_hosts names a target's host as ssh does", (t) => {
  const r = node(scratch(t), `const m = await import(mod + "/worker/machines.js"); console.log(JSON.stringify(["box", "u@box", "u@box:22", "u@box:2222", "u@[fd00::1]:2222", ""].map(m.hostOf)));`);
  assert.deepEqual(r, ["box", "box", "box", "[box]:2222", "[fd00::1]:2222", null]);
});

test("the hub's SSH key is made once, then the same one is given each time", (t) => {
  const home = hubHome(t);
  const first = json(home, ["hub", "key"]).key;
  assert.match(first, /^ssh-ed25519 \S+ coordinator-hub@/);
  assert.equal(json(home, ["hub", "key"]).key, first);
  assert.equal(statSync(join(home, ".ssh/id_ed25519")).mode & 0o777, 0o600);
});

test("a machine is added with its host keys trusted for its host, and gets coord exactly as the hub has it", (t) => {
  const home = hubHome(t);
  const blind = coord(home, ["machine", "add", "box", "u@box"], home, "");
  assert.equal(blind.code, 2, "never trusted blind");
  assert.match(blind.err, /No host keys/);
  assert.deepEqual(json(home, ["machine", "ls"]).machines, []);

  const r = JSON.parse(coord(home, ["machine", "add", "box", "u@box"], home, KEYS).out);
  assert.equal(r.added, true);
  assert.equal(r.updated, true);
  assert.match(readFileSync(join(home, ".ssh/known_hosts"), "utf8"), /^box ssh-ed25519 AAAAC3Nzabc\nbox ecdsa-sha2-nistp256 AAAAE2Vjabc\n$/);
  const there = join(home, "m/box/.local/share/coordinator");
  assert.equal(readlinkSync(join(there, "current")), "code", "the hub's copy, rsynced into code/");
  assert.equal(readFileSync(join(there, "current/worker/coord.js"), "utf8"), readFileSync(join(MOD, "worker/coord.js"), "utf8"));
  assert.ok(existsSync(join(there, "current/shared/state.js")) && !existsSync(join(there, "current/hub")), "shared/ and worker/, never the hub's own code");
  assert.deepEqual(json(home, ["machine", "ls"]).machines.map((m) => m.name), ["box"]);

  // Again: nothing to add, and the same version there, so nothing copied; known_hosts not repeated.
  const again = JSON.parse(coord(home, ["machine", "add", "box", "u@box"], home, KEYS).out);
  assert.deepEqual([again.added, again.updated], [false, false]);
  assert.equal(readFileSync(join(home, ".ssh/known_hosts"), "utf8").split("\n").filter(Boolean).length, 2);

  // Another version there: rsynced to the hub's, a file the hub's copy doesn't have deleted.
  older(there, "shared.js");
  writeFileSync(join(there, "code/worker/stray.js"), "x");
  // What a version before managed scripts left there: the coord-secrets launcher and a copy of a repo's secrets.
  writeFileSync(join(there, "bin/coord-secrets"), "#!/bin/sh\n");
  mkdirSync(join(home, "m/box/.local/state/coordinator/secrets"), { recursive: true });
  writeFileSync(join(home, "m/box/.local/state/coordinator/secrets/demo.env"), "TOKEN=x\n");
  assert.deepEqual(json(home, ["machine", "update"]), { box: { updated: true } });
  assert.ok(!existsSync(join(there, "code/worker/stray.js")), "deleted");
  assert.ok(!existsSync(join(there, "bin/coord-secrets")) && !existsSync(join(home, "m/box/.local/state/coordinator/secrets")), "no coord-secrets, no copy of Repo Secrets left there");
  assert.equal(readFileSync(join(there, "current/shared/shared.js"), "utf8"), readFileSync(join(MOD, "shared/shared.js"), "utf8"));

  // The same version there but coord unable to start: copied at once, and the command runs.
  writeFileSync(join(there, "code/worker/refusal.js"), "export class Refusal {;\n");
  const ran = node(home, `const { coordOn } = await import(mod + "/worker/machines.js"); console.log(coordOn("box", ["stats"]).trim().split("\\n").pop());`);
  assert.ok(ran.sample.total > 0, "coord ran there");
  assert.equal(readFileSync(join(there, "current/worker/refusal.js"), "utf8"), readFileSync(join(MOD, "worker/refusal.js"), "utf8"));
});

// A machine (`there`, its coord home) left on an older version: `file` of it changed, and its version.json an older one.
function older(there, file) {
  const path = ["shared.js", "state.js", "schema.js", "derive.js", "checks.js"].includes(file) ? `code/shared/${file}` : `code/worker/${file}`;
  writeFileSync(join(there, path), `${readFileSync(join(there, path), "utf8")}\n// older\n`);
  const v = JSON.parse(readFileSync(join(there, "code/shared/version.json"), "utf8"));
  writeFileSync(join(there, "code/shared/version.json"), JSON.stringify({ ...v, version: v.version - 1 }));
}


test("reading a machine for the throttle makes its coord the hub's first, without holding anything up", (t) => {
  const home = hubHome(t);
  coord(home, ["machine", "add", "box", "u@box"], home, KEYS);
  const there = join(home, "m/box/.local/share/coordinator");
  older(there, "throttle.js");
  const r = node(home, `
    const { coordOnAsync } = await import(mod + "/worker/machines.js");
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    const out = JSON.parse(await coordOnAsync("box", ["stats"], 30));
    clearInterval(timer);
    console.log(JSON.stringify({ total: out.sample.total, ticks }));`);
  assert.ok(r.total > 0, "the current coord's stats");
  assert.ok(r.ticks > 0, "the process went on meanwhile");
  assert.equal(readFileSync(join(there, "current/worker/throttle.js"), "utf8"), readFileSync(join(MOD, "worker/throttle.js"), "utf8"), "made whole first");
});

test("a refusal on a machine reaches the hub whole, with its code", (t) => {
  const home = hubHome(t);
  coord(home, ["machine", "add", "box", "u@box"], home, KEYS);
  const r = node(home, `
    const { coordOn } = await import(mod + "/worker/machines.js");
    try { coordOn("box", ["no-such-command"]); } catch (e) { console.log(JSON.stringify({ message: e.message, code: e.code })); }`);
  assert.equal(r.code, 2);
  assert.ok(r.message.split("\n").length > 3, "every line, not the last alone");
});

test("a machine herdr-core can't reach is refused with ssh's reason, and nothing is added", (t) => {
  const home = hubHome(t);
  const r = coord(home, ["machine", "add", "box", "u@box"], home, KEYS);
  assert.equal(r.code, 0);
  process.env.HC_REFUSE = "1";
  try {
    const bad = coord(home, ["machine", "add", "far", "u@far"], home, KEYS);
    assert.equal(bad.code, 3);
    assert.match(bad.err, /couldn't add far \(u@far\): ssh: connect refused/);
  } finally {
    delete process.env.HC_REFUSE;
  }
  assert.deepEqual(json(home, ["machine", "ls"]).machines.map((m) => m.name), ["box"]);
});

test("the hub's repos: one list, added by org/repo or URL, two orgs' repos of one name refused, removed by name", (t) => {
  const home = hubHome(t);
  assert.deepEqual(json(home, ["repos"]).repos, []);
  assert.equal(json(home, ["repos", "add", "https://github.com/org/api.git"]).repo, "org/api");
  assert.equal(json(home, ["repos", "add", "org/web"]).added, true);
  assert.equal(json(home, ["repos", "add", "org/web"]).added, false, "once");
  const twin = coord(home, ["repos", "add", "other/api"]);
  assert.equal(twin.code, 4);
  assert.match(twin.err, /org\/api is on the list already; its worktrees and other\/api's would share/);
  assert.equal(coord(home, ["repos", "add", "not a repo"]).code, 2);
  assert.deepEqual(json(home, ["repos"]).repos, ["org/api", "org/web"]);
  assert.equal(json(home, ["repos", "rm", "api"]).repo, "org/api");
  assert.deepEqual(json(home, ["repos"]).repos, ["org/web"]);
});

test("a repo GitHub doesn't have is refused, never added; one only another account sees is refused naming the org's; --create makes it as the user picked, then adds it", async (t) => {
  const home = hubHome(t);
  writeFileSync(join(home, ".github-missing"), "org/mischief\n");
  const missing = coord(home, ["repos", "add", "org/mischief"]);
  assert.equal(missing.code, 5);
  assert.match(missing.err, /org\/mischief isn't on GitHub \(as gh's account\)\. Check its name; to create it, add it from the Repos panel\./);
  assert.deepEqual(json(home, ["repos"]).repos, [], "not added");
  // Private, seen only by bob's token, while alice acts for org.
  writeFileSync(join(home, ".github-accounts"), "alice\nbob\n");
  writeFileSync(join(home, ".github-reach"), "org/secret bob\n");
  json(home, ["github", "set", "org", "--login", "alice"]);
  const hidden = coord(home, ["repos", "add", "org/secret"]);
  assert.equal(hidden.code, 7);
  assert.match(hidden.err, /org\/secret is on GitHub, but alice, which acts for org, can't reach it \(bob can\)\. Choose org's account in Settings, GitHub\./);
  assert.equal(coord(home, ["repos", "add", "org/mischief", "--create", "secret"]).code, 2, "private or public only");
  assert.deepEqual(json(home, ["repos", "add", "org/mischief", "--create", "private"]), { repo: "org/mischief", added: true, created: "private" });
  assert.equal(readFileSync(join(home, "gh.log"), "utf8"), "repo create org/mischief --private --add-readme token=token-alice\n", "made as the org's account, as picked, with a first commit");
  assert.deepEqual(json(home, ["repos"]).repos, ["org/mischief"]);
  // The bus can't create: its repos type has no such field.
  const { TYPES } = await import(join(MOD, "hub/bus.js"));
  assert.deepEqual(TYPES.repos.args({ add: "org/x", create: "public" }), ["repos", "add", "org/x", "--json"]);
});

test("a machine removed takes everything tied to it out of the hub's State: its switch, last pick, slots, throttle, accounts given and skill installs", (t) => {
  const home = hubHome(t);
  coord(home, ["machine", "add", "box", "u@box"], home, KEYS);
  setHub(home, { machines: ["box", "far"], last_machine: "box" });
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js");
    const log = hubLog();
    log.append({ type: "repos.set", repos: ["org/demo"] });
    log.append({ type: "skills.set", installs: [{ kind: "npx", source: "me/skills" }] });
    log.append({ type: "group.saved", name: "spike", group: { repos: ["demo"], lead: null, created: "t", follower_requests: [] } });
    log.append({ type: "group.saved", name: "other", group: { repos: ["demo"], lead: null, created: "t", follower_requests: [] } });
    log.append({ type: "slot.set", slot: "demo@spike", fields: { machine: "box", stage: "building" }, at: "t" });
    log.append({ type: "slot.set", slot: "demo@other", fields: { machine: "far" }, at: "t" });
    log.append({ type: "throttle.saved", throttle: { machines: { box: { level: "ok" }, far: { level: "ok" } } } });
    log.append({ type: "github.given", given: { box: { ok: true }, far: { ok: true } } });
    log.append({ type: "skills.status", source: "me/skills", machine: "box", state: "ok" });
    log.append({ type: "skills.status", source: "me/skills", machine: "far", state: "ok" });
    console.log("{}");`);
  assert.deepEqual(json(home, ["machine", "rm", "box"]), { name: "box", removed: true });
  assert.deepEqual(json(home, ["machine", "ls"]).machines, [], "the hub's herdr-core forgets it");
  const s = node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state()));`);
  assert.deepEqual(s.hub.machines, ["far"]);
  assert.equal(s.hub.last_machine, undefined, "never preset again");
  assert.deepEqual(s.slots["demo@spike"].machine, undefined, "its slot is on no machine: not started, for a start on another");
  assert.equal(s.slots["demo@spike"].stage, "building", "the rest of its record kept");
  assert.equal(s.slots["demo@other"].machine, "far", "another machine's slot untouched");
  assert.deepEqual(Object.keys(s.throttle.machines), ["far"]);
  assert.deepEqual(Object.keys(s.given), ["far"]);
  assert.deepEqual(s.skillsStatus["me/skills"], { far: "ok" });
});
