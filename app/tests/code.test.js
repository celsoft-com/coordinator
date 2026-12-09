// coord's code goes onto a machine one whole Version at a time (worker/install-code.js): staged, checked against its
// shared/version.json and linked, then made current by one rename; anything less is refused and coord keeps the
// Version it had.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MOD, scratch, env } from "./helpers.js";
import { RUN_INSTALL, SHIM } from "../mods/coordinator/shared/shared.js";
import { folderHash } from "../mods/coordinator/worker/install-code.js";

const HOME_DIR = ".local/share/coordinator";
const coordHome = (home) => join(home, HOME_DIR);

// A copy staged in the coord home as a sender leaves one: the mod's folders (`hub/` too unless `machine`), `edit`
// applied to them, and version.json recorded for what they then hold unless `stale`.
function stage(home, { machine = false, edit = () => {}, stale = false, version } = {}) {
  mkdirSync(coordHome(home), { recursive: true });
  const dir = mkdtempSync(join(coordHome(home), ".staging-"));
  for (const f of machine ? ["shared", "worker"] : ["shared", "worker", "hub"]) cpSync(join(MOD, f), join(dir, f), { recursive: true });
  edit(dir);
  const file = join(dir, "shared/version.json");
  const v = JSON.parse(readFileSync(file, "utf8"));
  if (!stale) v.hashes = Object.fromEntries(["shared", "worker", "hub"].map((f) => [f, existsSync(join(dir, f)) ? folderHash(join(dir, f)) : v.hashes[f]]));
  if (version !== undefined) v.version = version;
  writeFileSync(file, JSON.stringify(v));
  return dir;
}

// The staged copy installed by its own installer, as every sender runs it.
function install(home, dir) {
  try {
    const out = execFileSync("sh", ["-c", RUN_INSTALL, "sh", HOME_DIR, dir], { env: env(home), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, ...JSON.parse(out.trim().split("\n").pop()) };
  } catch (e) {
    return { code: e.status, said: String(e.stderr).trim() };
  }
}

// The Version name a folder is when intact (its installer's --check), or null.
function checked(dir) {
  try {
    return execFileSync("node", [join(MOD, "worker/install-code.js"), "--check", dir], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

const currentOf = (home) => (existsSync(join(coordHome(home), "current")) ? readlinkSync(join(coordHome(home), "current")).split("/").pop() : null);
// coord through its launcher there, as anything on the machine runs it.
const runs = (home) => execFileSync(join(coordHome(home), "bin/coord"), ["hub", "key"], { env: env(home), encoding: "utf8" });
const append = (path, text) => (dir) => writeFileSync(join(dir, path), `${readFileSync(join(dir, path), "utf8")}${text}`);

test("a whole copy becomes a Version and is current at once; coord runs it through bin/coord", (t) => {
  const home = scratch(t);
  // What versions before managed scripts left: the coord-secrets launcher and a copy of a repo's secrets.
  mkdirSync(join(coordHome(home), "bin"), { recursive: true });
  writeFileSync(join(coordHome(home), "bin/coord-secrets"), "#!/bin/sh\n");
  mkdirSync(join(home, ".local/state/coordinator/secrets"), { recursive: true });
  writeFileSync(join(home, ".local/state/coordinator/secrets/demo.env"), "TOKEN=x\n");
  const r = install(home, stage(home));
  assert.equal(r.code, 0, r.said);
  assert.equal(r.changed, true);
  assert.equal(currentOf(home), r.version);
  assert.deepEqual(readdirSync(join(coordHome(home), "versions", r.version)).sort(), ["hub", "package.json", "shared", "worker"]);
  assert.equal(readFileSync(join(coordHome(home), "bin/coord"), "utf8"), SHIM);
  assert.match(runs(home), /^ssh-ed25519 /);
  assert.deepEqual(readdirSync(join(coordHome(home), "bin")), ["coord"], "no coord-secrets beside it");
  assert.equal(existsSync(join(home, ".local/state/coordinator/secrets")), false, "no copy of Repo Secrets left here");
  assert.ok(!readdirSync(coordHome(home)).some((n) => n.startsWith(".staging-")), "nothing staged left behind");
  assert.deepEqual(install(home, stage(home)), { code: 0, version: r.version, changed: false }, "the same copy again: nothing changes");
});

test("a machine's copy (shared/ and worker/, no hub/) installs and runs: nothing there needs the hub's code", (t) => {
  const home = scratch(t);
  const r = install(home, stage(home, { machine: true }));
  assert.equal(r.code, 0, r.said);
  assert.ok(!existsSync(join(coordHome(home), "current/hub")));
  assert.match(runs(home), /^ssh-ed25519 /);
});

test("a copy whose files aren't those its version.json names (a mix, or cut short on its way) is refused, and coord keeps the Version it had", (t) => {
  const home = scratch(t);
  const first = install(home, stage(home));
  const mixed = install(home, stage(home, { stale: true, edit: append("hub/api.js", "\n// another version's\n") }));
  assert.equal(mixed.code, 2);
  assert.match(mixed.said, /^Not installed: the copy isn't whole/);
  const short = install(home, stage(home, { stale: true, edit: (dir) => rmSync(join(dir, "worker/lock.js")) }));
  assert.equal(short.code, 2);
  assert.match(short.said, /isn't whole/);
  assert.equal(currentOf(home), first.version);
  assert.deepEqual(readdirSync(join(coordHome(home), "versions")), [first.version], "nothing of either kept");
  assert.match(runs(home), /^ssh-ed25519 /);
});

test("a copy that doesn't link (an import its modules don't export, a module missing, one that doesn't parse) is refused the same way", (t) => {
  const home = scratch(t);
  const first = install(home, stage(home));
  const unlinked = install(home, stage(home, { edit: (dir) => writeFileSync(join(dir, "worker/port.js"), readFileSync(join(dir, "worker/port.js"), "utf8").replace("export function compactTool", "function compactTool")) }));
  assert.equal(unlinked.code, 2);
  assert.match(unlinked.said, /^Not installed: hub\/api\.js: .*does not provide an export named 'compactTool'/);
  const missing = install(home, stage(home, { edit: (dir) => rmSync(join(dir, "worker/lock.js")) }));
  assert.equal(missing.code, 2);
  assert.match(missing.said, /lock\.js, which this copy doesn't have/);
  const broken = install(home, stage(home, { edit: append("shared/derive.js", "\n}}") }));
  assert.equal(broken.code, 2);
  assert.match(broken.said, /^Not installed: shared\/derive\.js: /);
  const foreign = install(home, stage(home, { edit: (dir) => writeFileSync(join(dir, "worker/notes.txt"), "x") }));
  assert.equal(foreign.code, 2);
  assert.match(foreign.said, /notes\.txt isn't one of coord's files/);
  assert.equal(currentOf(home), first.version);
});

test("a Version marked bad (its server wouldn't stay up) is never installed again; a new one is", (t) => {
  const home = scratch(t);
  const first = install(home, stage(home));
  const bad = stage(home, { version: 98, edit: append("worker/refusal.js", "\n// 98\n") });
  writeFileSync(join(coordHome(home), "versions", `${checked(bad)}.bad`), "");
  const r = install(home, bad);
  assert.equal(r.code, 2);
  assert.match(r.said, /couldn't keep the hub's server running/);
  assert.equal(currentOf(home), first.version);
  const next = install(home, stage(home, { version: 99, edit: append("worker/refusal.js", "\n// 99\n") }));
  assert.equal(next.code, 0, next.said);
});

test("a damaged Version is found by its check, and made whole again by installing the same copy", (t) => {
  const home = scratch(t);
  const first = install(home, stage(home));
  const current = join(coordHome(home), "current");
  assert.equal(checked(current), first.version);
  writeFileSync(join(current, "worker/steps.js"), "broken");
  assert.equal(checked(current), null, "found damaged");
  const again = install(home, stage(home));
  assert.equal(again.code, 0, again.said);
  assert.equal(again.version, first.version);
  assert.equal(readFileSync(join(current, "worker/steps.js"), "utf8"), readFileSync(join(MOD, "worker/steps.js"), "utf8"));
});

test("a process keeps its own Version after another is current, and sees that it isn't current any more", (t) => {
  const home = scratch(t);
  const first = install(home, stage(home));
  const second = install(home, stage(home, { version: 50, edit: append("worker/refusal.js", "\nexport const SECOND = true;\n") }));
  assert.equal(second.code, 0, second.said);
  assert.equal(currentOf(home), second.version);
  const old = join(coordHome(home), "versions", first.version);
  assert.equal(readFileSync(join(old, "worker/refusal.js"), "utf8"), readFileSync(join(MOD, "worker/refusal.js"), "utf8"), "the old Version untouched");
  const r = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const { versionOf, liveVersion, liveRoot } = await import(${JSON.stringify(join(old, "worker/install-code.js"))});
    const refusal = await import(${JSON.stringify(join(old, "worker/refusal.js"))});
    console.log(JSON.stringify({ own: versionOf(), live: liveVersion(), liveRoot: liveRoot(), second: "SECOND" in refusal }));`], { env: env(home), encoding: "utf8" }));
  assert.deepEqual(r, { own: first.version, live: second.version, liveRoot: realpathSync(join(coordHome(home), "versions", second.version)), second: false });
});

test("a Version stays a week after it stops being current, then goes at the next install", (t) => {
  const home = scratch(t);
  const names = [1, 2, 3].map((n) => install(home, stage(home, { version: 10 + n, edit: append("worker/refusal.js", `\n// ${n}\n`) })).version);
  const versions = join(coordHome(home), "versions");
  assert.deepEqual(readdirSync(versions).sort(), [...names].sort(), "recent ones kept");
  const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  utimesSync(join(versions, names[0]), old, old);
  const last = install(home, stage(home, { version: 20 }));
  assert.deepEqual(readdirSync(versions).sort(), [names[1], names[2], last.version].sort());
});

test("a hub on the last layout (flat files, a flat Version current) moves to the new one, and its flat files go", (t) => {
  const home = scratch(t);
  const flat = coordHome(home);
  mkdirSync(join(flat, "versions/0123456789abcdef"), { recursive: true });
  for (const f of ["coord.js", "port.js", "package.json"]) {
    const text = f === "package.json" ? '{ "type": "module" }\n' : "old";
    writeFileSync(join(flat, f), text);
    writeFileSync(join(flat, "versions/0123456789abcdef", f), text);
  }
  execFileSync("ln", ["-s", "versions/0123456789abcdef", join(flat, "current")]);
  const r = install(home, stage(home));
  assert.equal(r.code, 0, r.said);
  assert.equal(currentOf(home), r.version);
  assert.deepEqual(readdirSync(flat).filter((n) => !n.startsWith(".")).sort(), ["bin", "current", "versions"]);
  assert.match(runs(home), /^ssh-ed25519 /);
});

test("the hub's server puts the code it runs in State as it starts, only when State has it otherwise", async (t) => {
  const { hubHome, node } = await import("./helpers.js");
  const home = hubHome(t);
  const r = node(home, `const { recordCode } = await import(mod + "/hub/server.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const log = hubLog();
    const seqs = [];
    recordCode(log);
    seqs.push(log.state().seq);
    recordCode(log);
    seqs.push(log.state().seq);
    recordCode(log, { version: 99, hashes: { shared: "x" } });
    seqs.push(log.state().seq);
    const after = log.state().server.code;
    recordCode(log);
    console.log(JSON.stringify({ seqs, after, code: log.state().server.code }));`);
  assert.equal(r.seqs[1], r.seqs[0], "started again on the same code: nothing appended");
  assert.equal(r.seqs[2], r.seqs[1] + 1, "started on other code: one Event");
  assert.deepEqual(r.after, { version: 99, hashes: { shared: "x" } });
  assert.deepEqual(r.code, JSON.parse(readFileSync(join(MOD, "shared/version.json"), "utf8")), "the code it runs: its version.json");
});
