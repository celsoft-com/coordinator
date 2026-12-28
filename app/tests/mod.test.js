// The mod's own logic under the fake Herdr: hubs, the setup check, repos and worktrees, run with real
// shells and git in each machine's scratch home.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { RUN_INSTALL } from "../mods/coordinator/shared/shared.js";
import { join } from "node:path";
import { fake, realExec } from "herdr";
import { scratch, makeRepo, makeHub, env, MOD, appMods, API, fakeHubApi, slotRecord, setHub, keepProfile, node, standIns } from "./helpers.js";
import { execFileSync, spawn } from "node:child_process";

const hub = await import(join(MOD, "hub.js"));
const boot = await import(join(MOD, "bootstrap.js"));
const checks = await import(join(MOD, "shared/checks.js"));
const machine = await import(join(MOD, "machine.js"));
const slots = await import(join(MOD, "slots.js"));
const repoMod = await import(join(MOD, "repos.js"));
const install = await import(join(MOD, "install.js"));

beforeEach(() => {
  Object.assign(fake, { exec: null, runs: [], notes: [], shared: {}, knownAgents: null, spaces: [], agents: [], coordCurrent: [] });
});

test("a machine becomes a hub, keeps its settings, and comes back as it was after being switched off", async (t) => {
  fake.homes = { a: scratch(t), b: scratch(t) };
  fake.machines = [{ name: "a", layout: "ready" }, { name: "b", layout: "ready" }];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  assert.deepEqual((await boot.probeMachines()).map((m) => [m.machine, m.hub]), [["a", null], ["b", null]]);
  await boot.switchHub("a", true);
  fakeHubApi(fake);
  const choose = (m) => (fake.shared["coordinator.settings"] = { seen: { machine: m, online: true }, api: { [m]: API(m) } });
  choose("a");
  await hub.writeHubSettings({ development: "~/Dev" });
  choose("b");
  await assert.rejects(hub.writeHubSettings({ development: "x" }), /isn't the hub/);
  choose("a");
  assert.deepEqual((await boot.probeMachines())[0].hub, { development: "~/Dev", throttle: true, machines: [] });
  await hub.writeHubSettings({ throttle: false });
  assert.deepEqual((await boot.probeMachines())[0].hub, { development: "~/Dev", throttle: false, machines: [] }, "one setting changed, the rest kept");
  await boot.switchHub("a", false);
  assert.equal((await boot.probeMachines())[0].hub, null);
  await boot.switchHub("a", true);
  assert.deepEqual((await boot.probeMachines())[0].hub, { development: "~/Dev", throttle: false, machines: [] });
});

test("the mod keeps one hub: the one machine running a hub, the chosen one of several, none chosen of two", async (t) => {
  fake.homes = { a: scratch(t), b: scratch(t) };
  fake.machines = [{ name: "a", layout: "ready" }, { name: "b", layout: "ready" }];
  fake.appHome = scratch(t);
  const store = await import(join(MOD, "store.js"));
  fake.shared["coordinator.settings"] = { hubs: [{ machine: "old", online: true }] };
  await boot.switchHub("a", true);
  await store.load();
  assert.deepEqual([store.hub()?.machine, store.hub()?.online, store.settings().running], ["a", true, []], "the one hub found is the hub");
  assert.ok(!("hubs" in fake.shared["coordinator.settings"]), "the list of hubs from before is gone");
  assert.equal(store.hubOf("a"), store.hub());
  assert.equal(store.hubOf("b"), null);
  await boot.switchHub("b", true);
  await store.load();
  assert.deepEqual([store.hub(), store.settings().running], [null, ["a", "b"]], "two running and none chosen: no hub, both offered Shut down");
  mkdirSync(join(fake.appHome, "coordinator"), { recursive: true });
  writeFileSync(join(fake.appHome, "coordinator", "settings.json"), JSON.stringify({ hub: "b" }));
  await store.load();
  assert.deepEqual([store.hub()?.machine, store.settings().running], ["b", ["a"]], "the chosen one is the hub");
});

test("commands run with the PATH the user's own shell sets", async (t) => {
  fake.homes = { m: scratch(t) };
  fake.exec = (cmd, args, opts) => (args.join(" ").includes("printenv PATH") ? { code: 0, stdout: "/bin/zsh\nnoise from .zshrc\n/opt/tools/bin:/usr/bin:/bin\n", stderr: "" } : realExec(cmd, args, opts));
  machine.forgetPath("m");
  const r = await machine.sh("m", 'printf "%s|%s" "$PATH" "$1"', ["two words"]);
  assert.match(r.stdout, /^(?:[^:|]*coord-test-hc-[^:|]*:)?\/opt\/tools\/bin:/, "the user's PATH first (after the tests' stand-in hc)");
  assert.match(r.stdout, /\|two words$/);
  assert.equal((await machine.userShell("m")).shell, "/bin/zsh");
});

// The check's answers, from what the machine reports (checks.js, as the hub and bootstrap.js run it).
const checkWith = (report) => checks.problemsOf(report);
const READY = { os: "Darwin", shell: "zsh", brew: "yes", home: "/Users/u", node: "v22.1.0", git: "/usr/bin/git", claude: "/u/.local/bin/claude", hc: "/u/.local/bin/hc", gh: "ok", gh_user: "someone" };

test("a ready machine has nothing to fix and reports its GitHub account", () => {
  const p = checkWith(READY);
  assert.deepEqual(p.map((x) => x.id), []);
  assert.equal(p.github, "someone");
  assert.deepEqual(checks.checkOf(p, 5), { problems: [], github: "someone", at: 5 }, "kept as a plain list, the account beside it");
});

test("a machine whose herdr-core runs in a macOS login that has ended (its user looked up as a bare uid) can't run agents", () => {
  assert.deepEqual(checkWith({ ...READY, login: "u" }).map((x) => x.id), []);
  assert.deepEqual(checkWith({ ...READY, login: "501" }).map((x) => [x.id, x.level]), [["login", "error"]]);
});

test("macOS without Homebrew: Homebrew is offered once, with its shellenv, then brew alone", () => {
  const p = checkWith({ ...READY, brew: "", node: "", gh: "" });
  const node = p.find((x) => x.id === "node");
  const gh = p.find((x) => x.id === "gh");
  assert.match(node.cmd, /install\.sh.*brew shellenv.*brew install node/);
  assert.equal(gh.cmd, "brew install gh");
  assert.equal(gh.action, undefined, "installed, it gets the accounts by itself");
});

test("Linux and WSL: the package manager's own command, nvm for Node", () => {
  const wsl = checkWith({ ...READY, os: "Linux", brew: "", wsl: "yes", pm: "apt-get", node: "", git: "" });
  assert.match(wsl.find((x) => x.id === "node").cmd, /nvm install 22/);
  assert.match(wsl.find((x) => x.id === "node").fix, /WSL packages/);
  assert.equal(wsl.find((x) => x.id === "git").cmd, "sudo apt-get install -y git");
  const arch = checkWith({ ...READY, os: "Linux", brew: "", pm: "pacman", gh: "" });
  assert.equal(arch.find((x) => x.id === "gh").cmd, "sudo pacman -S --noconfirm github-cli");
});

test("Node's fix with a command offers Install, which the hub runs; one with none, or anything but Node, doesn't", () => {
  assert.equal(checkWith({ ...READY, node: "" }).find((x) => x.id === "node").action, "install");
  assert.equal(checkWith({ ...READY, os: "Linux", brew: "", pm: "apt-get", node: "v12.0.0" }).find((x) => x.id === "node").action, "install", "nvm for one too old");
  assert.equal(checkWith({ ...READY, brew: "", node: "v12.0.0" }).find((x) => x.id === "node").action, undefined, "too old on a Mac with no command to run");
  assert.equal(checkWith({ ...READY, os: "Linux", brew: "", pm: "apt-get", git: "" }).find((x) => x.id === "git").action, undefined);
});

test("Claude missing says how to install it; installed but off PATH says how to put it on", () => {
  assert.equal(checkWith({ ...READY, claude: "" }).find((x) => x.id === "claude")?.cmd, "curl -fsSL https://claude.ai/install.sh | bash");
  const off = checkWith({ ...READY, claude: "", claude_at: "/Users/u/.local/bin/claude" });
  assert.equal(off.find((x) => x.id === "claude").cmd, `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`);
});

test("gh signed out on a hub points to Settings, GitHub, no command", () => {
  const gh = checkWith({ ...READY, gh: "nologin" }).find((x) => x.id === "gh");
  assert.equal(gh.cmd, null);
  assert.equal(gh.action, "github");
});

test("repo names come from org/repo or GitHub URLs", () => {
  for (const [text, want] of [
    ["celsoft-com/pages", "celsoft-com/pages"],
    ["https://github.com/octocat/Hello-World", "octocat/Hello-World"],
    ["git@github.com:octocat/Hello-World.git", "octocat/Hello-World"],
    ["https://github.com/a/b/", "a/b"],
    ["nope", null],
    ["a/b/c", null],
  ])
    assert.equal(repoMod.repoName(text), want, text);
});

// A machine that runs agents and is also the hub's own computer (switched on in Settings, Hub, Machines).
// The mod reaches it as it reaches any hub: through its API, here the tests' stand-in, which runs each command as the
// hub does.
function agentHub(home) {
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  fakeHubApi(fake);
  fake.shared["coordinator.settings"] = { ...(fake.shared["coordinator.settings"] ?? {}), seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } };
  fake.coordCurrent = ["m"];
}

test("opening a document opens it live on the hub, newest or a version, asking for no code; Pair a browser opens the hub's page; a pairing code comes from the hub with its page", async (t) => {
  const home = scratch(t);
  const app = scratch(t);
  fake.homes = { m: home };
  fake.appHome = app;
  machine.forgetPath("m");
  execFileSync("sh", ["-c", `mkdir -p "${home}/.local/state/coordinator/hub" "${home}/site/css" && echo '<p>plan</p>' > "${home}/site/index.html" && echo 'p{}' > "${home}/site/css/a.css"`]);
  const coordJs = join(MOD, "hub/hub-run.js");
  execFileSync("node", [coordJs, "repos", "add", "org/demo"], { env: env(home) });
  execFileSync("node", [coordJs, "issue", "new", "fix-login", "Fix login", "--repos", "demo"], { env: env(home) });
  execFileSync("node", [coordJs, "doc", "publish", join(home, "site"), "--name", "plan", "--issue", "fix-login"], { env: env(home) });
  // The mod installs coord on the hub from the app's own mods.
  execFileSync("ln", ["-s", appMods(), join(app, "mods")]);
  const opened = [];
  fake.exec = (cmd, args, opts) => {
    if (cmd === "open" || cmd === "xdg-open") return opened.push(args[0]), { code: 0, stdout: "", stderr: "" };
    // The shell probe (machine.js userShell) alone, not a file whose text names printenv.
    if (args.some((a) => a.includes("'printenv PATH'") && a.length < 400)) return { code: 0, stdout: `/bin/sh\n${env(home).PATH}\n`, stderr: "" };
    return realExec(cmd, args, opts);
  };
  const hubIssues = await import(join(MOD, "hub-issues.js"));
  fakeHubApi(fake);
  fake.shared["coordinator.settings"] = { ...(fake.shared["coordinator.settings"] ?? {}), seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } };
  const pairing = join(home, ".local/state/coordinator/hub/pairing.json");
  const { url } = await hubIssues.openDoc("fix-login", "plan");
  const { url: old } = await hubIssues.openDoc("fix-login", "plan", 1);
  assert.ok(!existsSync(pairing), "opening a document makes no code: the hub's page asks if it needs one");
  await hubIssues.pairBrowser();
  assert.ok(!existsSync(pairing), "nor does Pair a browser");
  execFileSync("node", ["--input-type=module", "-e", `const a = await import(${JSON.stringify(MOD)} + "/hub/api.js"); a.newToken();`], { env: env(home) });
  const code = await hubIssues.pairingCode();
  assert.match(code.url, /^https:\/\/localhost:\d+\/docs\/$/, "with the hub's page to type it on, named by the stand-in Tailscale");
  assert.equal(url, "http://m.hub.test/docs/fix-login/plan/", "live on the hub, never copied");
  assert.ok(old.endsWith("/docs/fix-login/plan/v1/"));
  assert.deepEqual(opened, [url, old, url.replace("fix-login/plan/", "")], "Pair a browser opens the hub's page");
  assert.match(code.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(code.minutes, 10);
  assert.ok(existsSync(pairing), "the code made on the hub");
  assert.ok(!opened.some((o) => o.includes(code.code)), "the code never in a link");
});

test("coord's shim finds node through the login shell when a bare terminal's PATH has none", () => {
  const { SHIM } = install;
  const dir = scratch();
  const node = join(dir, "nodebin");
  execFileSync("mkdir", ["-p", node, join(dir, "bin")]);
  execFileSync("ln", ["-s", process.execPath, join(node, "node")]);
  const login = join(dir, "loginsh");
  execFileSync("sh", ["-c", `printf '#!/bin/sh\\necho noise from rc files\\nPATH="${node}:$PATH" exec /bin/sh "$@"\\n' > ${login} && chmod +x ${login}`]);
  const shim = join(dir, "bin", "coord");
  execFileSync("sh", ["-c", `cat > ${shim} && chmod +x ${shim}`], { input: SHIM });
  execFileSync("sh", ["-c", `mkdir -p ${join(dir, "current/worker")} && printf 'console.log("ran", process.argv[2])' > ${join(dir, "current/worker/coord.js")}`]);
  const out = execFileSync(shim, ["hi"], { env: { PATH: "/usr/bin:/bin", SHELL: login, HOME: dir }, encoding: "utf8" });
  assert.equal(out.trim(), "ran hi");
});

test("Mod sync reads each mod's version there and here, and mirrors a mod only when they differ; nothing else is written, a layout never", async (t) => {
  const { Syncer, syncStatus } = await import(join(MOD, "sync.js"));
  // This computer (its rsync and the stand-in ssh), and the dev machine it reaches as u@dev: a home of its own.
  const home = scratch(t);
  const dev = join(home, "m/dev");
  const app = scratch(t);
  const put = (path, text) => execFileSync("sh", ["-c", `mkdir -p "$(dirname "$1")" && printf %s "$2" > "$1"`, "sh", join(dev, path), text]);
  put("app/mods/one/main.js", "export default 1;");
  put("app/mods/one/shared/version.json", '{ "version": 1 }');
  put("app/layouts/main.json", "{}");
  mkdirSync(join(app, "layouts"), { recursive: true });
  // The person's own layout here, as Herdr wrote it: never Mod sync's to replace.
  writeFileSync(join(app, "layouts/main.json"), '{"mine":true}');
  Object.assign(fake, { appHome: app, homes: { "": home, dev }, bin: standIns(home) });
  fake.hc = async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "dev", target: "u@dev" }, { name: "wsl", target: "wsl", via: "wsl.exe" }] }), stderr: "" });
  t.after(() => Object.assign(fake, { hc: null, bin: null, homes: {} }));
  const rsyncs = () => (existsSync(join(home, "ssh.log")) ? readFileSync(join(home, "ssh.log"), "utf8").split("\n").filter((l) => l.includes("rsync --server")).length : 0);
  const source = { machine: "dev", folder: "~/app/mods" };
  const s = new Syncer();
  // Not here yet: pulled.
  const st = await s.tick(source);
  assert.equal(st.error, null);
  assert.equal(readFileSync(join(app, "mods/one/main.js"), "utf8"), "export default 1;");
  assert.deepEqual(Object.keys(st.mods), ["one"]);
  assert.equal(readFileSync(join(app, "layouts/main.json"), "utf8"), '{"mine":true}', "a layout here is the person's: never replaced");
  // The same version both sides: no rsync and nothing shared written, whatever else is in the mod here, and the same
  // for a copy that just started (the app loading).
  writeFileSync(join(app, "mods/one/jsconfig.json"), "{}");
  writeFileSync(join(app, "mods/one/gpui-kit.d.ts"), "");
  const notes = { ...fake.shared };
  const status = syncStatus();
  const ran = rsyncs();
  await s.tick(source);
  await new Syncer().tick(source);
  assert.equal(rsyncs(), ran, "no rsync");
  assert.deepEqual(fake.shared, notes, "nothing shared written, so no view redraws");
  assert.equal(syncStatus(), status);
  // A new version there, with a file gone from the repo: mirrored, the gone file deleted here; Herdr's own files in the
  // mod left alone.
  put("app/mods/one/main.js", "export default 2;");
  put("app/mods/one/shared/version.json", '{ "version": 2 }');
  writeFileSync(join(app, "mods/one/old.js"), "gone from the repo");
  await new Syncer().tick(source);
  assert.equal(readFileSync(join(app, "mods/one/main.js"), "utf8"), "export default 2;");
  assert.ok(!existsSync(join(app, "mods/one/old.js")), "what the repo no longer has is deleted");
  assert.ok(existsSync(join(app, "mods/one/jsconfig.json")) && existsSync(join(app, "mods/one/gpui-kit.d.ts")), "Herdr's own files kept");
  assert.equal(rsyncs(), ran + 1);
  // Output that comes back trimmed reads the same: nothing taken for stale, so no rsync.
  const { realExec } = await import("herdr");
  fake.exec = async (...a) => { const r = await realExec(...a); return { ...r, stdout: r.stdout.trim() }; };
  t.after(() => (fake.exec = null));
  const before = rsyncs();
  await new Syncer().tick(source);
  assert.equal(rsyncs(), before, "the same version both sides: no rsync");
  fake.exec = null;
  // A folder with no mods is refused; one that isn't there, or a machine reached through a command, says so.
  put("empty/.keep", "");
  assert.match((await s.tick({ machine: "dev", folder: "~/empty" })).error, /No mods/);
  assert.match((await new Syncer().tick({ machine: "dev", folder: "~/nowhere" })).error, /no folder/);
  assert.match((await new Syncer().tick({ machine: "wsl", folder: "~/app/mods" })).error, /through a command, not SSH/);
});

test("the trust check sees Herdr's worktrees folder untrusted, and trusting it there keeps the rest of Claude's settings", () => {
  const home = scratch();
  execFileSync("sh", ["-c", `printf '%s' '{"theme":"dark","projects":{"/x":{"hasTrustDialogAccepted":true}}}' > "$HOME/.claude.json"`], { env: { ...process.env, HOME: home } });
  const probe = () => execFileSync(process.execPath, ["-e", checks.TRUSTED], { env: { ...process.env, HOME: home }, encoding: "utf8" }).trim();
  assert.equal(probe(), "no");
  node(home, `const { here } = await import(mod + "/worker/steps.js"); console.log(JSON.stringify(here.trust()));`);
  assert.equal(probe(), "yes");
  const j = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
  assert.equal(j.theme, "dark");
  assert.ok(j.projects["/x"].hasTrustDialogAccepted);
});

test("an untrusted worktrees folder is a warning with Trust it; a trusted one says nothing", () => {
  const p = checkWith({ ...READY, trust: "no" }).find((x) => x.id === "trust");
  assert.equal(p.level, "warn");
  assert.equal(p.action, "trust");
  assert.ok(!checkWith({ ...READY, trust: "yes" }).some((x) => x.id === "trust"));
});

test("GitHub on the mod: the hub's accounts, how giving them to its machines went and where a sign-in stands, all from the hub's State; the mod only starts the sign-in", async () => {
  const { startSignIn, githubStatus } = await import(join(MOD, "github.js"));
  const { followHub } = await import(join(MOD, "hub-state.js"));
  const calls = [];
  // A hub of its own name, so its copy of State is this test's alone.
  fake.shared = { "coordinator.settings": { seen: { machine: "gh-hub", online: true } } };
  fake.appHome = scratch();
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.coordCurrent = ["mini"];
  const state = { seq: 7, github: { accounts: [{ login: "alice", fp: "a", active: true }, { login: "broken", fp: null, active: false }], orgs: {} }, given: { box: { at: "x", error: null, accounts: { alice: { state: "ok" } } } } };
  let events = [{ seq: 8, type: "github.signIn", signIn: { state: "waiting", code: "AB12-CD34", login: null, error: null, at: 1 } }];
  const get = async (path) => (path === "/state" ? { seq: 7, state } : { events: events.filter((e) => e.seq > Number(path.split("=")[1])) });
  // The mod reports what it sees to the hub as State's replication steps (mod-view.js); awaited before this test ends,
  // so it never reaches the next test's hub.
  const real = globalThis.fetch;
  let reported;
  const report = new Promise((r) => (reported = r));
  globalThis.fetch = async (_url, init) => (JSON.parse(init.body).args.join(" ") === "view add" && reported(), { ok: true, status: 200, json: async () => ({ code: 0, stdout: "", stderr: "" }) });
  // State loaded, then the Events after it applied: a step each.
  await followHub(() => {}, { get });
  await followHub(() => {}, { get });
  // Commands to the hub go through its API, where the test answers them.
  fakeHubApi(fake);
  fake.coordCurrent = ["gh-hub"];
  fake.shared = { "coordinator.settings": { seen: { machine: "gh-hub", online: true }, api: { "gh-hub": API("gh-hub") } } };
  fake.exec = async (cmd, args) => {
    const a = (args ?? []).join(" ");
    calls.push(a);
    if (a.includes("github sign-in")) return { code: 0, stdout: JSON.stringify({ code: "AB12-CD34", url: "https://github.com/login/device" }), stderr: "" };
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const st = githubStatus();
  assert.deepEqual(st.accounts, [{ login: "alice", fp: "a", scopes: null, missing: [] }], "an account without a token isn't listed");
  assert.deepEqual(st.machines.box.accounts, { alice: { state: "ok" } });
  assert.equal(st.signIn.code, "AB12-CD34", "the code from State");
  assert.equal((await startSignIn()).code, "AB12-CD34");
  fake.shared = { "coordinator.settings": { seen: { machine: "gh-hub", online: true } } };
  events = [...events, { seq: 9, type: "github.signIn", signIn: { state: "done", code: "AB12-CD34", login: "alice-work", error: null, at: 1 } }];
  await followHub(() => {}, { get });
  assert.equal(githubStatus().signIn.state, "done");
  assert.equal(githubStatus().signIn.login, "alice-work");
  assert.ok(!calls.some((c) => c.includes("github accounts") || c.includes("github given") || c.includes("sign-in-status")), "never asked of the hub: State has them");
  assert.ok(!calls.some((c) => c.includes("receive") || c.includes("github give")), "the mod never sends an account or gives one: the hub does");
  await report;
  globalThis.fetch = real;
  fake.exec = null;
});

test("the mod reaches the hub through its API: a token got through Herdr when it has none, kept on this computer, and a new one when the hub refuses it", async () => {
  const { coord } = await import(join(MOD, "install.js"));
  const real = globalThis.fetch;
  const runs = [];
  let tokens = 0;
  fake.shared = { "coordinator.settings": { seen: { machine: "hub", development: "~/Development", online: true } } };
  fake.coordCurrent = ["hub"];
  // An app folder with this mod in it, so coord's files can be installed from it.
  fake.appHome = scratch();
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.exec = async (cmd, args, opts) => {
    const a = (args ?? []).join(" ");
    runs.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.endsWith(" hub token")) return { code: 0, stdout: JSON.stringify({ url: "http://hub:7787", token: `tok${++tokens}` }), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push([url, init.headers.authorization]);
    if (init.headers.authorization === "Bearer tok1" && seen.length > 1) return { ok: false, status: 401, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ code: 0, stdout: `ran ${JSON.parse(init.body).args.join(" ")}`, stderr: "" }) };
  };
  try {
    assert.equal((await coord(["issue", "ls"])).stdout, "ran issue ls");
    assert.deepEqual(fake.shared["coordinator.settings"].api.hub, { url: "http://hub:7787", token: "tok1" }, "kept on this computer");
    assert.deepEqual(seen[0], ["http://hub:7787/coord", "Bearer tok1"]);
    assert.equal((await coord(["issue", "ls"])).stdout, "ran issue ls", "a refused token is replaced, once");
    assert.equal(fake.shared["coordinator.settings"].api.hub.token, "tok2");
    assert.ok(!runs.some((r) => r.endsWith(" issue ls")), "hub commands never go through Herdr");
  } finally {
    globalThis.fetch = real;
    fake.exec = null;
  }
});

test("the hub's server gone (the hub rebooted, its terminal ended) while this app stays open: State's reads start it through Herdr, at most once every 30 seconds, until it answers", async () => {
  const { hubGet, START_MS } = await import(join(MOD, "install.js"));
  const real = { fetch: globalThis.fetch, now: Date.now };
  const runs = [];
  fake.shared = { "coordinator.settings": { seen: { machine: "rebooted", development: "~/Development", online: true }, api: { rebooted: { url: "https://rebooted.tail.ts.net:7787", token: "tok" } } } };
  fake.coordCurrent = ["rebooted"];
  fake.appHome = scratch();
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.exec = async (cmd, args) => {
    const a = (args ?? []).join(" ");
    runs.push(a);
    if (a.endsWith(" hub url")) return { code: 0, stdout: JSON.stringify({ url: "https://rebooted.tail.ts.net:7787" }), stderr: "" };
    if (a.endsWith(" status")) return { code: 0, stdout: "", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  let serving = false;
  globalThis.fetch = async (url) => {
    if (!serving) throw new TypeError("fetch failed");
    return { ok: true, status: 200, json: async () => ({ seq: 1, state: {} }) };
  };
  const started = () => runs.filter((r) => r.endsWith(" status")).length;
  let now = real.now();
  Date.now = () => now;
  try {
    await assert.rejects(hubGet("/state"), /fetch failed/);
    assert.equal(started(), 1, "its server started through Herdr (coord's status there)");
    await assert.rejects(hubGet("/state"), /fetch failed/);
    assert.equal(started(), 1, "not again within 30 seconds");
    now += START_MS;
    // This start brings it up: asked again at once, and answered.
    fake.exec = async (cmd, args) => {
      const a = (args ?? []).join(" ");
      runs.push(a);
      if (a.endsWith(" status")) serving = true;
      return a.endsWith(" hub url") ? { code: 0, stdout: JSON.stringify({ url: "https://rebooted.tail.ts.net:7787" }), stderr: "" } : { code: 0, stdout: "", stderr: "" };
    };
    assert.deepEqual(await hubGet("/state"), { seq: 1, state: {} }, "started once more after 30 seconds, then answered");
    assert.equal(started(), 2);
    await hubGet("/state");
    assert.equal(started(), 2, "answering, it's never started");
  } finally {
    globalThis.fetch = real.fetch;
    Date.now = real.now;
    fake.exec = null;
  }
});

test("the hub's address moved: the mod, not reached at the address it kept, asks the hub through Herdr, keeps the new one and is answered there; one that didn't move is started", async () => {
  const { coord, hubGet } = await import(join(MOD, "install.js"));
  const real = globalThis.fetch;
  const runs = [];
  fake.shared = { "coordinator.settings": { seen: { machine: "hub", development: "~/Development", online: true }, api: { hub: { url: "http://100.64.0.9:7787", token: "tok" } } } };
  fake.coordCurrent = ["hub"];
  fake.appHome = scratch();
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  let where = "https://hub.tail.ts.net:7787";
  fake.exec = async (cmd, args) => {
    const a = (args ?? []).join(" ");
    runs.push(a);
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.endsWith(" hub url")) return { code: 0, stdout: JSON.stringify({ url: where }), stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push(String(url));
    if (!String(url).startsWith(where)) throw new TypeError("fetch failed");
    return { ok: true, status: 200, json: async () => (String(url).endsWith("/state") ? { seq: 1, state: {} } : { code: 0, stdout: `ran ${JSON.parse(init.body).args.join(" ")}`, stderr: "" }) };
  };
  try {
    assert.equal((await coord(["issue", "ls"])).stdout, "ran issue ls");
    assert.deepEqual(fake.shared["coordinator.settings"].api.hub, { url: "https://hub.tail.ts.net:7787", token: "tok" }, "the new address kept, the token with it");
    assert.deepEqual(seen, ["http://100.64.0.9:7787/coord", "https://hub.tail.ts.net:7787/coord"]);
    where = "https://hub.other.ts.net:7787";
    assert.deepEqual(await hubGet("/state"), { seq: 1, state: {} }, "State's reads follow it too");
    assert.equal(fake.shared["coordinator.settings"].api.hub.url, "https://hub.other.ts.net:7787");
    const asked = runs.filter((r) => r.endsWith(" hub url")).length;
    assert.equal(asked, 2);
    // Not answering where the hub says it is: started, as before.
    globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
    const r = await coord(["issue", "ls"]);
    assert.match(r.stderr, /couldn't reach the hub's API at https:\/\/hub\.other\.ts\.net:7787/);
    assert.ok(runs.filter((x) => x.endsWith(" hub url")).length === asked + 1, "asked once more, then started");
  } finally {
    globalThis.fetch = real;
    fake.exec = null;
  }
});

test("with no hub chosen, a hub command fails saying so, and runs nothing on any machine", async () => {
  const { coord } = await import(join(MOD, "install.js"));
  const { openDoc } = await import(join(MOD, "hub-issues.js"));
  const real = globalThis.fetch;
  const runs = [];
  fake.shared = { "coordinator.settings": { seen: null } };
  fake.exec = async (cmd, args, opts) => (runs.push([opts?.on ?? null, (args ?? []).join(" ")]), { code: 0, stdout: "{}", stderr: "" });
  globalThis.fetch = async (url) => (runs.push(["fetch", String(url)]), { ok: true, status: 200, json: async () => ({ code: 0, stdout: "{}", stderr: "" }) });
  try {
    await assert.rejects(coord(["repos"]), /No hub chosen/);
    await assert.rejects(openDoc("fix-login", "plan"), /No hub chosen/);
    assert.deepEqual(runs, []);
  } finally {
    globalThis.fetch = real;
    fake.exec = null;
  }
});

// The mod reaching a hub (`machine`, null: this computer) whose home is `hub`, its Herdr commands run for real there
// and recorded by kind, and its API answering as `answer` says: { order, done }.
function hubThroughHerdr(t, machine, hub, answer = () => ({ code: 0, stdout: "fine", stderr: "" })) {
  const real = globalThis.fetch;
  const order = [];
  fake.homes[machine ?? ""] = hub;
  fake.shared = { "coordinator.settings": { seen: { machine, development: "~/Development", online: true }, api: { [machine ?? ""]: { url: `http://${machine ?? "localhost"}:7787`, token: "t" } } } };
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.exec = async (cmd, args, opts) => {
    // machine.js sh runs its script as `sh -c <wrapper> sh <PATH> <script> …`.
    const script = String(args?.[4] ?? "");
    if (script.includes('--check "$c"')) order.push("version");
    else if (script === RUN_INSTALL) order.push("install");
    else if ((args ?? []).at(-1) === "status") order.push("status");
    return realExec(cmd, args, opts);
  };
  globalThis.fetch = async (_url, init) => {
    order.push(`api ${JSON.parse(init.body).args.join(" ")}`);
    return { ok: true, status: 200, json: async () => answer() };
  };
  t.after(() => {
    globalThis.fetch = real;
    fake.exec = null;
    delete fake.homes[machine ?? ""];
  });
  return order;
}
const hubCoord = (hub) => join(hub, ".local/share/coordinator");

test("the first call to a hub after the mod loads makes its coord this mod's version through Herdr, then brings its server up on it", async (t) => {
  const { coord } = await import(join(MOD, "install.js"));
  const hub = scratch(t);
  const order = hubThroughHerdr(t, "fresh", hub);
  await coord(["repos"]);
  await coord(["repos"]);
  assert.deepEqual(order, ["version", "install", "status", "api repos", "api repos"], "once per load, before the first call; never through the API");
  assert.equal(readFileSync(join(hubCoord(hub), "current/worker/coord.js"), "utf8"), readFileSync(join(MOD, "worker/coord.js"), "utf8"));
  assert.equal(readFileSync(join(hubCoord(hub), "current/hub/server.js"), "utf8"), readFileSync(join(MOD, "hub/server.js"), "utf8"), "the hub gets hub/ too");
});

test("localhost as the hub: its coord made this mod's version on this computer itself, then its server brought up on it", async (t) => {
  const { coord } = await import(join(MOD, "install.js"));
  const hub = scratch(t);
  const kept = fake.homes[""];
  t.after(() => { fake.homes[""] = kept; });
  const order = hubThroughHerdr(t, null, hub);
  await coord(["repos"]);
  assert.deepEqual(order, ["version", "install", "status", "api repos"], "as any hub: checked, installed, its server up, then asked");
  assert.equal(readFileSync(join(hubCoord(hub), "current/worker/coord.js"), "utf8"), readFileSync(join(MOD, "worker/coord.js"), "utf8"));
  assert.equal(readFileSync(join(hubCoord(hub), "current/hub/server.js"), "utf8"), readFileSync(join(MOD, "hub/server.js"), "utf8"));
});

test("a hub whose coord can't start, or whose copy was damaged, gets this mod's copy again at the next load", async (t) => {
  const { coord } = await import(join(MOD, "install.js"));
  // As the hub was left once: coord's flat files, a new api.js beside an old port.js, so no coord there starts.
  const hub = scratch(t);
  mkdirSync(hubCoord(hub), { recursive: true });
  writeFileSync(join(hubCoord(hub), "api.js"), 'import { compactTool } from "./port.js";\n');
  writeFileSync(join(hubCoord(hub), "port.js"), "export const x = 1;\n");
  const broken = hubThroughHerdr(t, "broken", hub);
  await coord(["repos"]);
  assert.deepEqual(broken.slice(0, 2), ["version", "install"]);
  const ran = execFileSync(join(hubCoord(hub), "bin/coord"), ["hub", "key"], { env: env(hub), encoding: "utf8" });
  assert.match(ran, /^ssh-ed25519 /, "coord starts there again");
  // Damaged since: the next load (another name for the same hub) finds it and installs it whole again.
  writeFileSync(join(hubCoord(hub), "current/worker/steps.js"), "broken");
  const damaged = hubThroughHerdr(t, "broken-again", hub);
  await coord(["repos"]);
  assert.deepEqual(damaged.slice(0, 2), ["version", "install"]);
  assert.equal(readFileSync(join(hubCoord(hub), "current/worker/steps.js"), "utf8"), readFileSync(join(MOD, "worker/steps.js"), "utf8"));
});

test("a hub on a newer version than this mod's is left alone: nothing is sent, and its heading says this app's mod needs updating", async (t) => {
  const { coord } = await import(join(MOD, "install.js"));
  const { checksOf } = await import(join(MOD, "check.js"));
  const hub = scratch(t);
  const order = hubThroughHerdr(t, "newer", hub);
  const mine = JSON.parse(readFileSync(join(appMods(), "coordinator/shared/version.json"), "utf8"));
  mkdirSync(join(hubCoord(hub), "versions/x/shared"), { recursive: true });
  writeFileSync(join(hubCoord(hub), "versions/x/shared/version.json"), JSON.stringify({ ...mine, version: mine.version + 1 }));
  execFileSync("ln", ["-s", "versions/x", join(hubCoord(hub), "current")]);
  await assert.rejects(coord(["repos"]), /older than the hub's/);
  assert.deepEqual(order, ["version"], "nothing staged, installed or asked of the hub");
  const problem = checksOf("newer").problems.find((p) => p.id === "mod-old");
  assert.match(problem.say, new RegExp(`version ${mine.version}, older than the hub's version ${mine.version + 1}`));
  assert.equal(problem.level, "error");
});

// Mod sync of the coordinator mod from u@dev's ~/m, its rsync answered by `rsync()`; the other calls to Herdr go to
// `rest`. The mod's version there is never this one's, so it's always stale.
function syncingCoordinator(t, rest, rsync) {
  fake.hc = async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "dev", target: "u@dev" }] }), stderr: "" });
  t.after(() => (fake.hc = null));
  fake.exec = async (cmd, args, opts) => {
    if (cmd === "rsync") return rsync();
    if (opts?.on === "dev" && String(args?.[1]).includes("version.json")) return { code: 0, stdout: 'coordinator\t{"version":999999}\n', stderr: "" };
    return rest(cmd, args, opts);
  };
}

test("a Mod sync cut off by the reload it causes never holds the hub's update: coord is copied there at once", async (t) => {
  const { Syncer } = await import(join(MOD, "sync.js"));
  const { coord } = await import(join(MOD, "install.js"));
  const hub = scratch(t);
  const order = hubThroughHerdr(t, "cut-off", hub);
  const rest = fake.exec;
  // The reload ends the sync while its rsync writes: it never returns.
  let cut;
  const never = new Promise((r) => (cut = r));
  let writing;
  const started = new Promise((r) => (writing = r));
  syncingCoordinator(t, rest, () => (writing(), never));
  t.after(() => cut({ code: 1, stdout: "", stderr: "cut off" }));
  new Syncer().tick({ machine: "dev", folder: "~/m" });
  await started;
  // The clock stands still meanwhile, so a hold that ends with time would never end.
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  await coord(["repos"]);
  assert.deepEqual(order, ["version", "install", "status", "api repos"], "copied and installed while the sync's mark would have held it");
  assert.equal(readFileSync(join(hubCoord(hub), "current/worker/coord.js"), "utf8"), readFileSync(join(MOD, "worker/coord.js"), "utf8"));
});

test("a copy read while Mod sync writes it, part old and part new, is refused by the hub's installer, and the next call copies it whole", async (t) => {
  const { coord } = await import(join(MOD, "install.js"));
  const hub = scratch(t);
  const order = hubThroughHerdr(t, "torn", hub);
  // The app's mod as a sync leaves it halfway: one of worker/'s files new, version.json still the old one's.
  rmSync(join(fake.appHome, "mods"));
  const mine = join(fake.appHome, "mods/coordinator");
  mkdirSync(mine, { recursive: true });
  for (const f of ["shared", "worker", "hub"]) execFileSync("cp", ["-R", join(appMods(), "coordinator", f), join(mine, f)]);
  const steps = join(mine, "worker/steps.js");
  const whole = readFileSync(steps, "utf8");
  writeFileSync(steps, `${whole}\n// newer\n`);
  await assert.rejects(coord(["repos"]), /isn't whole: its worker\/ isn't version/);
  assert.ok(!existsSync(join(hubCoord(hub), "current")), "nothing installed");
  writeFileSync(steps, whole);
  await coord(["repos"]);
  assert.deepEqual(order, ["version", "install", "version", "install", "status", "api repos"]);
  assert.equal(readFileSync(join(hubCoord(hub), "current/worker/steps.js"), "utf8"), whole);
});

test("Mod sync keeps the mod's copy of State just before it reloads the coordinator mod; the new load draws it, marked updating, until the hub's State replaces it", async (t) => {
  const { Syncer } = await import(join(MOD, "sync.js"));
  const hs = await import(join(MOD, "hub-state.js"));
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.shared["coordinator.settings"] = { seen: { machine: "keep", online: true } };
  const state = { seq: 7, seen: { "api@fix": "1" } };
  await hs.followHub(() => {}, { get: async (path) => (path === "/state" ? { seq: 7, state } : { events: [] }) });
  // A sync of another mod alone keeps nothing; one of the coordinator mod keeps State before its files land.
  let kept = null;
  syncingCoordinator(t, realExec, () => ((kept = fake.shared["coordinator.keptState"]), { code: 0, stdout: ">f.st...... main.js\n", stderr: "" }));
  assert.equal((await new Syncer().tick({ machine: "dev", folder: "~/m" })).error, null);
  assert.deepEqual([kept?.key, kept?.seq, kept?.state], ["keep", 7, state], "kept before rsync changed the mod");
  // The reload: a fresh copy of the module, its State drawn from what was kept while the hub is updated.
  const fresh = await import(`${join(MOD, "hub-state.js")}?reloaded`);
  let copy;
  let answer;
  const answered = new Promise((r) => (answer = r));
  const get = async (path, { copying } = {}) => {
    copying?.();
    copy = path;
    await answered;
    return { seq: 9, state: { seq: 9, seen: { "api@fix": "2" } } };
  };
  const step = fresh.followHub(() => {}, { get });
  assert.deepEqual(fresh.hubState(), state, "the kept State, drawn at once");
  assert.deepEqual([copy, fresh.hubStatus().updating], ["/state", true], "State loaded whole from the hub, updating meanwhile");
  answer();
  await step;
  assert.deepEqual([fresh.hubState().seen, fresh.hubStatus().updating], [{ "api@fix": "2" }, false], "the hub's State replaces it");
  assert.equal(fake.shared["coordinator.keptState"], null, "and what was kept is let go");
});

test("a load of State answered after a newer one landed never moves the copy back, so Events asked from the newer one still apply", async () => {
  fake.shared["coordinator.settings"] = { seen: { machine: "race", online: true } };
  const hs = await import(`${join(MOD, "hub-state.js")}?race`);
  const answers = [];
  const get = (path) => new Promise((resolve) => answers.push({ path, resolve }));
  // A load stuck out (a dead connection), and the one asked again in its place, answered first.
  const older = hs.followHub(() => {}, { get });
  const newer = hs.followHub(() => {}, { get });
  answers[1].resolve({ seq: 7, state: { seq: 7, seen: { a: "7" } } });
  await newer;
  // The next step asks for the Events after the newer load's; the stuck load answers meanwhile with what it read before.
  const next = hs.followHub(() => {}, { get });
  assert.equal(answers[2].path, "/events?after=7");
  answers[0].resolve({ seq: 5, state: { seq: 5, seen: { a: "5" } } });
  await older;
  assert.equal(hs.hubState().seq, 7, "the older load's State is let go");
  answers[2].resolve({ events: [{ seq: 8, type: "message.seen", slot: "a", at: "8" }] });
  await next;
  assert.deepEqual([hs.hubState().seq, hs.hubState().seen, hs.hubStatus().behind], [8, { a: "8" }, false], "the Events apply, no gap");
});

test("a hub whose server isn't answering is started through Herdr, once; one restarting on new code says to try again", async () => {
  const { coord } = await import(join(MOD, "install.js"));
  const real = globalThis.fetch;
  const order = [];
  fake.shared = { "coordinator.settings": { seen: { machine: "down", development: "~/Development", online: true }, api: { down: { url: "http://down:7787", token: "t" } } } };
  fake.coordCurrent = ["down"];
  fake.appHome = scratch();
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  let up = false;
  let restarting = 1;
  fake.exec = async (cmd, args) => {
    const a = (args ?? []).join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (a.endsWith(" status")) { order.push("status through Herdr"); up = true; }
    if (a.endsWith(" hub url")) { order.push("address through Herdr"); return { code: 0, stdout: JSON.stringify({ url: "http://down:7787" }), stderr: "" }; }
    return { code: 0, stdout: "", stderr: "" };
  };
  globalThis.fetch = async (_url, init) => {
    const what = JSON.parse(init.body).args.join(" ");
    order.push(`${what} ${up ? "up" : "down"}`);
    if (!up) throw new Error("connection refused");
    if (what === "repos" && restarting-- > 0) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ code: 0, stdout: "fine", stderr: "" }) };
  };
  try {
    assert.match((await coord(["repos"])).stderr, /restarting on new code; try again/);
    assert.deepEqual(order, ["repos down", "address through Herdr", "status through Herdr", "repos up"], "its address unmoved, started once through Herdr");
    assert.equal((await coord(["repos"])).stdout, "fine", "and answering when tried again");
  } finally {
    globalThis.fetch = real;
    fake.exec = null;
    fake.coordCurrent = [];
  }
});

test("machines the user switched on are brought under the hub: the hub's key added there, its host keys given to the hub", async () => {
  const { bringUnder } = await import(join(MOD, "hub-machines.js"));
  const real = globalThis.fetch;
  fake.machines = [{ name: null, layout: "ready" }, { name: "hub", layout: "ready" }, { name: "box", layout: "ready" }, { name: "far", layout: "connecting" }, { name: "wsl", layout: "ready" }, { name: "old", layout: "ready" }, { name: "media", layout: "ready" }];
  fake.shared = { "coordinator.settings": { seen: { machine: "hub", development: "~/Development", online: true }, api: { hub: API("hub") } } };
  fake.coordCurrent = ["hub"];
  fake.hc = async () => ({ code: 0, stdout: JSON.stringify({ machines: [{ name: "hub", target: "u@hub" }, { name: "box", target: "u@box" }, { name: "wsl", target: "wsl", via: "wsl.exe -e sh -c" }, { name: "old", target: "u@old" }] }), stderr: "" });
  const onBox = [];
  fake.exec = async (cmd, args, opts) => {
    const a = (args ?? []).join(" ");
    if (a.includes("printenv")) return { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" };
    if (opts?.on) onBox.push([opts.on, a]);
    if (a.includes("ssh_host_")) return { code: 0, stdout: "ssh-ed25519 AAAAhost root@box\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const { args, input } = JSON.parse(init.body);
    calls.push([args.join(" "), input]);
    const out =
      args[0] === "hub" ? { key: "ssh-ed25519 AAAAhub coordinator-hub@hub" }
      : args[1] === "ls" ? { machines: [{ name: "old", target: "u@old" }] }
      : args[1] === "add" ? { name: args[2], added: true, changed: ["coord.js"] }
      : args[1] === "rm" ? { name: args[2], removed: true }
      : { box: { changed: ["coord.js"] }, old: { changed: [] } };
    return { ok: true, status: 200, json: async () => ({ code: 0, stdout: JSON.stringify(out), stderr: "" }) };
  };
  try {
    assert.deepEqual(await bringUnder([]), {}, "none switched on: nothing touched");
    assert.deepEqual(calls, []);
    const r = await bringUnder(["box", "far", "wsl", "old"]);
    assert.deepEqual(Object.keys(r).sort(), ["box", "old", "wsl"]);
    assert.deepEqual(r.box, { name: "box", added: true, changed: ["coord.js"] });
    assert.deepEqual(r.old, { changed: [] }, "already under the hub: only kept current");
    assert.match(r.wsl.error, /through a command/);
    assert.ok(onBox.some(([m, a]) => m === "box" && a.includes("authorized_keys") && a.includes("ssh-ed25519 AAAAhub coordinator-hub@hub")), "the hub's key added on the machine");
    assert.ok(!onBox.some(([m]) => m === "hub" || m === "far" || m === "media"), "the hub, machines out of reach, and machines not switched on are left alone");
    assert.deepEqual(calls.find(([c]) => c.startsWith("machine add")), ["machine add box u@box", "ssh-ed25519 AAAAhost root@box\n"]);
  } finally {
    globalThis.fetch = real;
    fake.exec = null;
    fake.hc = null;
    fake.coordCurrent = [];
    fake.machines = [{ name: null, layout: "ready" }];
  }
});

test("a start's machine: one of those agents run on, preset to the last picked, else the first; none switched on, none", () => {
  assert.equal(slots.presetMachine({ machines: ["box", "far"], last_machine: "far" }), "far");
  assert.equal(slots.presetMachine({ machines: ["box", "far"], last_machine: "gone" }), "box", "a last pick switched off since isn't preset");
  assert.equal(slots.presetMachine({ machines: [] }), null);
});

test("the mod's copy of State: loaded once, kept current from the hub's Events, behind but kept while the hub can't answer, and caught up after", async (t) => {
  const hs = await import(join(MOD, "hub-state.js"));
  const { apply, empty } = await import(join(MOD, "shared/state.js"));
  fake.appHome = scratch(t);
  fake.shared["coordinator.settings"] = { seen: { machine: "mini", online: true } };
  let hubSide = empty();
  const log = [];
  const append = (e) => {
    const ev = { at: "t", ...e, seq: hubSide.seq + 1 };
    hubSide = apply(hubSide, ev);
    log.push(ev);
  };
  append({ type: "repos.set", repos: ["org/api", "org/web", "org/db", "org/x"] });
  append({ type: "message.seen", slot: "api@fix", at: "1" });
  let down = false;
  let gone = false;
  const asked = [];
  const get = async (path) => {
    asked.push(path);
    if (down) throw new Error("out of reach");
    if (path === "/state") return { seq: hubSide.seq, state: hubSide };
    const after = Number(path.split("=")[1]);
    return { events: gone ? null : log.filter((e) => e.seq > after) };
  };
  let changes = 0;
  const step = () => hs.followHub(() => changes++, { get });
  await step();
  assert.deepEqual(hs.hubState().seen, { "api@fix": "1" }, "loaded");
  assert.deepEqual(asked, ["/state"], "loading State is a step of its own, told at once");
  await step();
  assert.deepEqual(asked, ["/state", "/events?after=2"]);
  append({ type: "message.seen", slot: "web@fix", at: "2" });
  await step();
  assert.equal(hs.hubState().seen["web@fix"], "2", "an Event applied");
  assert.ok(!asked.slice(2).includes("/state"), "never asked for State again while current");
  down = true;
  await step();
  assert.deepEqual([hs.hubStatus().behind, hs.hubState().seen["web@fix"]], [true, "2"], "the hub away: behind, still drawing what it has");
  down = false;
  append({ type: "message.seen", slot: "db@fix", at: "3" });
  await step();
  assert.deepEqual([hs.hubStatus().behind, hs.hubState().seen["db@fix"]], [false, "3"], "caught up");
  gone = true;
  append({ type: "message.seen", slot: "x@fix", at: "4" });
  await step();
  await step();
  gone = false;
  assert.equal(hs.hubState().seen["x@fix"], "4", "Events gone from the log: State loaded again");
  assert.ok(changes >= 4);
});

test("the mod's copy of State is kept in memory only: a fresh copy reads nothing on this computer and writes nothing there", async (t) => {
  // A module of its own, so it starts as a fresh copy does.
  const hs = await import(`${join(MOD, "hub-state.js")}?memory-only`);
  fake.appHome = scratch(t);
  fake.shared["coordinator.settings"] = { seen: { machine: "mini", online: true } };
  mkdirSync(join(fake.appHome, "coordinator"));
  writeFileSync(join(fake.appHome, "coordinator/hub-state.json"), JSON.stringify({ key: "mini", seq: 1, state: { seq: 1, seen: { old: "1" } } }));
  let down = true;
  const get = async (path) => {
    if (down) throw new Error("out of reach");
    return path === "/state" ? { seq: 1, state: { seq: 1, seen: { "api@fix": "2" } } } : { events: [] };
  };
  await hs.followHub(() => {}, { get });
  assert.equal(hs.hubState(), null, "nothing from a file: no State until the hub answers");
  down = false;
  await hs.followHub(() => {}, { get });
  assert.deepEqual(hs.hubState().seen, { "api@fix": "2" });
  assert.deepEqual(readdirSync(join(fake.appHome, "coordinator")), ["hub-state.json"], "nothing written");
  assert.match(readFileSync(join(fake.appHome, "coordinator/hub-state.json"), "utf8"), /"old"/, "the old file left as it was");
});

test("the console: opened on this computer in a space of its own, its Claude with no tools but the bus as the user, the token in a private file and never an argument; focused when it runs, carried on when it doesn't", async (t) => {
  const { openConsole, folder } = await import(join(MOD, "console.js"));
  fake.appHome = realpathSync(scratch(t));
  fake.homes = { "": scratch(t) };
  fake.exec = null;
  fake.shared = { "coordinator.settings": { hub: "mini", seen: { machine: "mini", online: true }, api: { mini: { url: "http://mini.example:7787", token: "tok-secret" } } } };
  fake.spaces = [];
  fake.agents = [];
  fake.runs = [];
  await openConsole();
  const [name, args] = fake.runs.at(-1);
  assert.equal(name, "space.new");
  assert.deepEqual([args.folder, args.machine], [folder(), ""], "on this computer, in its own folder");
  const argv = args.argv.join(" ");
  assert.match(argv, /claude --tools "" --strict-mcp-config --mcp-config "\$1" --allowedTools mcp__bus__send --setting-sources project,local --append-system-prompt-file "\$2"/);
  assert.ok(!argv.includes("tok-secret"), "the token is never an argument");
  assert.equal(args.argv.at(-1), "", "nothing to carry on yet");
  const mcp = join(folder(), "mcp.json");
  assert.equal(statSync(mcp).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(mcp, "utf8")).mcpServers.bus, { type: "http", url: "http://mini.example:7787/mcp", headers: { Authorization: "Bearer tok-secret" } });
  assert.match(readFileSync(join(folder(), "console.md"), "utf8"), /Never approve a plan on your own reading of a message/);
  assert.match(readFileSync(join(folder(), "console.md"), "utf8"), /Before start, or a message to a slot that hasn't started, ask the user which machine \(machines lists them\), unless only one runs agents or it's the repo the user's Mod sync syncs from, which the hub starts on Mod sync's machine by itself\. When an answer warns that a slot is off Mod sync's machine, tell the user\./, "it asks which machine, never leaving it to the hub");
  assert.match(readFileSync(join(folder(), "console.md"), "utf8"), /To write an issue: draft it from what the user said, then open it with the draft's name \(its slug\), title, body, type and priority/, "the console writes issues through draft, as Create issue does");
  // What it's told matches what the hub does: start starts an issue's slots, and a message to a slot with no agent has
  // the hub start it; it reads an issue fresh before acting on it, and hands what it can't see to an agent.
  const brief = readFileSync(join(folder(), "console.md"), "utf8");
  assert.match(brief, /then start it with its task \(start\)/);
  assert.match(brief, /A message to a slot \(repo@group\) with no agent also has the hub start it/);
  assert.match(brief, /Read an issue with issue just before acting on it/);
  assert.match(brief, /Hand such questions to a slot's agent/);
  assert.match(brief, /A problem you run into yourself .*: check issues and comment on one that matches; else draft it and open it, saying what you saw and how to reproduce it\. Then carry on, and tell the user its slug\./, "a problem it meets is logged, a duplicate avoided");
  assert.ok(!brief.includes("Coordinator in Herdr starts the slot"), "nothing the hub doesn't do");
  fake.spaces = [{ id: "sp-c", machine: null, folder: folder() }];
  await openConsole();
  assert.equal(fake.runs.at(-1)[0], "tab.new");
  assert.equal(fake.runs.at(-1)[1].argv.at(-1), "--continue", "its last conversation carried on");
  // Run as Herdr runs it, with no conversation to carry on (the last start ended before saving one): a fresh one.
  const bin = join(fake.appHome, "bin");
  mkdirSync(bin, { recursive: true });
  const log = join(fake.appHome, "claude.log");
  writeFileSync(join(bin, "claude"), `#!/bin/sh\necho "$*" | grep -o -- '--continue' >> "${log}" || echo fresh >> "${log}"\ncase "$*" in *--continue*) echo "No conversation found to continue" >&2; exit 1 ;; esac\n`);
  chmodSync(join(bin, "claude"), 0o755);
  const [cmd, ...rest] = fake.runs.at(-1)[1].argv;
  execFileSync(cmd, rest, { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, stdio: "ignore" });
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), ["--continue", "fresh"], "tried to carry on, then started afresh");
  fake.agents = [{ space: "sp-c", pane: "p-c", address: "t9" }];
  await openConsole();
  assert.deepEqual(fake.runs.at(-1), ["pane.focus", { pane: "p-c" }], "running: focused");
  fake.spaces = [];
  fake.agents = [];
});

test("the mod's work at load is timed in Herdr's log: each step once per load, with how long it took and when it ended", async () => {
  const { timed } = await import(join(MOD, "timing.js"));
  const lines = [];
  const log = console.log;
  console.log = (line) => lines.push(line);
  try {
    assert.equal(await timed("step a", async () => 7), 7);
    await timed("step a", async () => 8);
    await assert.rejects(timed("step b", async () => { throw new Error("out of reach"); }));
  } finally {
    console.log = log;
  }
  assert.equal(lines.length, 2, "once per step");
  assert.match(lines[0], /^coordinator load: step a took \d+ms, done \d+ms after load$/);
  assert.match(lines[1], /^coordinator load: step b took/, "a step that fails is timed too");
});
