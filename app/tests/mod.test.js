// The mod's own logic under the fake Herdr: hubs, the setup check, repos and worktrees, run with real
// shells and git in each machine's scratch home.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, realpathSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fake, realExec } from "herdr";
import { scratch, makeRepo, env, MOD } from "./helpers.js";
import { execFileSync } from "node:child_process";

const hub = await import(join(MOD, "hub.js"));
const machine = await import(join(MOD, "machine.js"));
const check = await import(join(MOD, "check.js"));
const slots = await import(join(MOD, "slots.js"));
const repoMod = await import(join(MOD, "repos.js"));
const install = await import(join(MOD, "install.js"));

beforeEach(() => {
  Object.assign(fake, { exec: null, runs: [], notes: [], shared: {}, knownAgents: null, spaces: [], agents: [] });
});

test("a machine becomes a hub, keeps its settings, and comes back as it was after being switched off", async (t) => {
  fake.homes = { a: scratch(t), b: scratch(t) };
  fake.machines = [{ name: "a", layout: "ready" }, { name: "b", layout: "ready" }];
  assert.deepEqual((await hub.probeMachines()).map((m) => [m.machine, m.hub]), [["a", null], ["b", null]]);
  await hub.switchHub("a", true);
  await hub.writeHubSettings("a", { development: "~/Dev" });
  await assert.rejects(hub.writeHubSettings("b", { development: "x" }), /isn't a hub/);
  assert.deepEqual((await hub.probeMachines())[0].hub, { development: "~/Dev", throttle: true });
  await hub.writeHubSettings("a", { throttle: false });
  assert.deepEqual((await hub.probeMachines())[0].hub, { development: "~/Dev", throttle: false }, "one setting changed, the rest kept");
  await hub.switchHub("a", false);
  assert.equal((await hub.probeMachines())[0].hub, null);
  await hub.switchHub("a", true);
  assert.deepEqual((await hub.probeMachines())[0].hub, { development: "~/Dev", throttle: false });
});

test("commands run with the PATH the user's own shell sets", async (t) => {
  fake.homes = { m: scratch(t) };
  fake.exec = (cmd, args, opts) => (args.join(" ").includes("printenv PATH") ? { code: 0, stdout: "/bin/zsh\nnoise from .zshrc\n/opt/tools/bin:/usr/bin:/bin\n", stderr: "" } : realExec(cmd, args, opts));
  machine.forgetPath("m");
  const r = await machine.sh("m", 'printf "%s|%s" "$PATH" "$1"', ["two words"]);
  assert.match(r.stdout, /^\/opt\/tools\/bin:/);
  assert.match(r.stdout, /\|two words$/);
  assert.equal((await machine.userShell("m")).shell, "/bin/zsh");
});

// The check's answers, from what the machine reports.
async function checkWith(report, claude = null) {
  fake.exec = (cmd, args) => (args.join(" ").includes("printenv PATH") ? { code: 0, stdout: "/bin/zsh\n/usr/bin\n", stderr: "" } : { code: 0, stdout: Object.entries(report).map(([k, v]) => `${k}\t${v}`).join("\n"), stderr: "" });
  fake.knownAgents = async () => (claude === null ? [] : [{ key: "claude", installed: claude }]);
  machine.forgetPath("m");
  return check.checkMachine("m", "~/Development");
}
const READY = { os: "Darwin", shell: "zsh", brew: "yes", home: "/Users/u", node: "v22.1.0", git: "/usr/bin/git", claude: "/u/.local/bin/claude", hc: "/u/.local/bin/hc", gh: "ok", gh_user: "someone" };

test("a ready machine has nothing to fix and reports its GitHub account", async () => {
  const p = await checkWith(READY, true);
  assert.deepEqual(p.map((x) => x.id), []);
  assert.equal(p.github, "someone");
});

test("macOS without Homebrew: Homebrew is offered once, with its shellenv, then brew alone", async () => {
  const p = await checkWith({ ...READY, brew: "", node: "", gh: "" }, true);
  const node = p.find((x) => x.id === "node");
  const gh = p.find((x) => x.id === "gh");
  assert.match(node.cmd, /install\.sh.*brew shellenv.*brew install node/);
  assert.equal(gh.cmd, "brew install gh");
  assert.equal(gh.action, undefined, "installed, it gets the accounts by itself");
});

test("Linux and WSL: the package manager's own command, nvm for Node", async () => {
  const wsl = await checkWith({ ...READY, os: "Linux", brew: "", wsl: "yes", pm: "apt-get", node: "", git: "" }, true);
  assert.match(wsl.find((x) => x.id === "node").cmd, /nvm install 22/);
  assert.match(wsl.find((x) => x.id === "node").fix, /WSL packages/);
  assert.equal(wsl.find((x) => x.id === "git").cmd, "sudo apt-get install -y git");
  const arch = await checkWith({ ...READY, os: "Linux", brew: "", pm: "pacman", gh: "" }, true);
  assert.equal(arch.find((x) => x.id === "gh").cmd, "sudo pacman -S --noconfirm github-cli");
});

test("Claude is as Herdr sees it; installed but off PATH says how to put it on", async () => {
  assert.equal((await checkWith(READY, false)).find((x) => x.id === "claude")?.cmd, "curl -fsSL https://claude.ai/install.sh | bash");
  const off = await checkWith({ ...READY, claude: "", claude_at: "/Users/u/.local/bin/claude" }, null);
  assert.equal(off.find((x) => x.id === "claude").cmd, `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`);
});

test("gh signed out on a hub points to Settings, GitHub, no command", async () => {
  const gh = (await checkWith({ ...READY, gh: "nologin" }, true)).find((x) => x.id === "gh");
  assert.equal(gh.cmd, null);
  assert.equal(gh.action, "github");
});

test("a hub that isn't ready refuses work, naming what it lacks", async () => {
  await checkWith({ ...READY, node: "" }, true);
  await check.recheck("m", "~/Development");
  await assert.rejects(check.ready("m", "~/Development"), /isn't ready: Node isn't installed/);
});

test("a hub never checked is checked before work starts on it", async () => {
  fake.shared = {};
  await checkWith({ ...READY, git: "" }, true);
  fake.shared = {};
  await assert.rejects(check.ready("m", "~/Development"), /isn't ready: git isn't installed/);
  assert.ok(check.checksOf("m"));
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

test("repos are listed from the development folder, empty before there is one", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  fake.exec = null;
  machine.forgetPath("m");
  assert.deepEqual((await repoMod.listRepos("m", "~/Development")).repos, []);
  makeRepo(home, "demo");
  const { base, repos } = await repoMod.listRepos("m", "~/Development");
  assert.equal(base, join(home, "Development/repos"));
  assert.deepEqual(repos, ["org/demo"]);
});

test("starting a slot makes its worktree where Herdr puts them and opens its space with the agent", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  makeRepo(home, "demo");
  fake.shared["coordinator.checks"] = { m: { problems: [], at: 0 } };
  machine.forgetPath("m");
  const { base } = await repoMod.listRepos("m", "~/Development");
  // coord's install runs on the machine too: give it the mod's files.
  fake.appHome = join(MOD, "../..");
  assert.equal(await slots.startSlot("m", base, "org/demo", "t1"), "started");
  assert.ok(existsSync(join(home, ".herdr/worktrees/demo/t1/.git")));
  const [name, args] = fake.runs.at(-1);
  assert.equal(name, "space.new");
  assert.equal(args.folder, join(home, ".herdr/worktrees/demo/t1"));
  assert.equal(args.argv.join(" "), 'sh -c PATH="$HOME/.local/share/coordinator/bin:$PATH"; exec coord agent "$@" sh');
});

test("removing a slot says what would be lost, closes its space, and deletes its worktree, keeping the branch", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  machine.forgetPath("m");
  makeRepo(home, "demo");
  const path = join(home, ".herdr/worktrees/demo/t1");
  execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "worktree", "add", "-q", "-b", "t1", path], { env: env(home) });
  execFileSync("sh", ["-c", "git commit -q --allow-empty -m local && echo x > new.txt"], { cwd: path, env: env(home) });
  const state = await slots.slotState("m", path);
  assert.deepEqual([state.dirty, state.unpushed], [1, 1]);
  assert.equal(state.main, realpathSync(join(home, "Development/repos/org/demo")));
  await slots.removeSlot("m", { id: "sp9", folder: path }, state);
  assert.deepEqual(fake.runs.at(-1), ["space.close", { id: "sp9", confirmed: true }]);
  assert.ok(!existsSync(path));
  assert.match(execFileSync("git", ["-C", state.main, "branch", "--list", "t1"], { encoding: "utf8" }), /t1/);
  assert.deepEqual(await slots.slotState("m", path), { gone: true });
});

test("a new slot's branch starts from origin's latest default branch, not a checkout that's moved on locally", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  machine.forgetPath("m");
  const checkout = makeRepo(home, "demo");
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "local only"], { cwd: checkout, env: env(home) });
  const originMain = execFileSync("git", ["rev-parse", "origin/main"], { cwd: checkout, encoding: "utf8" }).trim();
  fake.shared["coordinator.checks"] = { m: { problems: [], at: 0 } };
  fake.appHome = join(MOD, "../..");
  const { base } = await repoMod.listRepos("m", "~/Development");
  await slots.startSlot("m", base, "org/demo", "t2");
  const slotHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: join(home, ".herdr/worktrees/demo/t2"), encoding: "utf8" }).trim();
  assert.equal(slotHead, originMain);
});

test("two orgs' repos of one name are refused, since their worktrees would share a folder", async (t) => {
  const home = scratch(t);
  fake.homes = { m: home };
  machine.forgetPath("m");
  makeRepo(home, "api");
  execFileSync("sh", ["-c", `mkdir -p "${home}/Development/repos/other" && git clone -q "${home}/remotes/api.git" "${home}/Development/repos/other/api"`], { env: env(home) });
  fake.shared["coordinator.checks"] = { m: { problems: [], at: 0 } };
  await assert.rejects(slots.startIssue("m", "~/Development", { slug: "t3", repos: ["api"] }), /Two repos are named api \(org\/api, other\/api\)/);
});


test("opening a document copies that version's files from the hub into the app's folder, then opens its page here", async (t) => {
  const home = scratch(t);
  const app = scratch(t);
  fake.homes = { m: home };
  fake.appHome = app;
  machine.forgetPath("m");
  execFileSync("sh", ["-c", `mkdir -p "${home}/.local/state/coordinator/hub" "${home}/site/css" && echo '<p>plan</p>' > "${home}/site/index.html" && echo 'p{}' > "${home}/site/css/a.css"`]);
  const coordJs = join(MOD, "coord.js");
  execFileSync("node", [coordJs, "issue", "new", "fix-login", "Fix login"], { env: env(home) });
  execFileSync("node", [coordJs, "doc", "publish", join(home, "site"), "--name", "plan", "--issue", "fix-login"], { env: env(home) });
  // The mod installs coord on the hub from its own folder: this checkout's.
  execFileSync("sh", ["-c", `mkdir -p "${app}/mods" && ln -s "${MOD}" "${app}/mods/coordinator"`]);
  const opened = [];
  fake.exec = (cmd, args, opts) => {
    if (cmd === "open" || cmd === "xdg-open") return opened.push(args[0]), { code: 0, stdout: "", stderr: "" };
    if (args.join(" ").includes("printenv")) return { code: 0, stdout: `/bin/sh\n${env(home).PATH}\n`, stderr: "" };
    return realExec(cmd, args, opts);
  };
  const hubIssues = await import(join(MOD, "hub-issues.js"));
  const into = await hubIssues.openDoc("m", "fix-login", "plan");
  assert.equal(readFileSync(join(into, "index.html"), "utf8"), "<p>plan</p>\n");
  assert.equal(readFileSync(join(into, "css/a.css"), "utf8"), "p{}\n");
  assert.deepEqual(opened, [`file://${into}/index.html`]);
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
  execFileSync("sh", ["-c", `printf 'console.log("ran", process.argv[2])' > ${join(dir, "coord.js")}`]);
  const out = execFileSync(shim, ["hi"], { env: { PATH: "/usr/bin:/bin", SHELL: login, HOME: dir }, encoding: "utf8" });
  assert.equal(out.trim(), "ran hi");
});

test("Mod sync mirrors each mod and the layouts from the folder there, removes what's gone, and retires the old mod", async () => {
  const { Syncer, syncStatus } = await import(join(MOD, "sync.js"));
  const dev = scratch();
  const app = scratch();
  const put = (path, text) => execFileSync("sh", ["-c", `mkdir -p "$(dirname "$1")" && printf %s "$2" > "$1"`, "sh", join(dev, path), text]);
  put("app/mods/one/main.js", "export default 1;");
  put("app/mods/one/extra.svg", "<svg/>");
  put("app/layouts/main.json", "{}");
  execFileSync("mkdir", ["-p", join(app, "mods/mod-sync")]);
  Object.assign(fake, { appHome: app, homes: { dev }, layout: { id: "root", children: [{ id: "coordinator" }] } });
  const s = new Syncer();
  const st = await s.tick({ machine: "dev", folder: "~/app/mods" });
  assert.equal(st.error, null);
  assert.equal(readFileSync(join(app, "mods/one/main.js"), "utf8"), "export default 1;");
  assert.equal(readFileSync(join(app, "layouts/main.json"), "utf8"), "{}");
  assert.deepEqual(Object.keys(st.mods).sort(), ["=layouts", "one"]);
  assert.ok(!existsSync(join(app, "mods/mod-sync")));
  execFileSync("rm", [join(dev, "app/mods/one/extra.svg")]);
  await s.tick({ machine: "dev", folder: "~/app/mods" });
  assert.ok(!existsSync(join(app, "mods/one/extra.svg")));
  const bad = await new Syncer().tick({ machine: "dev", folder: "~/nowhere" });
  assert.match(bad.error, /no folder/);
  assert.equal(syncStatus().from, "dev:~/nowhere");
});

test("the trust check sees Herdr's worktrees folder untrusted, and Trust it trusts it, keeping the rest of Claude's settings", () => {
  const home = scratch();
  execFileSync("sh", ["-c", `printf '%s' '{"theme":"dark","projects":{"/x":{"hasTrustDialogAccepted":true}}}' > "$HOME/.claude.json"`], { env: { ...process.env, HOME: home } });
  const probe = () => execFileSync(process.execPath, ["-e", check.TRUSTED], { env: { ...process.env, HOME: home }, encoding: "utf8" }).trim();
  assert.equal(probe(), "no");
  execFileSync("sh", ["-c", check.TRUST], { env: { ...process.env, HOME: home } });
  assert.equal(probe(), "yes");
  const j = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8"));
  assert.equal(j.theme, "dark");
  assert.ok(j.projects["/x"].hasTrustDialogAccepted);
});

test("an untrusted worktrees folder is a warning with Trust it; a trusted one says nothing", async () => {
  const p = (await checkWith({ ...READY, trust: "no" }, true)).find((x) => x.id === "trust");
  assert.equal(p.level, "warn");
  assert.equal(p.action, "trust");
  assert.ok(!(await checkWith({ ...READY, trust: "yes" }, true)).some((x) => x.id === "trust"));
});

test("GitHub for every hub: this computer's accounts (fingerprints only) piped to each hub that lacks one or holds an older token; one signed out here is signed out there", async () => {
  const { AccountSync, githubStatus } = await import(join(MOD, "github.js"));
  const calls = [];
  fake.shared = {};
  fake.exec = async (cmd, args, opts) => {
    calls.push({ cmd, args, on: opts?.on ?? null });
    const script = args?.[1] ?? "";
    if (cmd === "sh" && script.includes("gh auth status")) return { code: 0, stdout: "alice\tfp-new\nalice-work\tfp-work\nbroken\te3b0c44298fc1c14\n", stderr: "" };
    if (cmd === "sh" && script.includes("hc exec -i") || script.includes('"$HC" exec -i')) return { code: 0, stdout: JSON.stringify({ login: args[3], fp: "x" }), stderr: "" };
    const a = (args ?? []).join(" ");
    if (a.includes("github accounts")) return { code: 0, stdout: JSON.stringify({ accounts: [{ login: "alice", fp: "fp-old" }, { login: "alice-work", fp: "fp-work" }, { login: "gone", fp: "z" }], received: ["alice", "alice-work", "gone"] }), stderr: "" };
    if (a.includes("github forget")) return { code: 0, stdout: "{}", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const st = await new AccountSync().tick([{ machine: "mini", online: true }, { machine: null, online: true }, { machine: "off", online: false }]);
  const sends = calls.filter((c) => c.cmd === "sh" && c.args[1].includes("exec -i"));
  assert.deepEqual(sends.map((c) => [c.args[3], c.args[4]]), [["alice", "mini"]], "only the account whose token changed, only to the online hub");
  assert.match(sends[0].args[1], /gh auth token --hostname github.com --user "\$1" \| "\$HC" exec -i --on "\$2"/, "piped, never an argument");
  assert.match(sends[0].args[5], /github receive "\$1" --json/);
  assert.ok(calls.some((c) => c.on === "mini" && c.args.join(" ").includes("github forget gone")), "signed out there");
  assert.ok(!calls.some((c) => c.args?.join(" ").includes("forget alice")));
  assert.deepEqual(st.accounts.find((a) => a.login === "broken").fp, null, "an account without a token isn't sent");
  assert.deepEqual(st.hubs.mini.accounts, { alice: { state: "ok" }, "alice-work": { state: "ok" } });
  assert.equal(githubStatus().hubs.off, undefined);
  fake.exec = null;
});

test("GitHub's sign-in here: gh in a hidden terminal writing to a fresh file, its one-time code handed over, done when gh says so; never fs.rm (Herdr's fs has none)", async () => {
  const { signIn, githubStatus } = await import(join(MOD, "github.js"));
  const src = readFileSync(join(MOD, "github.js"), "utf8") + readFileSync(join(MOD, "sync.js"), "utf8");
  assert.ok(!/fs\.(rm|unlink)\(/.test(src));
  const calls = [];
  const hcs = [];
  fake.shared = {};
  let polls = 0;
  fake.exec = async (cmd, args) => {
    calls.push([cmd, ...(args ?? [])].join(" "));
    if (args?.[0] === "-c" && args[1].includes("grep -Eq")) {
      polls += 1;
      const said = "! First copy your one-time code: AB12-CD34\nOpen this URL to continue in your web browser: https://github.com/login/device\n";
      return { code: 0, stdout: polls < 3 ? said : `${said}✓ Logged in as alice\ncoord-exit:0\n`, stderr: "" };
    }
    if (args?.[1]?.includes("printf")) return { code: 0, stdout: "/bin/zsh\n/opt/homebrew/bin:/usr/bin\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  fake.hc = async (args) => {
    hcs.push(args.join(" "));
    return { code: 0, stdout: "{}", stderr: "" };
  };
  let got = null;
  await signIn((code) => (got = code));
  assert.equal(got, "AB12-CD34");
  assert.ok(hcs[0].startsWith("kill coordinator-github-sign-in"), "one from before ended first");
  const run = hcs.find((h) => h.startsWith("run --bg"));
  assert.ok(run.includes("gh auth login --hostname github.com --web") && run.includes("coord-exit"));
  assert.ok(!run.includes("--git-protocol"), "never reconfigures git on this computer");
  assert.ok(calls.some((c) => c.includes('rm -f "$1"')));
  assert.equal(polls, 3, "waited until gh finished");
  assert.equal(githubStatus().signIn, null);
  // Not approved: gh's own words.
  polls = 0;
  fake.exec = async (cmd, args) => (args?.[1]?.includes("grep -Eq") ? { code: 0, stdout: "! First copy your one-time code: AB12-CD34\nfailed to authenticate: access denied\ncoord-exit:1\n", stderr: "" } : { code: 0, stdout: "", stderr: "" });
  await assert.rejects(signIn(() => {}), /access denied/);
  fake.exec = null;
  fake.hc = null;
});
