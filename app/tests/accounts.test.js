// GitHub by org: learned from an org's repos, set by the user, written where a repo lacks it; gh acts as its account.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, chmodSync, readFileSync, existsSync, cpSync, mkdirSync, symlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, coord, json, sh, node, env, setHub, MOD } from "./helpers.js";

function gh(home) {
  env(home);
  writeFileSync(join(home, ".test-bin/gh"), `#!/bin/sh
case "$1 $2" in
  "auth status") printf '  ✓ Logged in to github.com account alice (x)\\n  ✓ Logged in to github.com account alice-work (x)\\n' ;;
  "auth token") shift 2; while [ "$1" ]; do [ "$1" = --user ] && { echo "token-$2"; exit 0; }; shift; done ;;
esac
`);
  chmodSync(join(home, ".test-bin/gh"), 0o755);
}

test("GitHub by org: learned from its repos, the user's choice over it, written only where a repo lacks it; gh gets that account's token", (t) => {
  const home = scratch(t);
  makeHub(home);
  gh(home);
  const demo = makeRepo(home, "demo");
  const other = makeRepo(home, "other");
  sh(home, "git config --local github.user alice-work && git config --local user.email a@work.example && git config --local user.name 'Alice W'", demo);
  sh(home, "git config --local user.email mine@example.com", other);
  let r = json(home, ["github"]);
  assert.deepEqual(r.accounts, ["alice", "alice-work"]);
  assert.deepEqual(r.orgs.org, { login: "alice-work", name: "Alice W", email: "a@work.example", from: "repos" });
  assert.match(coord(home, ["github", "apply", "other"]).out, /Set github\.user, user\.name/);
  assert.equal(sh(home, "git config --local user.email", other).trim(), "mine@example.com", "never over what's there");
  assert.equal(sh(home, "git config --local github.user", other).trim(), "alice-work");
  coord(home, ["github", "set", "org", "--login", "alice", "--email", "alice@example.com"]);
  r = json(home, ["github"]);
  assert.equal(r.orgs.org.login, "alice");
  assert.equal(r.orgs.org.from, "yours");
  const e = node(home, `const { ghEnv } = await import(mod + "/worker/accounts.js"); console.log(JSON.stringify({ token: ghEnv(${JSON.stringify(demo)}).GH_TOKEN }));`);
  assert.equal(e.token, "token-alice-work");
  coord(home, ["github", "set", "org", "--forget"]);
  assert.equal(json(home, ["github"]).orgs.org.from, "repos");
});

// A gh that keeps accounts: a token "tok-<login>" signs in as <login>; one account is active. `browser`: who GitHub's
// page approves a web sign-in as (default web-user), each account's token scopes, and the scopes the user unticks.
function statefulGh(home, accounts = {}, active = null, { as = "web-user", scopes = {}, untick = [] } = {}) {
  env(home);
  writeFileSync(join(home, ".gh.json"), JSON.stringify({ accounts, active, as, scopes, untick, n: 0 }));
  writeFileSync(join(home, ".test-bin/gh"), `#!/usr/bin/env node
const fs = require("fs"); const f = process.env.HOME + "/.gh.json"; const s = JSON.parse(fs.readFileSync(f, "utf8"));
const a = process.argv.slice(2); const user = a.includes("--user") ? a[a.indexOf("--user") + 1] : null; const save = () => fs.writeFileSync(f, JSON.stringify(s));
const cmd = a[0] + " " + a[1];
if (cmd === "auth status") { for (const [l] of Object.entries(s.accounts)) console.log("  ✓ Logged in to github.com account " + l + " (keyring)\\n  - Active account: " + (s.active === l) + "\\n  - Git operations protocol: https\\n  - Token: gho_************************************" + (s.scopes[l] ? "\\n  - Token scopes: " + (s.scopes[l].length ? s.scopes[l].map((x) => "'" + x + "'").join(", ") : "none") : "")); }
else if (cmd === "auth token") { const t = s.accounts[user ?? s.active]; if (!t) process.exit(1); console.log(t); }
else if (cmd === "auth login" && a.includes("--web")) { const asked = a.includes("--scopes") ? a[a.indexOf("--scopes") + 1].split(",") : []; process.stderr.write("! First copy your one-time code: AB12-CD34\\nOpen this URL to continue in your web browser: https://github.com/login/device\\n"); setTimeout(() => { s.n += 1; s.accounts[s.as] = "tok-" + s.as + "-v" + s.n; s.scopes[s.as] = [...new Set(["gist", "read:org", "repo", ...asked])].filter((x) => !s.untick.includes(x)).sort(); s.active = s.as; save(); process.exit(0); }, 300); }
else if (cmd === "auth login") { const t = fs.readFileSync(0, "utf8").trim(); const m = t.match(/^tok-(.+?)(-v\\d+)?$/); if (!m) { console.error("bad token"); process.exit(1); } s.accounts[m[1]] = t; s.active = m[1]; save(); }
else if (cmd === "auth switch") { s.active = user; save(); }
else if (cmd === "auth logout") { delete s.accounts[user]; if (s.active === user) s.active = Object.keys(s.accounts)[0] ?? null; save(); }
`);
  chmodSync(join(home, ".test-bin/gh"), 0o755);
}

test("an account piped in from the hub is given to gh (only on input, only its fingerprint printed), the active one kept; git then signs in through coord, by org, over HTTPS", (t) => {
  // A machine agents run on (never the hub): the hub gives it the account, and which one acts for each org.
  const home = scratch(t);
  statefulGh(home, { alice: "tok-alice" }, "alice");
  const demo = makeRepo(home, "demo");
  sh(home, "git remote set-url origin git@github.com:org/demo.git", demo);
  const r = coord(home, ["github", "receive", "alice-work", "--json"], home, "tok-alice-work\n");
  assert.equal(coord(home, ["github", "orgs-receive", "--json", "--dev", "~/Development"], home, JSON.stringify({ org: { login: "alice-work" } })).code, 0);
  assert.equal(r.code, 0, r.err);
  assert.ok(!r.out.includes("tok-"), "the token is never printed");
  const got = json(home, ["github", "accounts"]);
  assert.deepEqual(got.received, ["alice-work"]);
  assert.equal(got.accounts.find((a) => a.active).login, "alice", "the active account stays");
  assert.equal(got.accounts.find((a) => a.login === "alice-work").fp, JSON.parse(r.out).fp);
  assert.ok(!JSON.stringify(got).includes("tok-"));
  assert.equal(sh(home, "git remote get-url origin", demo).trim(), "https://github.com/org/demo.git", "SSH origin moved to HTTPS");
  const helpers = sh(home, "git config --global --get-all credential.https://github.com.helper").split("\n");
  assert.equal(helpers[0], "", "other helpers set aside");
  assert.match(helpers[1], /coord" git-credential$/);
  assert.equal(sh(home, "git config --global credential.https://github.com.useHttpPath").trim(), "true");
  // git asks for org's repo: the org's account; another org's: the active one; another host: nothing.
  assert.equal(coord(home, ["git-credential", "get"], home, "protocol=https\nhost=github.com\npath=org/demo.git\n\n").out, "username=alice-work\npassword=tok-alice-work\n");
  assert.equal(coord(home, ["git-credential", "get"], home, "protocol=https\nhost=github.com\npath=else/x.git\n\n").out, "username=alice\npassword=tok-alice\n");
  assert.equal(coord(home, ["git-credential", "get"], home, "protocol=https\nhost=gitlab.com\npath=org/demo.git\n\n").out, "");
  // A token that isn't the login's is refused; one the hub no longer has is signed out.
  assert.notEqual(coord(home, ["github", "receive", "bob", "--json"], home, "tok-alice-work-v2\n").code, 0);
  assert.equal(coord(home, ["github", "forget", "alice-work"]).code, 0);
  const after = json(home, ["github", "accounts"]);
  assert.deepEqual(after.accounts.map((a) => a.login), ["alice"]);
  assert.deepEqual(after.received, []);
});

test("GitHub's sign-in on a hub: gh's browser sign-in started here, its code at once, then done with the new account, the active one kept; where it stands is in State as it moves", async (t) => {
  const home = scratch(t);
  makeHub(home);
  statefulGh(home, { alice: "tok-alice" }, "alice");
  const r = node(home, `const a = await import(mod + "/worker/accounts.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const signIn = () => hubLog().state().signIn;
    const started = await a.startSignIn();
    const during = signIn();
    while (signIn().state === "waiting") await new Promise((r) => setTimeout(r, 50));
    console.log(JSON.stringify({ started, during, after: signIn(), accounts: a.signedIn() }));`);
  assert.deepEqual(r.started, { code: "AB12-CD34", url: "https://github.com/login/device" });
  assert.equal(r.during.state, "waiting");
  assert.equal(r.during.code, "AB12-CD34");
  assert.equal(r.after.state, "done");
  assert.equal(r.after.login, "web-user");
  assert.equal(r.accounts.accounts.find((a) => a.active).login, "alice", "the active account stays");
  assert.deepEqual(r.accounts.accounts.find((a) => a.login === "web-user").scopes, ["gist", "read:org", "repo", "workflow"], "gh asked for repo and workflow");
});

// Granting: an account the hub has signed in again by gh's browser sign-in, its new token given to a machine.
const grant = (hub, login) => node(hub, `const a = await import(mod + "/worker/accounts.js");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  await a.startSignIn(${JSON.stringify(login)});
  while (hubLog().state().signIn.state === "waiting") await new Promise((r) => setTimeout(r, 50));
  console.log(JSON.stringify({ signIn: hubLog().state().signIn, accounts: a.signedIn().accounts }));`);

test("an account lacking workflow is granted it: signed in again for that login, the active account kept, State shows its scopes, and every machine is given its new token", (t) => {
  const hub = scratch(t);
  const machine = scratch(t);
  makeHub(hub);
  statefulGh(hub, { alice: "tok-alice", "alice-work": "tok-alice-work" }, "alice-work", { as: "alice", scopes: { alice: ["gist", "read:org", "repo"], "alice-work": ["repo", "workflow"] } });
  statefulGh(machine, {}, null);
  const give = () => node(hub, `
    const { execFileSync } = await import("node:child_process");
    const { give, recordGithub } = await import(mod + "/worker/accounts.js");
    const { githubMissing } = await import(mod + "/shared/derive.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const sent = [];
    const ask = (args, input) => { sent.push(args.slice(1, 3).join(" ")); return execFileSync("node", [mod + "/worker/coord.js", ...args], { env: ${JSON.stringify(env(machine))}, input, encoding: "utf8" }); };
    await give(ask, "~/Development");
    recordGithub("~/Development");
    console.log(JSON.stringify({ sent: sent.filter((x) => x.startsWith("receive")), missing: githubMissing(hubLog().state()), scopes: hubLog().state().github.accounts.map((a) => [a.login, a.scopes]) }));`);
  const before = give();
  assert.deepEqual(before.missing, [{ login: "alice", missing: ["workflow"] }], "State says alice lacks workflow");
  assert.deepEqual(before.scopes, [["alice", ["gist", "read:org", "repo"]], ["alice-work", ["repo", "workflow"]]]);
  const r = grant(hub, "alice");
  assert.equal(r.signIn.state, "done", r.signIn.error);
  assert.equal(r.signIn.for, "alice");
  assert.equal(r.accounts.find((a) => a.active).login, "alice-work", "the active account stays");
  assert.ok(r.accounts.find((a) => a.login === "alice").scopes.includes("workflow"));
  const after = give();
  assert.deepEqual(after.sent, ["receive alice"], "only the granted token, whose fingerprint changed, is sent");
  assert.deepEqual(after.missing, []);
  assert.match(coord(machine, ["git-credential", "get"], machine, "protocol=https\nhost=github.com\npath=else/x.git\n\n").out, /password=tok-alice-v1\n/, "the machine signs in with the new token");
});

test("granting fails, saying why, when GitHub's page approves another account or a scope is left unticked", (t) => {
  const hub = scratch(t);
  makeHub(hub);
  statefulGh(hub, { alice: "tok-alice" }, "alice", { as: "bob", scopes: { alice: ["repo"] } });
  const wrong = grant(hub, "alice").signIn;
  assert.equal(wrong.state, "failed");
  assert.match(wrong.error, /approved it as bob, not alice/);
  statefulGh(hub, { alice: "tok-alice" }, "alice", { as: "alice", scopes: { alice: ["repo"] }, untick: ["workflow"] });
  const unticked = grant(hub, "alice").signIn;
  assert.equal(unticked.state, "failed");
  assert.match(unticked.error, /alice still lacks workflow/);
  assert.notEqual(node(hub, `const a = await import(mod + "/worker/accounts.js"); try { a.startSignIn("not a login"); console.log("{}"); } catch (e) { console.log(JSON.stringify({ refused: e.message })); }`).refused, undefined, "a login that isn't one is refused");
});

test("the hub's server takes out the github_received an older version kept in its settings, once", (t) => {
  const hub = scratch(t);
  makeHub(hub);
  const r = node(hub, `const { appendFileSync } = await import("node:fs");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { dropReceived } = await import(mod + "/hub/server.js");
    const log = hubLog();
    const seq = log.state().seq + 1;
    appendFileSync(process.env.HOME + "/.local/state/coordinator/log/events.jsonl", JSON.stringify({ seq, at: "t", type: "hub.settings", change: { github_received: ["alice"] } }) + "\\n");
    const fresh = (await import(mod + "/worker/log.js")).openLog(process.env.HOME + "/.local/state/coordinator/log");
    const had = fresh.state().hub.github_received;
    dropReceived(fresh);
    const once = fresh.state().seq;
    dropReceived(fresh);
    console.log(JSON.stringify({ had, after: fresh.state().hub.github_received ?? null, again: fresh.state().seq === once }));`);
  assert.deepEqual(r, { had: ["alice"], after: null, again: true });
});

test("an account whose scopes gh can't say is left out of what's missing", (t) => {
  const hub = scratch(t);
  makeHub(hub);
  const r = node(hub, `const { githubMissing } = await import(mod + "/shared/derive.js");
    console.log(JSON.stringify(githubMissing({ github: { accounts: [{ login: "a", scopes: null }, { login: "b", scopes: ["repo", "workflow"] }, { login: "c", scopes: [] }] } })));`);
  assert.deepEqual(r, [{ login: "c", missing: ["repo", "workflow"] }]);
});

test("the hub gives its accounts to a machine: tokens on stdin, only what differs, with which account acts for each org; one signed out on the hub is signed out there; the machine never looks like a hub", (t) => {
  const hub = scratch(t);
  const machine = scratch(t);
  makeHub(hub);
  statefulGh(hub, { alice: "tok-alice", "alice-work": "tok-alice-work" }, "alice");
  statefulGh(machine, {}, null);
  coord(hub, ["github", "set", "org", "--login", "alice-work", "--name", "Alice W", "--email", "a@work.example", "--ssh", "ssh -i ~/.ssh/work"]);
  const give = () => node(hub, `
    const { execFileSync } = await import("node:child_process");
    const { give } = await import(mod + "/worker/accounts.js");
    const sent = [];
    const ask = (args, input) => { sent.push({ args, input: input === undefined ? null : input.startsWith("tok-") ? "a token" : "orgs" }); return execFileSync("node", [mod + "/worker/coord.js", ...args], { env: ${JSON.stringify(env(machine))}, input, encoding: "utf8" }); };
    const r = await give(ask, "~/Development");
    console.log(JSON.stringify({ r, sent }));`);
  const first = give();
  assert.deepEqual(first.r.accounts, { alice: { state: "ok" }, "alice-work": { state: "ok" } });
  assert.deepEqual(first.sent.filter((s) => s.args[1] === "receive").map((s) => [s.args[2], s.input]), [["alice", "a token"], ["alice-work", "a token"]]);
  assert.ok(first.sent.every((s) => !s.args.join(" ").includes("tok-")), "tokens never in arguments");
  assert.ok(first.sent.filter((s) => s.args[1] === "receive" || s.args[1] === "orgs-receive").every((s) => s.args.includes("--dev")), "the hub's development folder handed over");
  const there = json(machine, ["github", "accounts"]);
  assert.deepEqual(there.received, ["alice", "alice-work"]);
  assert.deepEqual(json(machine, ["github"]).orgs.org, { login: "alice-work", name: "Alice W", email: "a@work.example", from: "hub" }, "no SSH: git signs in through coord");
  assert.equal(coord(machine, ["git-credential", "get"], machine, "protocol=https\nhost=github.com\npath=org/demo.git\n\n").out, "username=alice-work\npassword=tok-alice-work\n");
  assert.ok(!existsSync(join(machine, ".local/state/coordinator/hub")), "a machine never looks like a hub");
  // Again: nothing to send; then one signed out on the hub is signed out there.
  assert.deepEqual(give().sent.filter((s) => s.args[1] === "receive"), []);
  statefulGh(hub, { "alice-work": "tok-alice-work" }, "alice-work");
  give();
  assert.deepEqual(json(machine, ["github", "accounts"]).accounts.map((a) => a.login), ["alice-work"]);
});

test("how giving accounts to machines went is recorded only when it went differently from last time", (t) => {
  const hub = scratch(t);
  makeHub(hub);
  setHub(hub, { machines: ["box"] });
  const r = node(hub, `
    const { giveAll } = await import(mod + "/worker/accounts.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const count = () => hubLog().after(0).filter((e) => e.type === "github.given").length;
    let why = "unreachable";
    const coordOn = () => { throw new Error(why); };
    await giveAll(["box"], coordOn, "~/Development");
    const first = count();
    await giveAll(["box"], coordOn, "~/Development");
    const again = count();
    why = "gh isn't signed in";
    await giveAll(["box"], coordOn, "~/Development");
    console.log(JSON.stringify({ first, again, changed: count(), error: hubLog().state().given.box.error }));`);
  assert.deepEqual([r.first, r.again, r.changed, r.error], [1, 1, 2, "gh isn't signed in"]);
});

test("gh's accounts on the hub and who acts for each org are kept in State when they change: a sign-out at once, the rest at each giving", (t) => {
  const hub = scratch(t);
  makeHub(hub);
  statefulGh(hub, { alice: "tok-alice", "alice-work": "tok-alice-work" }, "alice");
  const read = () => node(hub, `const { hubLog } = await import(mod + "/worker/hub-log.js"); const { githubOf } = await import(mod + "/shared/derive.js");
    console.log(JSON.stringify({ github: githubOf(hubLog().state()), events: hubLog().after(0).filter((e) => e.type === "github.read").length }));`);
  coord(hub, ["github", "give"]);
  let r = read();
  assert.deepEqual([r.github.accounts, r.events], [["alice", "alice-work"], 1]);
  assert.ok(r.github.signedIn.every((a) => a.fp && !JSON.stringify(a).includes("tok-")), "fingerprints, never a token");
  coord(hub, ["github", "give"]);
  assert.equal(read().events, 1, "the same again: nothing recorded");
  coord(hub, ["github", "set", "org", "--login", "alice-work", "--name", "Alice W"]);
  assert.deepEqual(read().github.orgs.org.login, "alice-work", "an org's choice at once");
  coord(hub, ["github", "forget", "alice"]);
  assert.deepEqual(read().github.accounts, ["alice-work"], "a sign-out at once");
});

// A machine whose coord is a code/ copy, as the hub lays one out, given alice-work for org by the hub. Says coord's home.
async function coordMachine(home) {
  const { PACKAGE, SHIM } = await import(join(MOD, "shared/shared.js"));
  const coordHome = join(realpathSync(home), ".local/share/coordinator");
  for (const f of ["shared", "worker"]) cpSync(join(MOD, f), join(coordHome, "code", f), { recursive: true });
  writeFileSync(join(coordHome, "code/package.json"), PACKAGE);
  symlinkSync("code", join(coordHome, "current"));
  mkdirSync(join(coordHome, "bin"));
  writeFileSync(join(coordHome, "bin/coord"), SHIM);
  chmodSync(join(coordHome, "bin/coord"), 0o755);
  sh(home, `printf 'tok-alice-work\\n' | "${coordHome}/bin/coord" github receive alice-work --json >/dev/null`);
  sh(home, `printf '{"org":{"login":"alice-work"}}' | "${coordHome}/bin/coord" github orgs-receive --json --dev ~/Development >/dev/null`);
  return coordHome;
}

test("on a machine whose coord is a code/ copy, as the hub lays one out, git's credential helper is that home's launcher, and git signs in through it", async (t) => {
  const home = scratch(t);
  statefulGh(home, {}, null);
  const coordHome = await coordMachine(home);
  const helper = sh(home, "git config --global --get-all credential.https://github.com.helper").split("\n")[1];
  assert.equal(helper, `!"${join(coordHome, "bin/coord")}" git-credential`);
  assert.equal(sh(home, "printf 'protocol=https\\nhost=github.com\\npath=org/demo.git\\n\\n' | git credential fill"), "protocol=https\nhost=github.com\npath=org/demo.git\nusername=alice-work\npassword=tok-alice-work\n");
});

test("the git-workflow skill's clone task, on a machine Coordinator set up, clones over HTTPS and signs in as the org's account, with no SSH key", { skip: !existsSync("/bin/zsh") && "no zsh here" }, async (t) => {
  const home = scratch(t);
  statefulGh(home, {}, null);
  await coordMachine(home);
  // GitHub stands in as a local repo for https://github.com/ alone, and SSH always fails: only an HTTPS clone works.
  sh(home, `git init -q --bare remote/org/demo.git && git clone -q remote/org/demo.git seed && cd seed && git commit -q --allow-empty -m first && git push -q origin HEAD`, home);
  sh(home, `git config --global url."${home}/remote/".insteadOf https://github.com/`);
  const task = join(MOD, "../../../skills/default/skills/git-workflow/mise-tasks/clone");
  const out = sh(home, `MISE_ORIGINAL_CWD= DEVELOPMENT_ROOT="$HOME/Development" GIT_SSH_COMMAND=false zsh "${task}" org demo 2>/dev/null`, home);
  const dest = join(home, "Development/repos/org/demo");
  assert.equal(out.trim(), dest, "its one stdout line is the clone's path");
  assert.equal(sh(home, "git config remote.origin.url", dest).trim(), "https://github.com/org/demo.git");
  assert.equal(sh(home, "printf 'protocol=https\\nhost=github.com\\npath=org/demo.git\\n\\n' | git credential fill", dest), "protocol=https\nhost=github.com\npath=org/demo.git\nusername=alice-work\npassword=tok-alice-work\n", "git there signs in through coord as the org's account");
});
