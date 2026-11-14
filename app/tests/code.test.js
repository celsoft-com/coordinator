// coord's code goes onto a machine one whole Version at a time (install-code.js): staged, checked to be whole and to
// link, then made current by one rename; anything less is refused and coord keeps the Version it had.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MOD, scratch, env } from "./helpers.js";
import { COORD_FILES, PACKAGE, RECEIVE, SHIM } from "../mods/coordinator/shared.js";

const HOME_DIR = ".local/share/coordinator";
const own = () => [...COORD_FILES.map((path) => ({ path, text: readFileSync(join(MOD, path), "utf8") })), { path: "package.json", text: PACKAGE }];
const swap = (files, path, edit) => files.map((f) => (f.path === path ? { ...f, text: edit(f.text) } : f));

// The copy sent as the hub sends one (RECEIVE, its JSON on stdin), in a machine with this home.
function receive(home, files) {
  try {
    const out = execFileSync("sh", ["-c", RECEIVE, "sh", HOME_DIR], { env: env(home), input: JSON.stringify({ files }), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
    return { code: 0, ...JSON.parse(out.trim().split("\n").pop()) };
  } catch (e) {
    return { code: e.status, said: String(e.stderr).trim() };
  }
}

const coordHome = (home) => join(home, HOME_DIR);
const currentOf = (home) => (existsSync(join(coordHome(home), "current")) ? readlinkSync(join(coordHome(home), "current")).split("/").pop() : null);
// coord through its launcher there, as anything on the machine runs it.
const runs = (home) => execFileSync(join(coordHome(home), "bin/coord"), ["hub", "key"], { env: env(home), encoding: "utf8" });

test("a whole copy becomes a Version and is current at once; coord runs it through bin/coord", (t) => {
  const home = scratch(t);
  const r = receive(home, own());
  assert.equal(r.code, 0, r.said);
  assert.equal(r.changed, true);
  assert.equal(currentOf(home), r.id);
  assert.deepEqual(readdirSync(join(coordHome(home), "versions", r.id)).sort(), [...COORD_FILES, "package.json"].sort());
  assert.equal(readFileSync(join(coordHome(home), "bin/coord"), "utf8"), SHIM);
  assert.match(runs(home), /^ssh-ed25519 /);
  assert.ok(!readdirSync(coordHome(home)).some((n) => n.startsWith(".staging-")), "nothing staged left behind");
  assert.deepEqual(receive(home, own()), { code: 0, id: r.id, changed: false }, "the same copy again: nothing changes");
});

test("a mix of two Versions that doesn't link (a new api.js with an old port.js) is refused, and coord keeps running the one it had", (t) => {
  const home = scratch(t);
  const first = receive(home, own());
  const mixed = swap(own(), "port.js", (text) => text.replace("export function compactTool", "function compactTool"));
  const r = receive(home, mixed);
  assert.equal(r.code, 2);
  assert.match(r.said, /^Not installed: api\.js: .*does not provide an export named 'compactTool'/);
  assert.equal(currentOf(home), first.id);
  assert.deepEqual(readdirSync(join(coordHome(home), "versions")), [first.id], "nothing of it kept");
  assert.match(runs(home), /^ssh-ed25519 /);
});

test("a copy missing a file, or one that doesn't parse, is refused the same way", (t) => {
  const home = scratch(t);
  const first = receive(home, own());
  const missing = receive(home, own().filter((f) => f.path !== "lock.js"));
  assert.equal(missing.code, 2);
  assert.match(missing.said, /imports \.\/lock\.js, which this copy doesn't have/);
  const broken = receive(home, swap(own(), "derive.js", (text) => `${text}\n}}`));
  assert.equal(broken.code, 2);
  assert.match(broken.said, /^Not installed: derive\.js: /);
  const foreign = receive(home, [...own(), { path: "../escape.js", text: "x" }]);
  assert.equal(foreign.code, 2);
  assert.match(foreign.said, /escape\.js is not one of coord's files/);
  assert.ok(!existsSync(join(home, ".local/share/escape.js")));
  assert.equal(currentOf(home), first.id);
});

test("a staged copy that isn't what its manifest names (cut short on its way) is refused", (t) => {
  const home = scratch(t);
  const staged = join(coordHome(home), ".staging-test");
  mkdirSync(staged, { recursive: true });
  for (const f of own().filter((f) => f.path !== "work.js")) writeFileSync(join(staged, f.path), f.text);
  writeFileSync(join(staged, ".manifest"), JSON.stringify(own().map((f) => f.path)));
  let said = "";
  try {
    execFileSync("node", ["--no-warnings", "--experimental-vm-modules", join(staged, "install-code.js"), coordHome(home), staged], { env: env(home), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    said = String(e.stderr);
  }
  assert.match(said, /isn't whole: it should hold \d+ files, and holds \d+/);
  assert.equal(currentOf(home), null);
  assert.ok(!existsSync(staged), "the staged copy removed");
});

test("a process keeps its own Version after another is current, and sees that it isn't current any more", (t) => {
  const home = scratch(t);
  const first = receive(home, own());
  const second = receive(home, swap(own(), "refusal.js", (text) => `${text}\nexport const SECOND = true;\n`));
  assert.equal(second.code, 0, second.said);
  assert.notEqual(second.id, first.id);
  assert.equal(currentOf(home), second.id);
  const old = join(coordHome(home), "versions", first.id);
  assert.equal(readFileSync(join(old, "refusal.js"), "utf8"), readFileSync(join(MOD, "refusal.js"), "utf8"), "the old Version untouched");
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const { versionOf, liveVersion, liveDir } = await import(${JSON.stringify(join(old, "install-code.js"))});
    const here = ${JSON.stringify(old)};
    const refusal = await import(${JSON.stringify(join(old, "refusal.js"))});
    console.log(JSON.stringify({ own: versionOf(here), live: liveVersion(here), liveDir: liveDir(here), second: "SECOND" in refusal }));`], { env: env(home), encoding: "utf8" }));
  assert.deepEqual(r, { own: first.id, live: second.id, liveDir: realpathSync(join(coordHome(home), "versions", second.id)), second: false });
});

test("a Version stays a week after it stops being current, then goes at the next install", (t) => {
  const home = scratch(t);
  const ids = [0, 1, 2].map((n) => receive(home, swap(own(), "refusal.js", (text) => `${text}\nexport const N = ${n};\n`)).id);
  const versions = join(coordHome(home), "versions");
  assert.deepEqual(readdirSync(versions).sort(), [...ids].sort(), "recent ones kept");
  const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  utimesSync(join(versions, ids[0]), old, old);
  const last = receive(home, own());
  assert.deepEqual(readdirSync(versions).sort(), [ids[1], ids[2], last.id].sort());
});

test("a machine on coord's old flat layout moves to Versions on its first install; its flat files go at the next", (t) => {
  const home = scratch(t);
  // As machines have it today: every file at the top, run by the old launcher.
  const flat = coordHome(home);
  mkdirSync(join(flat, "bin"), { recursive: true });
  for (const f of own()) writeFileSync(join(flat, f.path), f.text);
  writeFileSync(join(flat, "bin/coord"), SHIM.replace(/d="[^\n]*\n\[ -e[^\n]*\n/, ""), { mode: 0o755 });
  const first = receive(home, own());
  assert.equal(first.code, 0, first.said);
  assert.equal(readFileSync(join(flat, "bin/coord"), "utf8"), SHIM);
  assert.ok(existsSync(join(flat, "coord.js")), "flat files kept while a server may still run them");
  assert.match(runs(home), /^ssh-ed25519 /);
  const second = receive(home, swap(own(), "refusal.js", (text) => `${text}\nexport const NEXT = 1;\n`));
  assert.equal(second.code, 0, second.said);
  assert.deepEqual(readdirSync(flat).filter((n) => !n.startsWith(".")).sort(), ["bin", "current", "versions"]);
  assert.match(runs(home), /^ssh-ed25519 /);
});

test("the hub takes the mod's copy through `coord hub code` as a whole Version, and refuses a mix the same way", (t) => {
  const home = scratch(t);
  const run = (files) => {
    try {
      return { code: 0, ...JSON.parse(execFileSync("node", [join(MOD, "hub-run.js"), "hub", "code"], { env: env(home), input: JSON.stringify({ files }), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] })) };
    } catch (e) {
      return { code: e.status, said: String(e.stderr).trim() };
    }
  };
  const r = run([...own(), { path: "bin/coord", text: "an old mod's launcher" }]);
  assert.equal(r.code, 0, r.said);
  assert.equal(r.changed, true);
  assert.equal(currentOf(home), r.version);
  assert.equal(readFileSync(join(coordHome(home), "bin/coord"), "utf8"), SHIM, "the launcher is the install's own");
  const mixed = run(swap(own(), "port.js", (text) => text.replace("export function compactTool", "function compactTool")));
  assert.equal(mixed.code, 2);
  assert.match(mixed.said, /Not installed: api\.js/);
  assert.equal(currentOf(home), r.version);
});
