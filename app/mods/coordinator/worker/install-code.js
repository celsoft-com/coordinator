// coord's code on a machine, one whole Version at a time: a copy of its folders (`shared/`, `worker/`, and on the hub
// `hub/`), named by the version number and hashes `shared/version.json` gives, kept under `versions/` and never
// changed once there; `current` a link to the one coord runs, switched by one rename. A staged copy becomes a Version
// only when each of its folders hashes to what version.json says, it isn't a Version marked bad, and every module
// links (Node's own linker, nothing run); otherwise nothing changes and coord keeps the Version it had. Run from the
// staged copy itself (`node --experimental-vm-modules worker/install-code.js <coord home> <staged>`), so it works where
// coord can't start; `--check <folder>` prints the Version a folder is when it's intact. Imported, it says which
// Version a process runs and which is current.

import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { PACKAGE, SHIM } from "../shared/shared.js";

export const FOLDERS = ["shared", "worker", "hub"];
// A Version kept after it stops being current, for a process still running from it (an agent's, for one).
const KEEP_MS = 7 * 24 * 3600 * 1000;
const NAME = /^[a-z0-9-]+\.(js|json)$/;
const VERSION = "version.json";

// The Version folder this module is in.
export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// A folder's files' hash (its version.json left out): what version.json records for it.
export function folderHash(dir) {
  const h = createHash("sha256");
  for (const name of readdirSync(dir).filter((n) => n !== VERSION && !n.startsWith(".")).sort()) h.update(`${name}\0${readFileSync(join(dir, name), "utf8")}\0`);
  return h.digest("hex").slice(0, 16);
}

// A copy's version.json: { version, hashes: { shared, worker, hub } }, or null.
export function versionFile(root) {
  try {
    const v = JSON.parse(readFileSync(join(root, "shared", VERSION), "utf8"));
    return Number.isInteger(v?.version) && v.hashes ? v : null;
  } catch {
    return null;
  }
}

// The name of the Version a copy is: its number and a hash of its folders' hashes.
export const versionName = (v) => `${v.version}-${createHash("sha256").update(FOLDERS.map((f) => v.hashes[f] ?? "").join(",")).digest("hex").slice(0, 8)}`;

// A copy's Version name when every folder it holds is what its version.json says (shared and worker always), else null.
export function intact(root) {
  const v = versionFile(root);
  if (!v) return null;
  for (const f of FOLDERS) {
    const there = existsSync(join(root, f));
    if (!there && f !== "hub") return null;
    if (there && folderHash(join(root, f)) !== v.hashes[f]) return null;
  }
  return versionName(v);
}

// The coord home holding a Version folder (null: one that isn't in a coord home, such as a checkout).
export const homeOf = (root) => (basename(dirname(root)) === "versions" ? dirname(dirname(root)) : null);

// coord's launcher, `bin/coord` in the coord home a copy runs from: a Version's, or the one whose `code/` it is (a
// machine the hub keeps by rsync); a checkout's own folder otherwise.
export const launcherOf = (root) => join(homeOf(root) ?? (basename(root) === "code" ? dirname(root) : root), "bin", "coord");

// The folder of the Version that's current, for a process running from `root`: `current` in its coord home, else
// `root` itself.
export function liveRoot(root = ROOT) {
  const home = homeOf(root);
  return home && existsSync(join(home, "current")) ? realpathSync(join(home, "current")) : root;
}

// One of coord's files in the current Version (`worker/coord.js`), for a process started now.
export const live = (rel, root = ROOT) => join(liveRoot(root), rel);

// The Version a process running from `root` is, and the one that's current.
export const versionOf = (root = ROOT) => (versionFile(root) ? versionName(versionFile(root)) : null);
export const liveVersion = (root = ROOT) => versionOf(liveRoot(root));

class Refused extends Error {}

// Every relative import there (one into hub/ may be missing from a copy without it), and every module linked by Node
// without running any of it.
async function check(root) {
  const vm = await import("node:vm");
  if (!vm.SourceTextModule) throw new Error("Node needs --experimental-vm-modules to check coord's code");
  const text = new Map();
  for (const f of FOLDERS.filter((f) => existsSync(join(root, f))))
    for (const n of readdirSync(join(root, f)).filter((n) => n.endsWith(".js"))) text.set(`${f}/${n}`, readFileSync(join(root, f, n), "utf8"));
  const hubless = !existsSync(join(root, "hub"));
  const resolve = (from, spec) => posix.normalize(posix.join(posix.dirname(from), spec));
  for (const [path, src] of text)
    for (const [, spec] of src.matchAll(/import\(\s*"(\.\.?\/[^"]+)"\s*\)/g)) {
      const to = resolve(path, spec);
      if (!text.has(to) && !(hubless && to.startsWith("hub/")) && !existsSync(join(root, to))) throw new Refused(`${path} imports ${spec}, which this copy doesn't have.`);
    }
  const modules = new Map();
  const load = (path, from) => {
    if (!modules.has(path)) {
      if (!text.has(path)) throw new Refused(`${from} imports ./${path}, which this copy doesn't have.`);
      try {
        modules.set(path, new vm.SourceTextModule(text.get(path), { identifier: path }));
      } catch (e) {
        throw new Refused(`${path}: ${e.message}`);
      }
    }
    return modules.get(path);
  };
  const builtins = new Map();
  const linker = async (spec, ref) => {
    if (spec.startsWith("./") || spec.startsWith("../")) return load(resolve(ref.identifier, spec), ref.identifier);
    if (spec.startsWith("node:") || builtinModules.includes(spec)) {
      if (!builtins.has(spec)) {
        const ns = await import(spec);
        const keys = Object.keys(ns);
        builtins.set(spec, new vm.SyntheticModule(keys, function () { for (const k of keys) this.setExport(k, ns[k]); }, { identifier: spec }));
      }
      return builtins.get(spec);
    }
    throw new Refused(`${ref.identifier} imports ${spec}, which is neither coord's nor Node's.`);
  };
  for (const path of text.keys()) {
    try {
      const m = load(path, path);
      if (m.status === "unlinked") await m.link(linker);
    } catch (e) {
      throw e instanceof Refused ? e : new Refused(`${path}: ${e.message}`);
    }
  }
}

// Replaces `path` with `make(tmp)` by one rename, so a reader sees the old or the new, never neither.
function replace(path, make) {
  const tmp = `${path}.new-${process.pid}`;
  rmSync(tmp, { force: true, recursive: true });
  make(tmp);
  renameSync(tmp, path);
}

// Points the link `name` in a coord home at a Version, by one rename.
export const point = (home, name, version) => replace(join(home, name), (tmp) => symlinkSync(join("versions", version), tmp));

// The staged copy made a Version and switched to, or refused: { version, changed }.
export async function install(home, staged) {
  try {
    const odd = readdirSync(staged).find((n) => !FOLDERS.includes(n) && n !== "package.json");
    if (odd) throw new Refused(`${odd} isn't one of coord's folders.`);
    for (const f of FOLDERS.filter((f) => existsSync(join(staged, f)))) {
      const bad = readdirSync(join(staged, f)).find((n) => !NAME.test(n));
      if (bad) throw new Refused(`${f}/${bad} isn't one of coord's files.`);
    }
    const v = versionFile(staged);
    if (!v) throw new Refused("the copy has no version.");
    const name = intact(staged);
    if (!name) {
      const off = FOLDERS.filter((f) => (existsSync(join(staged, f)) ? folderHash(join(staged, f)) !== v.hashes[f] : f !== "hub"));
      throw new Refused(`the copy isn't whole: its ${off.join("/, ")}/ isn't version ${v.version}'s.`);
    }
    const versions = join(home, "versions");
    if (existsSync(join(versions, `${name}.bad`))) throw new Refused(`version ${name} couldn't keep the hub's server running, so it isn't installed again.`);
    await check(staged);
    writeFileSync(join(staged, "package.json"), PACKAGE);
    mkdirSync(versions, { recursive: true });
    const target = join(versions, name);
    // A Version already there stays when it's intact, and is replaced when it was damaged.
    if (existsSync(target) && intact(target) === name) rmSync(staged, { recursive: true, force: true });
    else {
      const old = `${target}.old-${process.pid}`;
      if (existsSync(target)) renameSync(target, old);
      renameSync(staged, target);
      rmSync(old, { recursive: true, force: true });
    }
    const current = join(home, "current");
    const was = existsSync(current) ? basename(realpathSync(current)) : null;
    if (was !== name) {
      point(home, "current", name);
      // When it stopped being current, for pruning.
      if (was && existsSync(join(versions, was))) utimesSync(join(versions, was), new Date(), new Date());
    }
    const shim = join(home, "bin", "coord");
    mkdirSync(dirname(shim), { recursive: true });
    if (!existsSync(shim) || readFileSync(shim, "utf8") !== SHIM) replace(shim, (tmp) => writeFileSync(tmp, SHIM, { mode: 0o755 }));
    // What versions before managed scripts left: the coord-secrets launcher and the copies of Repo Secrets the hub gave
    // this machine (STATE's secrets/, beside the hub's own folder, never inside it).
    rmSync(join(home, "bin", "coord-secrets"), { force: true });
    rmSync(join(homedir(), ".local/state/coordinator/secrets"), { recursive: true, force: true });
    // coord's old flat files, once a Version was current before this one (a server running them has restarted since).
    if (was) for (const n of readdirSync(home)) if ((NAME.test(n) || n === ".installing") && lstatSync(join(home, n)).isFile()) rmSync(join(home, n));
    const keep = new Set([name, ...["last-good"].filter((l) => existsSync(join(home, l))).map((l) => basename(realpathSync(join(home, l))))]);
    for (const n of readdirSync(home))
      if (n.startsWith(".staging-") && Date.now() - statSync(join(home, n)).mtimeMs > 24 * 3600 * 1000) rmSync(join(home, n), { recursive: true, force: true });
    for (const n of readdirSync(versions))
      if (!keep.has(n) && !n.endsWith(".bad") && Date.now() - statSync(join(versions, n)).mtimeMs > KEEP_MS) rmSync(join(versions, n), { recursive: true, force: true });
    return { version: name, changed: was !== name };
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}

const run = (() => {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (run) {
  const [first, second] = process.argv.slice(2);
  if (first === "--check") {
    const name = existsSync(second) ? intact(realpathSync(second)) : null;
    if (name) console.log(name);
    process.exit(name ? 0 : 3);
  }
  try {
    console.log(JSON.stringify(await install(first, second)));
  } catch (e) {
    console.error(e instanceof Refused ? `Not installed: ${e.message}` : String(e?.stack ?? e));
    process.exit(e instanceof Refused ? 2 : 1);
  }
}
