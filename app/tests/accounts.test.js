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

// A gh that keeps accounts: a token "tok-<login>" signs in as <login>; one account is active.
function statefulGh(home, accounts = {}, active = null) {
  env(home);
  writeFileSync(join(home, ".gh.json"), JSON.stringify({ accounts, active }));
  writeFileSync(join(home, ".test-bin/gh"), `#!/usr/bin/env node
const fs = require("fs"); const f = process.env.HOME + "/.gh.json"; const s = JSON.parse(fs.readFileSync(f, "utf8"));
const a = process.argv.slice(2); const user = a.includes("--user") ? a[a.indexOf("--user") + 1] : null; const save = () => fs.writeFileSync(f, JSON.stringify(s));
const cmd = a[0] + " " + a[1];
if (cmd === "auth status") { for (const [l] of Object.entries(s.accounts)) console.log("  ✓ Logged in to github.com account " + l + " (x)\\n  - Active account: " + (s.active === l)); }
else if (cmd === "auth token") { const t = s.accounts[user ?? s.active]; if (!t) process.exit(1); console.log(t); }
else if (cmd === "auth login" && a.includes("--web")) { process.stderr.write("! First copy your one-time code: AB12-CD34\\nOpen this URL to continue in your web browser: https://github.com/login/device\\n"); setTimeout(() => { s.accounts["web-user"] = "tok-web-user"; s.active = "web-user"; save(); process.exit(0); }, 300); }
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
  assert.ok(r.accounts.accounts.some((a) => a.login === "web-user"));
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
    const r = give(ask, "~/Development");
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
    giveAll(["box"], coordOn, "~/Development");
    const first = count();
    giveAll(["box"], coordOn, "~/Development");
    const again = count();
    why = "gh isn't signed in";
    giveAll(["box"], coordOn, "~/Development");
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

test("on a machine whose coord is a code/ copy, as the hub lays one out, git's credential helper is that home's launcher, and git signs in through it", async (t) => {
  const home = scratch(t);
  statefulGh(home, {}, null);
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
  const helper = sh(home, "git config --global --get-all credential.https://github.com.helper").split("\n")[1];
  assert.equal(helper, `!"${join(coordHome, "bin/coord")}" git-credential`);
  assert.equal(sh(home, "printf 'protocol=https\\nhost=github.com\\npath=org/demo.git\\n\\n' | git credential fill"), "protocol=https\nhost=github.com\npath=org/demo.git\nusername=alice-work\npassword=tok-alice-work\n");
});
