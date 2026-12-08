// The coordinator mod's one version (app/mods/coordinator/shared/version.json): the hashes of its own files and
// coord's folders and its number, raised past origin's default branch only as each landing pushes (app/pre-land.mjs,
// the repo's Before landing script), so branches never change it and never clash on it as they rebase. Work in a
// worktree leaves it stale; `mise run app-version` records it by hand, only for a checkout Mod sync syncs from.
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MOD = "app/mods/coordinator";
export const FILE = `${MOD}/shared/version.json`;

// The mod's hashes in the checkout at `root`, as version.json records them.
export async function hashes(root) {
  const dir = join(root, MOD);
  const { folderHash, FOLDERS } = await import(pathToFileURL(join(dir, "worker/install-code.js")).href);
  const h = createHash("sha256");
  for (const n of readdirSync(dir).filter((n) => !n.startsWith(".") && statSync(join(dir, n)).isFile()).sort()) h.update(`${n}\0${readFileSync(join(dir, n))}\0`);
  return { mod: h.digest("hex").slice(0, 16), ...Object.fromEntries(FOLDERS.map((f) => [f, folderHash(join(dir, f))])) };
}

const same = (a, b) => Object.keys(a).every((k) => b?.[k] === a[k]);
const recorded = (root) => (existsSync(join(root, FILE)) ? JSON.parse(readFileSync(join(root, FILE), "utf8")) : { version: 0, hashes: {} });
const write = (root, version, hashes) => writeFileSync(join(root, FILE), JSON.stringify({ version, hashes }, null, 2) + "\n");
const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

// What version.json would hold brought up to the files ({ version, hashes }), or null while it already matches them.
export async function due(root) {
  const was = recorded(root);
  const now = await hashes(root);
  return same(now, was.hashes) ? null : { version: was.version + 1, hashes: now };
}

// version.json brought up to the files: { version, changed }.
export async function record(root) {
  const next = await due(root);
  if (!next) return { version: recorded(root).version, changed: false };
  write(root, next.version, next.hashes);
  return { version: next.version, changed: true };
}

// At landing, on top of origin's default branch: when the mod differs from origin's, its version raised above
// origin's (unless it already is, with these hashes) and committed alone. The version it lands as, or null when the
// mod is origin's.
export async function raise(root) {
  const base = git(root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD");
  const theirs = git(root, "ls-tree", "--name-only", base, FILE) ? JSON.parse(git(root, "show", `${base}:${FILE}`)) : { version: 0, hashes: {} };
  const now = await hashes(root);
  if (same(now, theirs.hashes)) return null;
  const was = recorded(root);
  if (was.version > theirs.version && same(now, was.hashes)) return was.version;
  const version = Math.max(was.version, theirs.version) + 1;
  write(root, version, now);
  git(root, "add", FILE);
  git(root, "commit", "-q", "-m", `chore(app): raise the mod to version ${version}`);
  return version;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { version, changed } = await record(dirname(dirname(fileURLToPath(import.meta.url))));
  console.log(changed ? `the coordinator mod is version ${version}` : `the coordinator mod is version ${version}, unchanged`);
}
