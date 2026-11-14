// coord's code on a machine, one whole Version at a time: each Version a folder of its own under `versions/`, named by
// a hash of its files, never changed once there, and `current` a link to the one coord runs, switched by one rename.
// A staged copy becomes a Version only when it holds exactly the files its manifest names, every import in it is
// there, and every module links (Node's own linker, nothing run); otherwise nothing changes and coord keeps the Version
// it had. Run from the staged copy itself (`node --experimental-vm-modules install-code.js <coord home> <staged>`),
// so it works where coord can't start; imported, it says which Version a process runs and which is current.

import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { basename, dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { COORD_FILES, PACKAGE, SHIM } from "./shared.js";

// A Version kept after it stops being current, for a process still running from it (an agent's, for one).
const KEEP_MS = 7 * 24 * 3600 * 1000;
const NAME = /^[a-z0-9-]+\.(js|json)$/;

// The id of a set of files ([{ path, text }]): a hash of each one's path and text.
export function codeId(files) {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) h.update(`${f.path}\0${f.text}\0`);
  return h.digest("hex").slice(0, 16);
}

const filesIn = (dir) => readdirSync(dir).filter((n) => !n.startsWith(".")).map((path) => ({ path, text: readFileSync(join(dir, path), "utf8") }));

// The coord home holding the Version a folder is (null: a folder that isn't one, such as a checkout or coord's old
// flat layout).
export const homeOf = (here) => (basename(dirname(here)) === "versions" ? dirname(dirname(here)) : null);

// The folder of the Version coord runs now: `current` beside a Version or in a flat coord home, else the folder itself.
export function liveDir(here) {
  const current = join(homeOf(here) ?? here, "current");
  return existsSync(current) ? realpathSync(current) : here;
}

// The Version a process running from `here` is: its folder's name, or (a folder that isn't one) its files' id.
export const versionOf = (here) =>
  homeOf(here) ? basename(here) : codeId([...COORD_FILES.filter((p) => existsSync(join(here, p))).map((path) => ({ path, text: readFileSync(join(here, path), "utf8") })), { path: "package.json", text: PACKAGE }]);

// The Version that's current, as a process running from `here` compares its own with.
export const liveVersion = (here) => {
  const live = liveDir(here);
  return live === here ? versionOf(here) : basename(live);
};

class Refused extends Error {}

// Every relative import there, and every module linked by Node without running any of it.
async function check(dir, files) {
  const vm = await import("node:vm");
  if (!vm.SourceTextModule) throw new Error("Node needs --experimental-vm-modules to check coord's code");
  const text = new Map(files.map((f) => [f.path, f.text]));
  for (const f of files.filter((f) => f.path.endsWith(".js")))
    for (const [, spec] of f.text.matchAll(/import\(\s*"(\.\/[^"]+)"\s*\)/g))
      if (!text.has(posix.normalize(spec))) throw new Refused(`${f.path} imports ${spec}, which this copy doesn't have.`);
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
    if (spec.startsWith("./")) return load(posix.normalize(spec), ref.identifier);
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
  for (const f of files.filter((f) => f.path.endsWith(".js"))) {
    try {
      const m = load(f.path, f.path);
      if (m.status === "unlinked") await m.link(linker);
    } catch (e) {
      throw e instanceof Refused ? e : new Refused(`${f.path}: ${e.message}`);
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

// The staged copy made a Version and switched to, or refused: { id, changed }.
export async function install(home, staged) {
  try {
    const manifest = JSON.parse(readFileSync(join(staged, ".manifest"), "utf8"));
    const files = filesIn(staged);
    const have = files.map((f) => f.path).sort();
    if (!Array.isArray(manifest) || JSON.stringify([...manifest].sort()) !== JSON.stringify(have))
      throw new Refused(`the copy isn't whole: it should hold ${manifest.length} files, and holds ${have.length}.`);
    const bad = have.find((p) => !NAME.test(p));
    if (bad) throw new Refused(`${bad} isn't one of coord's files.`);
    if (!have.includes("coord.js") || !have.includes("package.json")) throw new Refused("the copy has no coord.js or package.json.");
    await check(staged, files);
    const id = codeId(files);
    const versions = join(home, "versions");
    mkdirSync(versions, { recursive: true });
    const target = join(versions, id);
    rmSync(join(staged, ".manifest"));
    if (existsSync(target)) rmSync(staged, { recursive: true, force: true });
    else renameSync(staged, target);
    const current = join(home, "current");
    const was = existsSync(current) ? basename(realpathSync(current)) : null;
    if (was !== id) {
      replace(current, (tmp) => symlinkSync(join("versions", id), tmp));
      // When it stopped being current, for pruning.
      if (was && existsSync(join(versions, was))) utimesSync(join(versions, was), new Date(), new Date());
    }
    const shim = join(home, "bin", "coord");
    mkdirSync(dirname(shim), { recursive: true });
    if (!existsSync(shim) || readFileSync(shim, "utf8") !== SHIM) replace(shim, (tmp) => writeFileSync(tmp, SHIM, { mode: 0o755 }));
    // coord's old flat files, once a Version was already current before this one (a server running them has
    // restarted on a Version since).
    if (was) for (const n of readdirSync(home)) if ((NAME.test(n) || n === ".installing") && lstatSync(join(home, n)).isFile()) rmSync(join(home, n));
    for (const n of readdirSync(home))
      if (n.startsWith(".staging-") && join(home, n) !== staged && Date.now() - statSync(join(home, n)).mtimeMs > 24 * 3600 * 1000) rmSync(join(home, n), { recursive: true, force: true });
    for (const v of readdirSync(versions))
      if (v !== id && !v.includes(".") && Date.now() - statSync(join(versions, v)).mtimeMs > KEEP_MS) rmSync(join(versions, v), { recursive: true, force: true });
    return { id, changed: was !== id };
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [home, staged] = process.argv.slice(2);
  try {
    console.log(JSON.stringify(await install(home, staged)));
  } catch (e) {
    console.error(e instanceof Refused ? `Not installed: ${e.message}` : String(e?.stack ?? e));
    process.exit(e instanceof Refused ? 2 : 1);
  }
}
