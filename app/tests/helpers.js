// Scratch homes, repos with a bare origin, and coord or Node code run as a machine whose home that is.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const MOD = join(dirname(fileURLToPath(import.meta.url)), "../mods/coordinator");
const GIT = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

export function scratch(t) {
  const home = mkdtempSync(join(tmpdir(), "coord-test-"));
  t?.after?.(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

// A machine with this home: never the real herdr-core. A stand-in hc that refuses everything comes first on
// PATH, so nothing a test runs can reach the live one (its server, its terminals).
export function env(home) {
  const bin = join(home, ".test-bin");
  if (!existsSync(join(bin, "hc"))) {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "hc"), "#!/bin/sh\necho 'no herdr-core in tests' >&2\nexit 1\n");
    chmodSync(join(bin, "hc"), 0o755);
  }
  return { ...process.env, ...GIT, HOME: home, PATH: `${bin}:${process.env.PATH}` };
}

export function sh(home, script, cwd) {
  return execFileSync("sh", ["-c", script], { cwd, env: env(home), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function makeHub(home) {
  mkdirSync(join(home, ".local/state/coordinator/hub"), { recursive: true });
}

// A repo in <home>/Development/repos/org/<name>, cloned from a bare origin whose main lands by `land`.
export function makeRepo(home, name, land = "push") {
  const checkout = join(home, "Development/repos/org", name);
  sh(home, `git init -q --bare "${home}/remotes/${name}.git" && git clone -q "${home}/remotes/${name}.git" "${checkout}" 2>/dev/null`);
  mkdirSync(join(checkout, ".coordinator"), { recursive: true });
  writeFileSync(join(checkout, ".coordinator/settings.json"), JSON.stringify({ land }));
  sh(home, "git checkout -q -b main 2>/dev/null; git add .coordinator && git commit -q -m init && git push -q -u origin main 2>/dev/null && git remote set-head origin main", checkout);
  return checkout;
}

// The slot's worktree where Herdr puts it, on branch <track>.
export function startSlot(home, repo, track) {
  const path = join(home, ".herdr/worktrees", repo, track);
  sh(home, `git -C "${home}/Development/repos/org/${repo}" worktree add -q -b ${track} "${path}"`);
  return path;
}

// coord as an agent or the mod runs it: { code, out, err }.
export function coord(home, args, cwd, input) {
  try {
    return { code: 0, out: execFileSync("node", [join(MOD, "coord.js"), ...args], { cwd: cwd ?? home, env: env(home), encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] }), err: "" };
  } catch (e) {
    return { code: e.status, out: e.stdout ?? "", err: e.stderr ?? "" };
  }
}

export const json = (home, args, cwd) => JSON.parse(coord(home, [...args, "--json"], cwd).out);

// Runs an ES module snippet with MOD as `mod` (its folder's URL) in a machine with this home; returns its stdout as JSON.
export function node(home, code) {
  const out = execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)}; ${code}`], { env: env(home), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return out.trim() ? JSON.parse(out.trim().split("\n").pop()) : null;
}

// A stand-in for hubs' APIs (http://<machine>.hub.test): each call is answered by the fake Herdr's exec on that
// machine, as a coord command run there, so a test's answers serve hubs reached through the API too.
export const API = (machine) => ({ url: `http://${machine}.hub.test`, token: "test-token" });
export function fakeHubApi(fake) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const m = /^http:\/\/([^/]+)\.hub\.test\/coord$/.exec(String(url));
    if (!m) return real(url, init);
    const { args } = JSON.parse(init.body);
    const r = await (fake.exec ?? (async () => ({ code: 1, stdout: "", stderr: "no exec" })))("sh", ["-c", "coord", "sh", "", "", ...args], { on: m[1] === "local" ? null : m[1] });
    return { ok: true, status: 200, json: async () => r };
  };
}
