// GitHub accounts by org on a hub: which of gh's accounts acts for an org's repos, and the name, email and SSH
// key its commits and pushes use. Learned from the org's repos already set up (their .git/config), or set by the
// user on the hub; written into a repo's own .git/config (shared by its worktrees) where it's missing. Run by Node,
// never loaded by the mod.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import { HUB } from "./issues.js";
import { Refusal } from "./refusal.js";

const SETTINGS = () => join(HUB, "settings.json");
const KEYS = { login: "github.user", name: "user.name", email: "user.email", ssh: "core.sshCommand" };

const config = (dir, key) => {
  try {
    return execFileSync("git", ["config", "--local", "--get", key], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
};

const hubSettings = () => {
  try {
    return JSON.parse(readFileSync(SETTINGS(), "utf8"));
  } catch {
    return {};
  }
};

const expand = (p) => p.replace(/^~(?=$|\/)/, homedir());

// gh's accounts on this machine: [login].
export function ghAccounts() {
  try {
    const out = execFileSync("gh", ["auth", "status", "--hostname", "github.com"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return [...out.matchAll(/account (\S+)/g)].map((m) => m[1]);
  } catch (e) {
    return [...String(e.stdout ?? "").matchAll(/account (\S+)/g)].map((m) => m[1]);
  }
}

// Each org in the development folder with what acts for it: { org: { login, name, email, ssh, from } }, the
// user's own (from: "yours") over what its repos already say (from: "repos").
export function orgs(development) {
  const root = join(expand(development), "repos");
  const out = {};
  if (existsSync(root))
    for (const org of readdirSync(root).filter((o) => !o.startsWith("."))) {
      const learned = {};
      for (const repo of readdirSync(join(root, org)).filter((r) => existsSync(join(root, org, r, ".git"))))
        for (const [k, key] of Object.entries(KEYS)) learned[k] ??= config(join(root, org, repo), key) ?? undefined;
      out[org] = { ...learned, from: "repos" };
    }
  for (const [org, mine] of Object.entries(hubSettings().orgs ?? {})) out[org] = { ...(out[org] ?? {}), ...mine, from: "yours" };
  return out;
}

// The user's own choice for an org (null clears it): { login, name, email, ssh }.
export function setOrg(org, value) {
  if (!/^[A-Za-z0-9._-]+$/.test(org ?? "")) throw new Refusal(`${org} isn't an org name.`, 2);
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub.", 6);
  const s = hubSettings();
  s.orgs ??= {};
  if (value === null) delete s.orgs[org];
  else s.orgs[org] = Object.fromEntries(Object.entries(value).filter(([k, v]) => k in KEYS && v));
  mkdirSync(HUB, { recursive: true });
  writeFileSync(SETTINGS(), `${JSON.stringify(s, null, 2)}\n`);
  return s.orgs[org] ?? null;
}

// The org's identity written into a repo's own config where it's missing (never over what's there); says what it set.
export function apply(checkout, development) {
  const org = basename(dirname(checkout));
  const o = orgs(development)[org];
  const set = [];
  if (!o) return set;
  for (const [k, key] of Object.entries(KEYS))
    if (o[k] && !config(checkout, key)) {
      execFileSync("git", ["config", "--local", key, o[k]], { cwd: checkout, stdio: "ignore" });
      set.push(key);
    }
  return set;
}

// gh's environment for a repo: its account's token when it names one gh is logged in to, so gh acts as that account.
export function ghEnv(cwd) {
  const login = config(cwd, "github.user");
  if (!login) return process.env;
  try {
    const token = execFileSync("gh", ["auth", "token", "--hostname", "github.com", "--user", login], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return token ? { ...process.env, GH_TOKEN: token } : process.env;
  } catch {
    return process.env;
  }
}

// Clones org/repo into <development>/repos/<org>/<repo> as the org's account (its SSH, and gh's token for it),
// then gives it the org's identity. Says the checkout.
export function clone(repo, development) {
  const [org, name] = repo.split("/");
  const to = join(expand(development), "repos", org, name);
  if (existsSync(join(to, ".git"))) return to;
  const o = orgs(development)[org] ?? {};
  mkdirSync(dirname(to), { recursive: true });
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", ...(o.ssh ? { GIT_SSH_COMMAND: o.ssh } : {}) };
  if (o.login) {
    try {
      env.GH_TOKEN = execFileSync("gh", ["auth", "token", "--hostname", "github.com", "--user", o.login], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {}
  }
  try {
    execFileSync("gh", ["repo", "clone", repo, to, "--", "-q"], { env, stdio: ["ignore", "ignore", "pipe"] });
  } catch (e) {
    throw new Refusal(`Couldn't clone ${repo}: ${String(e.stderr ?? e.message).trim()}`, 1);
  }
  apply(to, development);
  return to;
}

