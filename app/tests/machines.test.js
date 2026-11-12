// The machines under the hub: added to its herdr-core with their host keys, coord kept there as the hub has it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, coord, json, makeHub, node, MOD } from "./helpers.js";

// A stand-in hc: machines kept in a file; `exec --on <m>` runs there as a home of its own (<home>/m/<m>).
const HC = `#!/usr/bin/env node
const fs = require("fs"), { spawnSync } = require("child_process"), path = require("path");
const file = path.join(process.env.HOME, ".fake-hc.json");
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { machines: [] };
const a = process.argv.slice(2);
if (a[0] === "machine" && a[1] === "ls") { console.log(JSON.stringify({ machines: state.machines })); process.exit(0); }
if (a[0] === "machine" && a[1] === "add") {
  const name = a[a.indexOf("--name") + 1], target = a[a.length - 1];
  if (process.env.HC_REFUSE) { console.error("ssh: connect refused"); process.exit(1); }
  state.machines.push({ name, target, via: null });
  fs.writeFileSync(file, JSON.stringify(state));
  process.exit(0);
}
if (a[0] === "exec") {
  const on = a[a.indexOf("--on") + 1], argv = a.slice(a.indexOf("--") + 1);
  const home = path.join(process.env.HOME, "m", on);
  fs.mkdirSync(home, { recursive: true });
  const r = spawnSync(argv[0], argv.slice(1), { cwd: home, env: { ...process.env, HOME: home }, stdio: [a.includes("-i") ? "inherit" : "ignore", "inherit", "inherit"] });
  process.exit(r.status ?? 1);
}
console.error("unknown"); process.exit(1);
`;

function hubHome(t) {
  const home = scratch(t);
  makeHub(home);
  mkdirSync(join(home, ".test-bin"), { recursive: true });
  writeFileSync(join(home, ".test-bin/hc"), HC);
  chmodSync(join(home, ".test-bin/hc"), 0o755);
  return home;
}

const KEYS = "ssh-ed25519 AAAAC3Nzabc root@box\necdsa-sha2-nistp256 AAAAE2Vjabc root@box\n";

test("known_hosts names a target's host as ssh does", (t) => {
  const r = node(scratch(t), `const m = await import(mod + "/machines.js"); console.log(JSON.stringify(["box", "u@box", "u@box:22", "u@box:2222", "u@[fd00::1]:2222", ""].map(m.hostOf)));`);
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
  assert.ok(r.changed.includes("coord.js") && r.changed.includes("machines.js"));
  assert.match(readFileSync(join(home, ".ssh/known_hosts"), "utf8"), /^box ssh-ed25519 AAAAC3Nzabc\nbox ecdsa-sha2-nistp256 AAAAE2Vjabc\n$/);
  const there = join(home, "m/box/.local/share/coordinator");
  assert.equal(readFileSync(join(there, "coord.js"), "utf8"), readFileSync(join(MOD, "coord.js"), "utf8"));
  assert.ok(!existsSync(join(there, ".installing")));
  assert.deepEqual(json(home, ["machine", "ls"]).machines.map((m) => m.name), ["box"]);

  // Again: nothing to add or write; known_hosts not repeated.
  const again = JSON.parse(coord(home, ["machine", "add", "box", "u@box"], home, KEYS).out);
  assert.deepEqual([again.added, again.changed], [false, []]);
  assert.equal(readFileSync(join(home, ".ssh/known_hosts"), "utf8").split("\n").filter(Boolean).length, 2);

  // A file changed there is put back; only it.
  writeFileSync(join(there, "shared.js"), "changed");
  assert.deepEqual(json(home, ["machine", "update"]), { box: { changed: ["shared.js"] } });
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
