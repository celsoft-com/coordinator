// GitHub accounts by org on a hub: which of gh's accounts acts for an org's repos, and the name, email and SSH
// key its commits and pushes use. Learned from the org's repos already set up (their .git/config), or set by the
// user on the hub; written into a repo's own .git/config (shared by its worktrees) where it's missing. Run by Node,
// never loaded by the mod.

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { HUB } from "./issues.js";
import { Refusal } from "./refusal.js";
import { hubSettings, setHubSettings } from "./hub-settings.js";
import { hubLog, hubState } from "./hub-log.js";
import { launcherOf, ROOT, live } from "./install-code.js";
import { GITHUB_SCOPES } from "../shared/shared.js";

// On a machine: what the hub gave it (the accounts it sent, which account acts for each org), kept beside the hub's
// folder, never in it, so a machine never looks like a hub.
const GIVEN = () => join(dirname(HUB), "github.json");
// On the hub: how giving to each machine last went.
const KEYS = { login: "github.user", name: "user.name", email: "user.email", ssh: "core.sshCommand" };

const config = (dir, key) => {
  try {
    return execFileSync("git", ["config", "--local", "--get", key], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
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
  for (const [org, theirs] of Object.entries(given().orgs ?? {})) out[org] = { ...(out[org] ?? {}), ...theirs, from: "hub" };
  for (const [org, mine] of Object.entries(hubSettings().orgs ?? {})) out[org] = { ...(out[org] ?? {}), ...mine, from: "yours" };
  return out;
}

// The user's own choice for an org (null clears it): { login, name, email, ssh }.
export function setOrg(org, value) {
  if (!/^[A-Za-z0-9._-]+$/.test(org ?? "")) throw new Refusal(`${org} isn't an org name.`, 2);
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub.", 6);
  const orgs = { ...(hubSettings().orgs ?? {}) };
  if (value === null) delete orgs[org];
  else orgs[org] = Object.fromEntries(Object.entries(value).filter(([k, v]) => k in KEYS && v));
  setHubSettings({ orgs });
  return orgs[org] ?? null;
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
export const ghEnv = (cwd) => ghAs(config(cwd, "github.user"));

// gh's environment acting as a login it's signed in to (its token), else gh's own.
function ghAs(login) {
  if (!login) return process.env;
  try {
    const token = execFileSync("gh", ["auth", "token", "--hostname", "github.com", "--user", login], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return token ? { ...process.env, GH_TOKEN: token } : process.env;
  } catch {
    return process.env;
  }
}

// gh's words for a repo it can't see: missing, or private and out of the account's reach (GitHub says the same).
const UNSEEN = /Could not resolve to a Repository/i;

// Whether org/repo is on GitHub for the account acting for its org: nothing when it is, else a Refusal saying why
// (5: no account gh has sees it; 7: another account sees it, not the org's; 1: GitHub didn't answer).
export function onGithub(repo, development) {
  const org = repo.split("/")[0];
  const login = orgs(development)[org]?.login ?? null;
  const sees = (as) => {
    try {
      execFileSync("gh", ["repo", "view", repo, "--json", "name"], { env: ghAs(as), encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
      return true;
    } catch (e) {
      const said = String(e.stderr || e.message).trim();
      if (UNSEEN.test(said)) return false;
      throw new Refusal(`Couldn't ask GitHub about ${repo}: ${said}`, 1);
    }
  };
  if (sees(login)) return;
  const other = ghAccounts().filter((a) => a !== login).find((a) => {
    try {
      return sees(a);
    } catch {
      return false;
    }
  });
  const who = login ?? "gh's account";
  if (other) throw new Refusal(`${repo} is on GitHub, but ${who}, which acts for ${org}, can't reach it (${other} can). Choose ${org}'s account in Settings, GitHub.`, 7);
  throw new Refusal(`${repo} isn't on GitHub (as ${who}). Check its name; to create it, add it from the Repos panel.`, 5);
}

// org/repo made on GitHub as the account acting for its org, private or public as the user picked, with a README as
// its first commit so a slot has something to branch from.
export function createOnGithub(repo, visibility, development) {
  if (!["private", "public"].includes(visibility)) throw new Refusal("A new repo is private or public: pick one.", 2);
  const login = orgs(development)[repo.split("/")[0]]?.login ?? null;
  try {
    execFileSync("gh", ["repo", "create", repo, `--${visibility}`, "--add-readme"], { env: ghAs(login), encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
  } catch (e) {
    throw new Refusal(`Couldn't create ${repo} on GitHub: ${String(e.stderr || e.message).trim()}`, 1);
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
  const env = { ...ghAs(o.login), GIT_TERMINAL_PROMPT: "0", ...(o.ssh ? { GIT_SSH_COMMAND: o.ssh } : {}) };
  try {
    execFileSync("gh", ["repo", "clone", repo, to, "--", "-q"], { env, stdio: ["ignore", "ignore", "pipe"] });
  } catch (e) {
    throw new Refusal(`Couldn't clone ${repo}: ${String(e.stderr ?? e.message).trim()}`, 1);
  }
  apply(to, development);
  return to;
}


// Accounts the hub gives its machines -------------------------------------------------------------------------------
// The user signs in to gh once, on the hub (Settings, GitHub); the hub gives each account to every machine agents
// run on, its token piped into coord github receive's input there (never an argument), with which account acts
// for each org. A token is only ever read from gh's output or this command's input, and only its fingerprint is
// ever printed.

const HOST = ["--hostname", "github.com"];
const gh = (args, input) => execFileSync("gh", args, { encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });

// A token's fingerprint: enough to tell two apart, nothing to sign in with.
export const fingerprint = (token) => createHash("sha256").update(token.trim()).digest("hex").slice(0, 16);

const tokenOf = (login) => {
  try {
    return gh(["auth", "token", ...HOST, "--user", login]).trim() || null;
  } catch {
    return null;
  }
};

function status() {
  let out;
  try {
    out = gh(["auth", "status", ...HOST]);
  } catch (e) {
    out = String(e.stdout ?? "");
  }
  const list = [];
  for (const block of out.split(/\n(?=\s*[✓X!] )/)) {
    const login = block.match(/account (\S+)/)?.[1];
    // Its token's scopes as gh reports them (null when gh couldn't say, such as for a token GitHub refused).
    const scopes = block.match(/Token scopes: (.*)/)?.[1];
    if (login) list.push({ login, active: /Active account: true/.test(block), scopes: scopes === undefined ? null : [...scopes.matchAll(/'([^']+)'/g)].map((m) => m[1]) });
  }
  return list;
}

function given() {
  try {
    return JSON.parse(readFileSync(GIVEN(), "utf8"));
  } catch {
    return {};
  }
}
function setGiven(change) {
  mkdirSync(dirname(GIVEN()), { recursive: true });
  writeFileSync(GIVEN(), `${JSON.stringify({ ...given(), ...change }, null, 2)}\n`, { mode: 0o600 });
}
const received = () => given().received ?? [];
const setReceived = (list) => setGiven({ received: [...new Set(list)].sort() });

// gh's accounts here with their fingerprints, and which of them the user's computer sent.
export function signedIn() {
  return { accounts: status().map((a) => ({ ...a, fp: tokenOf(a.login) ? fingerprint(tokenOf(a.login)) : null })), received: received() };
}

// What an account's token lacks of the scopes Coordinator needs, by gh's report here.
const lacking = (login) => {
  const scopes = status().find((a) => a.login === login)?.scopes;
  return scopes ? GITHUB_SCOPES.filter((x) => !scopes.includes(x)) : [];
}

// An account's token, from this command's input, given to gh here; the account that was active stays so. Git is
// then set to sign in to GitHub through coord (each org's account), and the org's repos here to fetch over HTTPS.
export function receive(login, token, development) {
  if (!/^[A-Za-z0-9-]+$/.test(login ?? "")) throw new Refusal(`${login} isn't a GitHub login.`, 2);
  if (!token?.trim()) throw new Refusal("No token came in.", 2);
  const was = status().find((a) => a.active)?.login ?? null;
  try {
    gh(["auth", "login", ...HOST, "--with-token"], token.trim());
  } catch (e) {
    throw new Refusal(`gh refused it: ${String(e.stderr ?? e.message).trim().split("\n")[0]}`, 1);
  }
  const got = tokenOf(login);
  if (!got || fingerprint(got) !== fingerprint(token)) throw new Refusal(`That token isn't ${login}'s.`, 1);
  if (was && was !== login) gh(["auth", "switch", ...HOST, "--user", was]);
  setReceived([...received(), login]);
  useCoordForGit();
  httpsRemotes(development);
  return { login, fp: fingerprint(got) };
}

// An account the user's computer sent and no longer has, signed out here.
export function forget(login) {
  try {
    gh(["auth", "logout", ...HOST, "--user", login]);
  } catch {}
  setReceived(received().filter((l) => l !== login));
  return { login };
}

// git asks coord for GitHub's credentials (over every other helper), told each repo's path so it can choose by org.
const SHIM = launcherOf(ROOT);
function useCoordForGit() {
  const git = (...a) => execFileSync("git", ["config", "--global", ...a], { stdio: "ignore" });
  git("--replace-all", "credential.https://github.com.helper", "");
  git("--add", "credential.https://github.com.helper", `!"${SHIM}" git-credential`);
  git("credential.https://github.com.useHttpPath", "true");
}

// The repos here whose origin is GitHub over SSH, set to HTTPS: git signs in through coord now, not a key.
export function httpsRemotes(development) {
  const root = join(expand(development ?? "~/Development"), "repos");
  if (!existsSync(root)) return [];
  const changed = [];
  for (const org of readdirSync(root).filter((o) => !o.startsWith(".")))
    for (const repo of readdirSync(join(root, org)).filter((r) => existsSync(join(root, org, r, ".git")))) {
      const dir = join(root, org, repo);
      const url = (() => { try { return execFileSync("git", ["remote", "get-url", "origin"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } })();
      const m = url.match(/^(?:git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?$/);
      if (!m) continue;
      execFileSync("git", ["remote", "set-url", "origin", `https://github.com/${m[1]}.git`], { cwd: dir, stdio: "ignore" });
      changed.push(`${org}/${repo}`);
    }
  return changed;
}

// git's credential helper (coord git-credential get): the token of the account for the repo's org, from gh. Git
// reads it from this command's output; nothing else is printed. Says nothing for anything but github.com.
export function credential(request, development, cwd) {
  const want = Object.fromEntries(request.split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  if (want.host !== "github.com") return "";
  const org = (want.path ?? "").split("/")[0];
  const login = (org && orgs(development)[org]?.login) || config(cwd, "github.user") || status().find((a) => a.active)?.login;
  const token = login && tokenOf(login);
  return token ? `username=${login}\npassword=${token}\n` : "";
}

// GitHub's sign-in on this hub, as gh does it: gh's browser sign-in started here (by the server, which keeps it
// while it waits for the user), asking for the scopes Coordinator needs, its one-time code handed back at once for
// the user to paste on GitHub's page; gh then stores the account itself, and every machine is given it. The account
// that was active stays so. One at a time: a new one ends the last. Where it stands is in State (`signIn`) as it
// moves, for Settings, GitHub. `login`: an account already here signed in again to grant what it lacks (its token
// replaced, and given to every machine), failed when GitHub approved it as another account or it still lacks one.
export const DEVICE = "https://github.com/login/device";
const CODE_MS = 20_000;
let signing = null;
// The sign-in's state now put in State, when it moved.
const told = (s) => {
  if (signing !== s) return;
  const signIn = { state: s.state, code: s.code, login: s.login, error: s.error, at: s.at, ...(s.for ? { for: s.for } : {}) };
  if (JSON.stringify(hubLog().state().signIn ?? null) !== JSON.stringify(signIn)) hubLog().append({ type: "github.signIn", signIn });
};

export function startSignIn(login = null) {
  if (login !== null && !/^[A-Za-z0-9-]+$/.test(login)) throw new Refusal(`${login} isn't a GitHub login.`, 2);
  if (signing?.state === "waiting" || signing?.state === "starting") signing.child.kill();
  const was = status().find((a) => a.active)?.login ?? null;
  const child = spawn("gh", ["auth", "login", ...HOST, "--web", "--scopes", GITHUB_SCOPES.join(",")], { env: { ...process.env, GH_BROWSER: "true", BROWSER: "true" }, stdio: ["ignore", "pipe", "pipe"] });
  const s = (signing = { child, state: "starting", code: null, login: null, error: null, at: Date.now(), for: login });
  told(s);
  let said = "";
  return new Promise((resolve, reject) => {
    const give = (chunk) => {
      said += chunk;
      const code = said.match(/one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/)?.[1];
      if (code && !s.code) {
        s.code = code;
        s.state = "waiting";
        told(s);
        resolve({ code, url: DEVICE });
      }
    };
    child.stdout.on("data", give);
    child.stderr.on("data", give);
    child.on("error", (e) => {
      s.state = "failed";
      s.error = e.code === "ENOENT" ? "gh isn't installed on this hub." : e.message;
      told(s);
      reject(new Refusal(s.error, 1));
    });
    child.on("exit", (code) => {
      if (s.state === "failed") return;
      if (code === 0) {
        s.login = status().find((a) => a.active)?.login ?? null;
        if (was && s.login && was !== s.login) {
          try {
            gh(["auth", "switch", ...HOST, "--user", was]);
          } catch {}
        }
        // Signed in here, it's this hub's own now, never one to forget for want of the source.
        if (s.login) setReceived(received().filter((l) => l !== s.login));
        const missing = s.login ? lacking(s.login) : [];
        if (login && s.login !== login) {
          s.state = "failed";
          s.error = `GitHub approved it as ${s.login ?? "no account"}, not ${login}: sign in to GitHub in your browser as ${login}, then grant again.`;
        } else if (missing.length) {
          s.state = "failed";
          s.error = `${s.login} still lacks ${missing.join(" and ")}: approve every scope GitHub's page asks for.`;
        } else s.state = "done";
        // Every machine given the new account now, not at the next round.
        spawn(process.execPath, [live("hub/hub-run.js"), "github", "give", "--json"], { detached: true, stdio: "ignore" }).unref();
      } else {
        s.state = "failed";
        s.error = said.split("\n").map((l) => l.trim()).filter((l) => l && !/one-time code|Open this URL|clipboard|exit status/.test(l)).pop() ?? `gh stopped (${code ?? "ended"}).`;
      }
      told(s);
      if (!s.code) reject(new Refusal(`gh's sign-in didn't start: ${s.error ?? "no code"}`, 1));
    });
    setTimeout(() => {
      if (s.code || s.state !== "starting") return;
      s.state = "failed";
      s.error = "gh gave no code within 20 seconds.";
      told(s);
      child.kill();
      reject(new Refusal(s.error, 1));
    }, CODE_MS).unref?.();
  });
}

// On a machine: which account acts for each org, from the hub ({ org: { login, name, email } }), kept here; git
// then signs in through coord, and the org's repos here fetch over HTTPS.
export function receiveOrgs(text, development) {
  const map = JSON.parse(text);
  const clean = Object.fromEntries(Object.entries(map ?? {}).filter(([org]) => /^[A-Za-z0-9._-]+$/.test(org)).map(([org, o]) => [org, Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => ["login", "name", "email"].includes(k) && typeof v === "string" && v))]));
  setGiven({ orgs: clean });
  useCoordForGit();
  httpsRemotes(development);
  return { orgs: Object.keys(clean) };
}

// On the hub: one machine given the hub's accounts (each sent only when its fingerprint there differs), signed out
// of those the hub no longer has, and told which account acts for each org (no SSH: git there signs in through
// coord over HTTPS). `ask(args, input)` runs coord there. Says how each account went.
export async function give(ask, development) {
  const there = JSON.parse(await ask(["github", "accounts", "--json"]));
  const fps = new Map((there.accounts ?? []).map((a) => [a.login, a.fp]));
  const mine = status().map((a) => a.login);
  const accounts = {};
  for (const login of mine) {
    const token = tokenOf(login);
    if (!token) continue;
    if (fps.get(login) === fingerprint(token)) {
      accounts[login] = { state: "ok" };
      continue;
    }
    try {
      await ask(["github", "receive", login, "--json", "--dev", development], token);
      accounts[login] = { state: "ok" };
    } catch (e) {
      accounts[login] = { state: "failed", error: String(e?.message ?? e) };
    }
  }
  for (const login of (there.received ?? []).filter((l) => !mine.includes(l))) await ask(["github", "forget", login, "--json"]);
  const orgMap = Object.fromEntries(Object.entries(orgs(development)).filter(([, o]) => o.login).map(([org, o]) => [org, { login: o.login, name: o.name, email: o.email }]));
  await ask(["github", "orgs-receive", "--json", "--dev", development], JSON.stringify(orgMap));
  return { at: new Date().toISOString(), error: null, accounts };
}

// On the hub: every machine agents run on (but the hub's own computer, whose gh is the hub's) given the hub's
// accounts; how each went kept for Settings. `coordOn(name, args, seconds, input)` runs coord there.
export async function giveAll(machines, coordOn, development) {
  const out = {};
  for (const name of machines) {
    try {
      out[name] = await give((args, input) => coordOn(name, args, 120, input), development);
    } catch (e) {
      out[name] = { at: new Date().toISOString(), error: String(e?.message ?? e).trim().split("\n").pop(), accounts: {} };
    }
  }
  recordGithub(development);
  // Recorded only for machines where it went differently from last time (when it went aside): checked every 10
  // minutes, it mostly goes the same.
  const was = hubLog().state().given ?? {};
  const same = (a, b) => JSON.stringify({ ...a, at: null }) === JSON.stringify({ ...b, at: null });
  const changed = Object.fromEntries(Object.entries(out).filter(([name, g]) => !was[name] || !same(was[name], g)));
  if (Object.keys(changed).length) hubLog().append({ type: "github.given", given: changed });
  return out;
}

// On the hub: how giving to each machine last went.
export const givenOut = () => hubState().given ?? {};

// On the hub: gh's accounts here (fingerprints only, never a token) and which acts for each org, kept in State when
// they change, so the mod has them without asking.
export function recordGithub(development) {
  const github = { accounts: signedIn().accounts.map(({ login, fp, active, scopes }) => ({ login, fp, active: Boolean(active), scopes })), orgs: orgs(development) };
  if (JSON.stringify(hubLog().state().github) !== JSON.stringify(github)) hubLog().append({ type: "github.read", github });
  return github;
}
