// The coordinator mod's one version (app/mods/coordinator/shared/version.json): the hashes of its own files and
// coord's folders, its number raised when any changed (`mise run app-version`, `--check`), and raised past origin's
// default branch as each landing pushes (app/pre-land.mjs, the repo's Before landing script).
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

// version.json brought up to the files: { version, changed }.
export async function record(root) {
  const was = recorded(root);
  const now = await hashes(root);
  if (same(now, was.hashes)) return { version: was.version, changed: false };
  write(root, was.version + 1, now);
  return { version: was.version + 1, changed: true };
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
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  if (process.argv[2] === "--check") {
    if (!same(await hashes(root), recorded(root).hashes)) {
      console.error("app: the coordinator mod changed since its version was recorded: run mise run app-version");
      process.exit(1);
    }
    console.log(`app: the coordinator mod is version ${recorded(root).version}`);
  } else {
    const { version, changed } = await record(root);
    console.log(changed ? `the coordinator mod is version ${version}` : `the coordinator mod is version ${version}, unchanged`);
  }
}
