// Scratch homes, repos with a bare origin, and coord or Node code run as a machine whose home that is.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { editHc, setTerminal } from "./hc-file.js";

// A start doesn't wait for Claude to come up in a stand-in terminal, which nothing runs, unless a test says so.
process.env.COORD_START_WAIT_MS ??= "0";

export const MOD = join(dirname(fileURLToPath(import.meta.url)), "../mods/coordinator");
const { due } = await import(join(MOD, "../../mod-version.mjs"));
const DUE = await due(join(MOD, "../../.."));
const GIT = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };

// A home of its own in the system's temp folder, removed after its test (`t`), else when the run ends. What the test
// set going there (a hub's detached `github give`, a server's restart, a skills sync) can outlive the test and write
// into the home as it's removed, so every process running with it as HOME is ended first. Its real path (the system's
// temp folder is behind a link on macOS), so what a test starts has the very HOME those processes are found by.
const unowned = [];
process.on("exit", () => unowned.forEach((home) => rmSync(home, { recursive: true, force: true })));
export function scratch(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "coord-test-")));
  if (t?.after) t.after(() => endHome(home));
  else unowned.push(home);
  return home;
}

// The mods folder a test's app holds: this checkout's, or, while its coordinator mod has changed since its
// version.json was recorded (only a landing records it, app/pre-land.mjs), a copy made once per process with
// version.json brought up to its files, as the checkout Mod sync syncs from always has it, so the hub's installer
// takes what's copied from it.
let mods = null;
export function appMods() {
  if (mods) return mods;
  if (!DUE) return (mods = join(MOD, ".."));
  mods = join(scratch(), "mods");
  cpSync(join(MOD, ".."), mods, { recursive: true });
  writeFileSync(join(mods, "coordinator/shared/version.json"), JSON.stringify(DUE, null, 2) + "\n");
  return mods;
}

async function endHome(home) {
  for (let i = 0; i < 50; i++) {
    const pids = runningIn(home);
    if (!pids.length) break;
    for (const pid of pids) try { process.kill(pid, "SIGKILL"); } catch {}
    await new Promise((r) => setTimeout(r, 20));
  }
  rmSync(home, { recursive: true, force: true });
}

// The pids of this user's processes whose HOME is `home`. A process's environment is read one way per platform:
// ps -E on macOS, /proc on Linux.
export function runningIn(home) {
  const mark = `HOME=${home}`;
  if (process.platform === "linux") {
    return readdirSync("/proc").filter((p) => /^\d+$/.test(p)).filter((p) => {
      try { return readFileSync(`/proc/${p}/environ`, "utf8").split("\0").includes(mark); } catch { return false; }
    }).map(Number);
  }
  const ps = execFileSync("ps", ["-E", "-ww", "-U", String(process.getuid()), "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return ps.split("\n").filter((l) => l.split(" ").includes(mark)).map((l) => Number(l.trim().split(" ")[0])).filter((p) => p !== process.pid);
}

// A machine with this home: never the real herdr-core. A stand-in hc that refuses everything comes first on
// PATH, so nothing a test runs can reach the live one (its server, its terminals).
// So with npx and claude: stand-ins that install as npx skills and claude plugin do, into this home (and refuse
// while $HOME/.refuse-installs exists, and wait while $HOME/.hold-installs does), run through a shell that runs a
// command as it is, never a login shell's.
export function env(home) {
  const bin = join(home, ".test-bin");
  const stand = { hc: "#!/bin/sh\necho 'no herdr-core in tests' >&2\nexit 1\n", gh: fakeGh(home), "plain-shell": '#!/bin/sh\nshift\nexec /bin/sh -c "$@"\n', npx: FAKE_NPX, claude: FAKE_CLAUDE, tailscale: FAKE_TAILSCALE };
  for (const [f, text] of Object.entries(stand)) {
    if (existsSync(join(bin, f))) continue;
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, f), text);
    chmodSync(join(bin, f), 0o755);
  }
  return { ...process.env, ...GIT, HOME: home, PATH: `${bin}:${process.env.PATH}`, COORD_SHELL: join(bin, "plain-shell"), COORD_TEST_TLS: tls(), NODE_EXTRA_CA_CERTS: join(tls(), "ca.crt") };
}

// A certificate authority of the run's own, made once, and a certificate it signed for localhost (the fake
// Tailscale's name for every test machine), which `tailscale cert` hands out; Node trusts the authority through
// NODE_EXTRA_CA_CERTS. issue(name) signs another for localhost, as a renewal would get.
let tlsDir = null;
const openssl = (dir, ...args) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
function issue(dir, name) {
  openssl(dir, "req", "-new", "-key", "hub.key", "-out", `${name}.csr`, "-subj", "/CN=localhost");
  openssl(dir, "x509", "-req", "-sha256", "-in", `${name}.csr`, "-CA", "ca.crt", "-CAkey", "ca.key", "-set_serial", String(Date.now()), "-out", `${name}.crt`, "-days", "2", "-extfile", "san.ext");
}
export function tls() {
  if (tlsDir) return tlsDir;
  const dir = scratch();
  writeFileSync(join(dir, "san.ext"), "subjectAltName=DNS:localhost\n");
  openssl(dir, "req", "-x509", "-sha256", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-pkeyopt", "ec_param_enc:named_curve", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "2", "-subj", "/CN=coord test authority");
  openssl(dir, "ecparam", "-name", "prime256v1", "-param_enc", "named_curve", "-genkey", "-noout", "-out", "hub.key");
  issue(dir, "hub");
  return (tlsDir = dir);
}
// A renewed certificate for localhost, written to `file`: its serial number. Put at <home>/.tailscale-next.crt, the fake
// Tailscale hands it out from then on.
export function renewCert(file) {
  issue(tls(), "next");
  writeFileSync(file, readFileSync(join(tls(), "next.crt")));
  return execFileSync("openssl", ["x509", "-in", file, "-noout", "-serial"], { encoding: "utf8" }).trim().split("=")[1];
}

// Tailscale, running as localhost (127.0.0.1) with HTTPS certificates on, unless the home says it's stopped
// (.tailscale-stopped) or its certificates are off (.tailscale-no-https); `cert` writes the run's certificate (or a
// renewed one, .tailscale-next.crt) where it's told, logging each call in .tailscale.log.
const FAKE_TAILSCALE = `#!/bin/sh
case "$1" in
status)
  if [ -e "$HOME/.tailscale-stopped" ]; then echo '{"BackendState":"Stopped"}'; exit 1; fi
  certs='["localhost"]'; [ -e "$HOME/.tailscale-no-https" ] && certs='[]'
  echo '{"BackendState":"Running","Self":{"DNSName":"localhost.","TailscaleIPs":["127.0.0.1","fd7a:115c:a1e0::1"]},"CertDomains":'"$certs"'}' ;;
cert)
  crt="$COORD_TEST_TLS/hub.crt"; [ -e "$HOME/.tailscale-next.crt" ] && crt="$HOME/.tailscale-next.crt"
  cp "$crt" "$3" && cp "$COORD_TEST_TLS/hub.key" "$5" && echo "cert $6" >> "$HOME/.tailscale.log" ;;
*) echo "the fake tailscale has no $1" >&2; exit 1 ;;
esac
`;

const FAKE_NPX = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), H = process.env.HOME;
fs.appendFileSync(path.join(H, ".installs.log"), "npx " + process.argv.slice(2).join(" ") + "\\n");
while (fs.existsSync(path.join(H, ".hold-installs"))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
if (fs.existsSync(path.join(H, ".refuse-installs"))) { console.error("npm error could not reach the registry"); process.exit(1); }
if (!fs.existsSync(H)) { console.error("npm error home is gone"); process.exit(1); }
const a = process.argv.slice(2).filter((x) => x !== "-y"), lockFile = path.join(H, ".agents/.skill-lock.json");
const lock = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, "utf8")) : { skills: {} };
if (a[0] === "skills" && a[1] === "add") {
  const src = a[2], name = src.split("/").pop() + "-skill", dir = path.join(H, ".claude/skills", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "SKILL.md"), "---\\nname: " + name + "\\ndescription: from " + src + "\\n---\\n");
  lock.skills[name] = { source: src };
} else if (a[0] === "skills" && a[1] === "remove") {
  for (const n of a.slice(2).filter((x) => !x.startsWith("-"))) { delete lock.skills[n]; fs.rmSync(path.join(H, ".claude/skills", n), { recursive: true, force: true }); }
}
fs.mkdirSync(path.dirname(lockFile), { recursive: true });
fs.writeFileSync(lockFile, JSON.stringify(lock));
`;

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), H = process.env.HOME, P = path.join(H, ".claude/plugins");
fs.appendFileSync(path.join(H, ".installs.log"), "claude " + process.argv.slice(2).join(" ") + "\\n");
if (fs.existsSync(path.join(H, ".refuse-installs"))) { console.error("claude: not signed in"); process.exit(1); }
const a = process.argv.slice(2), read = (f, d) => (fs.existsSync(path.join(P, f)) ? JSON.parse(fs.readFileSync(path.join(P, f), "utf8")) : d);
fs.mkdirSync(P, { recursive: true });
if (a[0] === "plugin" && a[1] === "marketplace" && a[2] === "add") {
  const known = read("known_marketplaces.json", {});
  known[a[3].split("/").pop()] = { source: { source: "github", repo: a[3] } };
  fs.writeFileSync(path.join(P, "known_marketplaces.json"), JSON.stringify(known));
} else if (a[0] === "plugin" && a[1] === "install") {
  const [plugin] = a[2].split("@"), at = path.join(H, ".fake-plugins", plugin), skill = path.join(at, "skills", plugin + "-skill");
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, "SKILL.md"), "---\\nname: " + plugin + "-skill\\n---\\n");
  const installed = read("installed_plugins.json", { version: 2, plugins: {} });
  installed.plugins[a[2]] = [{ scope: "user", installPath: at }];
  fs.writeFileSync(path.join(P, "installed_plugins.json"), JSON.stringify(installed));
} else if (a[0] === "plugin" && a[1] === "uninstall") {
  const installed = read("installed_plugins.json", { version: 2, plugins: {} });
  delete installed.plugins[a[2]];
  fs.writeFileSync(path.join(P, "installed_plugins.json"), JSON.stringify(installed));
}
`;

export function sh(home, script, cwd) {
  return execFileSync("sh", ["-c", script], { cwd, env: env(home), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

// A hub, its list holding the repos already made here (State names only repos on it).
// `ship`: false for a test making a log as an older hub wrote it, before Coordinator's Runbooks were shipped.
export function makeHub(home, { ship = true } = {}) {
  mkdirSync(join(home, ".local/state/coordinator/hub"), { recursive: true });
  const org = join(home, "Development/repos/org");
  for (const name of existsSync(org) ? readdirSync(org) : []) listRepo(home, name);
  if (ship) shipFeatures(home);
}

// What the hub's server brings in line with Coordinator's code as it starts (server.js shipFeatures), Coordinator's
// Runbooks among them.
export const shipFeatures = (home) => node(home, `const { shipFeatures } = await import(mod + "/hub/server.js"); shipFeatures((await import(mod + "/worker/hub-log.js")).hubLog()); console.log("{}");`);

// A repo put on the hub's list, as the user adds it in Repos.
export const listRepo = (home, name) => node(home, `const { add } = await import(mod + "/worker/repo-list.js"); add("org/${name}"); console.log("{}");`);

// A repo in <home>/Development/repos/org/<name>, cloned from a bare origin whose main lands by `land`.
export function makeRepo(home, name, land = "push") {
  const checkout = join(home, "Development/repos/org", name);
  sh(home, `git init -q --bare "${home}/remotes/${name}.git" && git clone -q "${home}/remotes/${name}.git" "${checkout}" 2>/dev/null`);
  mkdirSync(join(checkout, ".coordinator"), { recursive: true });
  writeFileSync(join(checkout, ".coordinator/settings.json"), JSON.stringify({ land }));
  sh(home, "git checkout -q -b main 2>/dev/null; git add .coordinator && git commit -q -m init && git push -q -u origin main 2>/dev/null && git remote set-head origin main", checkout);
  // As GitHub's: origin's HEAD is its default branch, so a fresh clone checks it out.
  sh(home, `git --git-dir="${home}/remotes/${name}.git" symbolic-ref HEAD refs/heads/main`);
  if (existsSync(join(home, ".local/state/coordinator/hub"))) listRepo(home, name);
  return checkout;
}

// A slot of `repo` placed on `branch` as the hub places every slot (groups.js place: its address repo@<the branch's
// id>), working in `group` (made when there's none) when one is named. Its address.
export const placeOn = (home, repo, branch, group = null) => node(home, `const { placeSlot } = await import(mod + "/hub/work.js"); const g = await import(mod + "/worker/groups.js");
  const ref = ${JSON.stringify(group ?? "default")}; if (!g.idOf(ref)) g.create({ name: ref });
  console.log(JSON.stringify({ slot: placeSlot(${JSON.stringify(repo)}, ref, ${JSON.stringify(branch)}) }));`).slot;

// A slot of `repo` on `branch` (working in `group` when one is named), its worktree where Herdr puts it. Its worktree.
export function startSlot(home, repo, branch, group = null) {
  const hub = existsSync(join(home, ".local/state/coordinator/hub"));
  const slot = hub ? placeOn(home, repo, branch, group) : `${repo}@${branch}`;
  const path = join(home, ".herdr/worktrees", repo, slot.split("@")[1]);
  sh(home, `git -C "${home}/Development/repos/org/${repo}" worktree add -q -b ${branch} "${path}"`);
  // On a hub, started as the hub starts a slot: the repo's issue named for its branch worked on by the slot, as
  // `issue start` does, prepared on a machine (here, its own), recorded on its slot.
  if (hub) {
    node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); const h = await import(mod + "/worker/hub-settings.js");
      const issues = await import(mod + "/worker/issues.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
      const slot = ${JSON.stringify(slot)}, repo = ${JSON.stringify(repo)}, name = ${JSON.stringify(branch)};
      if (hubLog().state().issues?.[repo]?.[name]) issues.workOn(slot, repo + "#" + name);
      if (!h.hubSettings().self) h.setHubSettings({ self: "hub" });
      writeSlot(slot, { machine: h.hubSettings().self }); console.log("{}");`);
  }
  return path;
}


// coord as an agent or the mod runs it: { code, out, err }.
export function coord(home, args, cwd, input) {
  try {
    return { code: 0, out: execFileSync("node", [join(MOD, "hub/hub-run.js"), ...args], { cwd: cwd ?? home, env: env(home), encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] }), err: "" };
  } catch (e) {
    return { code: e.status, out: e.stdout ?? "", err: e.stderr ?? "" };
  }
}

export const json = (home, args, cwd) => JSON.parse(coord(home, [...args, "--json"], cwd).out);

// Runs an ES module snippet with MOD as `mod` (its folder's URL) in a machine with this home; returns its stdout as JSON.
// A port the system has free now (asked of it, never guessed), for a test's own API server.
export const freePort = () => execFileSync("node", ["-e", "const s = require('net').createServer().listen(0, '127.0.0.1', () => { console.log(s.address().port); s.close(); })"], { encoding: "utf8" }).trim();

export function node(home, code, more = {}) {
  const out = execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)}; ${code}`], { env: { ...env(home), ...more }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return out.trim() ? JSON.parse(out.trim().split("\n").pop()) : null;
}

// A slot of `repo` put on its issue `slug` in `group` as `issue start` places it (the group made when missing),
// nothing started. Its address.
export function onIssue(home, repo, slug, group, branch = slug) {
  return node(home, `const { placeSlot } = await import(mod + "/hub/work.js"); const i = await import(mod + "/worker/issues.js"); const g = await import(mod + "/worker/groups.js");
    const ref = ${JSON.stringify(group)}; if (!g.idOf(ref)) g.create({ name: ref });
    const slot = placeSlot(${JSON.stringify(repo)}, ref, ${JSON.stringify(branch)}); i.workOn(slot, ${JSON.stringify(`${repo}#${slug}`)}); console.log(JSON.stringify({ slot }));`).slot;
}

// A stand-in for hubs' APIs (http://<machine>.hub.test): each call is answered by the fake Herdr's exec on that
// machine, as a coord command run there, so a test's answers serve hubs reached through the API too.
export const API = (machine) => ({ url: `http://${machine}.hub.test`, token: "test-token" });
// A test's State as a hub serves it: its groups made from its slots and issues, then the default group made and the
// loose slots' groups folded into it, then its issues split per repo (as every hub's log does once, on opening), when
// the test wrote it without them.
async function grouped(state, mod = MOD) {
  const { apply } = await import(join(mod, "shared/state.js"));
  let s = { ...state, seq: 0 };
  if (!(state.imported ?? []).includes("groups")) s = apply(s, { seq: s.seq + 1, at: "t", type: "groups.made" });
  if (!(state.imported ?? []).includes("default-group")) s = apply(s, { seq: s.seq + 1, at: "t", type: "groups.defaulted" });
  if (!(state.imported ?? []).includes("issues-per-repo")) s = apply(s, { seq: s.seq + 1, at: "t", type: "issues.split" });
  return { ...s, seq: state.seq };
}

// `mod`: the mod folder whose code answers (this checkout's by default).
export function fakeHubApi(fake, mod = MOD) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    // The hub's State and Events, as the test gives them: fake.hubState (State) and fake.hubEvents (after it).
    const read = /^http:\/\/([^/]+)\.hub\.test\/(state|events\?after=(\d+))$/.exec(String(url));
    if (read) {
      if (!fake.hubState) return { ok: false, status: 503, json: async () => ({}) };
      // Events after a number the test's log doesn't have from (older than its State): gone, as a hub saved over.
      const after = Number(read[3]);
      const events = (fake.hubEvents ?? []).filter((e) => e.seq > after);
      const gone = after < fake.hubState.seq && events[0]?.seq !== after + 1;
      const body = read[2] === "state" ? { seq: fake.hubState.seq, state: await grouped(fake.hubState, mod) } : { events: gone ? null : events };
      return { ok: true, status: 200, json: async () => body };
    }
    const m = /^http:\/\/([^/]+)\.hub\.test\/coord$/.exec(String(url));
    if (!m) return real(url, init);
    const { args, input } = JSON.parse(init.body);
    // Run as the hub runs its commands (hub-run.js, any command), on that machine, unless the test answers; with the
    // stand-ins first on PATH (its tailscale), as every command a test runs there. A machine the test gives no home
    // has its stand-ins in a scratch folder of their own. No time limit: how long a command takes is the machine's.
    const on = m[1] === "local" ? null : m[1];
    const home = fake.homes[on ?? ""] ?? (fake.standInHome ??= scratch());
    const r = await (fake.exec ?? (await import("herdr")).realExec)("sh", ["-c", 'exec node "$0" "$@"', join(mod, "hub/hub-run.js"), ...args], { on, input, env: env(home), timeout: 0 });
    return { ok: true, status: 200, json: async () => r };
  };
}

// The stand-in hc's lock on its file (fs and file in scope): taken at once, waited for while another holds it (taken
// over after 10 seconds, its holder gone), let go as the process exits. A test's own change takes it too (hc-file.js).
const HC_LOCK = `const lock = file + ".lock";
for (let i = 0; ; i++) {
  try { fs.mkdirSync(lock); break; } catch {
    if (i > 2000) { fs.rmSync(lock, { recursive: true, force: true }); continue; }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
}
process.on("exit", () => { try { fs.rmdirSync(lock); } catch {} });`;

// A hub whose herdr-core is a stand-in hc: machines kept in a file; `exec --on <m>` runs there as a home of its own (<home>/m/<m>).
const FAKE_HC = `#!/usr/bin/env node
const fs = require("fs"), { spawnSync } = require("child_process"), path = require("path");
const file = path.join(process.env.HOME, ".fake-hc.json");
const a = process.argv.slice(2);
fs.appendFileSync(path.join(process.env.HOME, "hc.log"), JSON.stringify(a) + "\\n");
// As herdr-core: the terminals once, then each one's change as it comes, for as long as who follows them runs. It only
// reads the file, always written whole, so it never holds the lock.
if (a[0] === "events") {
  const read = () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "{}");
  const say = (line) => console.log(JSON.stringify(line));
  const follower = process.ppid;
  let text = read(), was = JSON.parse(text).terminals ?? [], seq = 0;
  say({ channel: "events", seq, terminals: was });
  setInterval(() => {
    if (process.ppid !== follower) process.exit(0);
    const next = read();
    if (next === text) return;
    const now = JSON.parse(next).terminals ?? [];
    for (const t of now) {
      const before = was.find((x) => x.address === t.address) ?? {};
      for (const type of ["status", "turn", "labels"])
        if (JSON.stringify(before[type] ?? null) !== JSON.stringify(t[type] ?? null)) say({ jsonrpc: "2.0", method: "event", params: { type, terminal: t.address, seq: ++seq, data: { [type]: t[type] ?? null } } });
    }
    [text, was] = [next, now];
  }, 50);
  return;
}
// One hc at a time on this file, as herdr-core is one process: each holds it from its read to its exit, and writes it
// whole (renamed into place), so calls made at once never lose each other's changes or read it half written.
${HC_LOCK}
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { machines: [] };
state.terminals ??= [];
const save = () => { fs.writeFileSync(file + ".tmp", JSON.stringify(state)); fs.renameSync(file + ".tmp", file); };
if (a[0] === "machine" && a[1] === "ls") { console.log(JSON.stringify({ machines: state.machines })); process.exit(0); }
// Terminals: the live ones listed whole with their labels and process ids by hc with no command, and by ls --json with
// only the fields the real one gives (no labels, no pid), each counting the finished it leaves out, which only ls --all
// and the API's terminal.list give; started, labelled, ended (finished, still known) and removed.
// As herdr-core: a machine whose link dropped (a test's state: "unreachable") is still listed, its terminals aren't, and
// one named is refused until it's back.
const away = (address) => state.machines.find((m) => m.state && m.state !== "connected" && String(address).startsWith(m.name + "/"));
// One whose link stalls (a test's stalled: true) is still listed as connected, its terminals left out, and what names one
// waits for it.
const stalled = (address) => state.machines.find((m) => m.stalled && String(address).startsWith(m.name + "/"));
const listing = (all = false, labels = {}) => {
  const found = state.terminals.filter((t) => !away(t.address) && !stalled(t.address) && Object.entries(labels).every(([k, v]) => t.labels?.[k] === v));
  const terminals = found.filter((t) => all || t.state !== "finished");
  return { hidden_finished: found.length - terminals.length, machines: state.machines.map(({ stalled: _, ...m }) => ({ state: "connected", ...m })), terminals };
};
if (!a.length || (a.length === 1 && a[0] === "--json")) { console.log(JSON.stringify(listing())); process.exit(0); }
const named = ["send", "keys", "label", "get", "read", "kill", "rm"].includes(a[0]) ? (a[0] === "send" && a[1] === "--if" ? a[3] : a[1]) : null;
if (named && stalled(named)) { fs.rmdirSync(lock); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); }
const lost = named && away(named);
if (lost) { console.error(JSON.stringify({ error: { hint: "hc machine ls shows when it comes back", kind: "unavailable", message: lost.name + " is unreachable" } })); process.exit(5); }
if (a[0] === "ls") { const l = listing(a.includes("--all")); console.log(JSON.stringify({ ...l, terminals: l.terminals.map(({ address, cwd, state, status, turn }) => ({ address, cwd, state, status, turn })) })); process.exit(0); }
if (a[0] === "run") {
  if (a.includes("--name") && a[a.indexOf("--name") + 1] === "coordinator") { console.error("no server in tests"); process.exit(1); }
  const at = a.includes("--") ? a.indexOf("--") : a.length, opts = a.slice(1, at), argv = a.slice(at + 1), labels = {};
  opts.forEach((o, i) => { if (o === "--label") { const [k, ...v] = opts[i + 1].split("="); labels[k] = v.join("="); } });
  const on = opts.includes("--on") ? opts[opts.indexOf("--on") + 1] : null;
  // As herdr-core: a folder that isn't there can't be started in; its refusal is JSON on stderr.
  const cwd = opts.includes("--cwd") ? opts[opts.indexOf("--cwd") + 1] : null;
  if (process.env.HC_RUN_REFUSE) { console.error(JSON.stringify({ error: { kind: "spawn_failed", message: process.env.HC_RUN_REFUSE } })); process.exit(1); }
  if (cwd && !fs.existsSync(cwd)) { console.error(JSON.stringify({ error: { hint: "check the program name and cwd", kind: "spawn_failed", message: "cannot start " + JSON.stringify(argv[0] ?? "shell") + ": No such file or directory (os error 2)" } })); process.exit(1); }
  state.next = (state.next ?? 0) + 1;
  const t = { address: (on ? on + "/" : "") + "t" + state.next, cwd: opts[opts.indexOf("--cwd") + 1] ?? null, argv, labels, status: null, state: "live", keep: opts.includes("--keep"), pid: 1000 + state.next, foreground: { argv, pid: 1000 + state.next } };
  state.terminals.push(t);
  save();
  console.log(JSON.stringify({ address: t.address }));
  process.exit(0);
}
if (a[0] === "get") { const t = state.terminals.find((t) => t.address === a[1]); if (!t) { console.error(JSON.stringify({ error: { hint: "see hc ls --all", kind: "not_found", message: "no terminal " + JSON.stringify(a[1]) } })); process.exit(3); } console.log(JSON.stringify(t)); process.exit(0); }
if (a[0] === "read") { const t = state.terminals.find((t) => t.address === a[1]); if (!t) process.exit(1); console.log(JSON.stringify({ text: t.screen ?? "" })); process.exit(0); }
// As herdr-core: typed in (kept as the terminal's typed), refused while its program is blocked on a prompt, while it's
// just started and its output hasn't settled (a test's starting), or isn't --if's.
if (a[0] === "send") {
  const rest = a.slice(1), only = rest[0] === "--if" ? rest.splice(0, 2)[1] : null;
  const t = state.terminals.find((t) => t.address === rest[0]);
  if (!t) { console.error("no terminal " + rest[0]); process.exit(1); }
  if (t.state === "finished") { console.error(JSON.stringify({ error: { hint: "hc read " + t.address, kind: "finished", message: t.address + " has finished" } })); process.exit(9); }
  const status = t.status?.state ?? t.status;
  if (status === "blocked") { console.error(JSON.stringify({ error: { hint: "typing would answer its dialog; read its screen first (hc read " + t.address + "), or --force", kind: "blocked", message: t.address + " is blocked (permission)" } })); process.exit(9); }
  if (t.starting) { console.error(JSON.stringify({ error: { hint: "nothing was typed; check hc read " + t.address + ", then retry", kind: "unavailable", message: t.address + " is still starting: its output has not settled" } })); process.exit(9); }
  if (only && status !== only) { console.error("not " + only); process.exit(1); }
  (t.typed ??= []).push(rest[1]);
  save();
  process.exit(0);
}
// Keys pressed in a terminal, kept as its keys.
if (a[0] === "keys") { const t = state.terminals.find((t) => t.address === a[1]); if (!t) process.exit(1); (t.keys ??= []).push(...a.slice(2)); save(); process.exit(0); }
// As herdr-core: a restart from a healthy login (the stand-in ssh's, from the hub) gives what it starts that login;
// a machine whose login a test ended (<its home>/.login-lost, read by the tests' stand-in id) has it again.
if (a[0] === "server" && a[1] === "restart") { fs.rmSync(path.join(process.env.HOME, ".login-lost"), { force: true }); process.exit(0); }
// As herdr-core: back once the terminal stops working (here at once, its turn taken as ended).
if (a[0] === "wait") { const t = state.terminals.find((t) => t.address === a[1]); if (t?.status?.state === "working") t.status = { ...t.status, state: "done" }; save(); process.exit(0); }
if (a[0] === "kill" || a[0] === "rm") {
  const t = state.terminals.find((t) => t.address === a[1]);
  if (!t) { console.error(JSON.stringify({ error: { hint: "see hc ls --all", kind: "not_found", message: "no terminal " + JSON.stringify(a[1]) } })); process.exit(3); }
  if (a[0] === "rm" && t.state !== "finished") { console.error(JSON.stringify({ error: { hint: "kill it first: hc kill " + a[1], kind: "live", message: a[1] + " is still running" } })); process.exit(1); }
  if (a[0] === "rm") state.terminals = state.terminals.filter((x) => x !== t);
  else if (t.state !== "finished") Object.assign(t, { state: "finished", reason: "killed", signal: 1, exit_code: null, status: null });
  save();
  process.exit(0);
}
if (a[0] === "label") { const t = state.terminals.find((t) => t.address === a[1]); for (const kv of a.slice(2)) { const [k, ...v] = kv.split("="); if (t) t.labels[k] = v.join("="); } save(); process.exit(0); }
// As herdr-core: its API, a JSON-RPC request a line on stdin, its answer a line on stdout. Its documents (doc.get,
// doc.set; one set per machine, "on" another's) are refused when the version sent isn't the one kept. A test's
// docRace is someone else's write (the app's), landing just before the first doc.set.
if (a[0] === "connect") {
  state.docs ??= {};
  for (const line of fs.readFileSync(0, "utf8").split("\\n").filter(Boolean)) {
    const { id, method, params } = JSON.parse(line);
    const refuse = (kind) => console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: kind, data: { kind } } }));
    const on = params.on ?? "";
    if (on && !state.machines.some((m) => m.name === on)) { refuse("machine_unknown"); continue; }
    if (method === "terminal.list") { console.log(JSON.stringify({ jsonrpc: "2.0", id, result: listing(params.all, params.labels) })); continue; }
    const docs = (state.docs[on] ??= {});
    const doc = docs[params.name] ?? { value: null, version: 0 };
    if (method === "doc.get") { console.log(JSON.stringify({ jsonrpc: "2.0", id, result: doc })); continue; }
    if (method !== "doc.set") { refuse("unknown_method"); continue; }
    if (state.docRace) { doc.value = state.docRace; doc.version += 1; docs[params.name] = doc; delete state.docRace; }
    if (params.version !== doc.version) { save(); refuse("conflict"); continue; }
    docs[params.name] = { value: params.value, version: doc.version + 1 };
    save();
    console.log(JSON.stringify({ jsonrpc: "2.0", id, result: { version: doc.version + 1 } }));
  }
  process.exit(0);
}
if (a[0] === "machine" && a[1] === "add") {
  const name = a[a.indexOf("--name") + 1], target = a[a.length - 1];
  if (process.env.HC_REFUSE) { console.error("ssh: connect refused"); process.exit(1); }
  state.machines.push({ name, target, via: null });
  save();
  process.exit(0);
}
if (a[0] === "machine" && a[1] === "rm") {
  state.machines = state.machines.filter((m) => m.name !== a[2]);
  save();
  process.exit(0);
}
if (a[0] === "exec") {
  const timeout = a.includes("--timeout") ? Number(a[a.indexOf("--timeout") + 1]) : 60;
  if (!(timeout > 0 && timeout <= 600)) { console.error(JSON.stringify({ error: { kind: "invalid_params", message: "timeout must be more than 0 and at most 600 seconds" } })); process.exit(2); }
  const on = a[a.indexOf("--on") + 1], argv = a.slice(a.indexOf("--") + 1);
  // A machine the test put out of reach.
  if (fs.existsSync(path.join(process.env.HOME, ".unreachable-" + on))) { console.error("ssh: connect to host " + on + " port 22: Connection refused"); process.exit(255); }
  const home = path.join(process.env.HOME, "m", on);
  fs.mkdirSync(home, { recursive: true });
  const r = spawnSync(argv[0], argv.slice(1), { cwd: home, env: { ...process.env, HOME: home }, stdio: [a.includes("-i") ? "inherit" : "ignore", "inherit", "inherit"] });
  process.exit(r.status ?? 1);
}
console.error("unknown"); process.exit(1);
`;

export function hubHome(t) {
  const home = scratch(t);
  makeHub(home);
  standIns(home);
  return home;
}

// A gh standing in for GitHub: it clones org/<name> from this home's bare origins (remotes/<name>.git), wherever it
// runs. Every repo is on GitHub but those listed in <home>/.github-missing, one org/repo a line, and one listed with
// a login in <home>/.github-reach ("org/repo login") is seen only by that login's token (token-<login>), as GitHub
// hides a private repo; gh's accounts are those in <home>/.github-accounts. repo create (logged in gh.log) makes the
// repo, a README its first commit on main, as gh repo create --add-readme does.
const fakeGh = (home) => `#!/bin/sh
case "$1 $2" in
  "repo clone") name=$(basename "$3"); exec git clone -q "${home}/remotes/$name.git" "$4" ;;
  "repo view")
    if grep -qx "$3" "${home}/.github-missing" 2>/dev/null; then echo "GraphQL: Could not resolve to a Repository with the name '$3'. (repository)" >&2; exit 1; fi
    only=$(grep "^$3 " "${home}/.github-reach" 2>/dev/null | cut -d" " -f2)
    if [ -n "$only" ] && [ "$GH_TOKEN" != "token-$only" ]; then echo "GraphQL: Could not resolve to a Repository with the name '$3'. (repository)" >&2; exit 1; fi
    echo '{"name":"'$(basename "$3")'"}' ;;
  "repo create")
    echo "$* token=$GH_TOKEN" >> "${home}/gh.log"
    grep -vx "$3" "${home}/.github-missing" > "${home}/.github-missing.new" 2>/dev/null; mv "${home}/.github-missing.new" "${home}/.github-missing"
    name=$(basename "$3"); seed="${home}/.github-seed-$name"
    git init -q --bare "${home}/remotes/$name.git" && git --git-dir="${home}/remotes/$name.git" symbolic-ref HEAD refs/heads/main
    git init -q -b main "$seed" && echo "# $name" > "$seed/README.md" && git -C "$seed" add README.md && git -C "$seed" -c user.name=gh -c user.email=gh@gh commit -q -m "Initial commit" && git -C "$seed" push -q "${home}/remotes/$name.git" main && rm -rf "$seed" ;;
  "auth status") [ -f "${home}/.github-accounts" ] || exit 1; sed 's/^/  Logged in to github.com account /' "${home}/.github-accounts" ;;
  "auth token") [ -n "$6" ] && grep -qx "$6" "${home}/.github-accounts" 2>/dev/null && echo "token-$6" || exit 1 ;;
  *) exit 1 ;;
esac
`;

// The hub's herdr-core and gh as stand-ins in this home's .test-bin (fake.bin, for a test's fake Herdr): terminals
// kept in a file (<home>/.fake-hc.json, each call logged in <home>/hc.log), other machines as homes of their own.
// An ssh that runs its command as the machine its host names, a home of its own (<home>/m/<host>), as the stand-in
// hc's exec does; rsync runs over it unchanged.
const FAKE_SSH = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), { spawnSync } = require("child_process");
const a = process.argv.slice(2);
let i = 0;
while (i < a.length && a[i].startsWith("-")) i += ["-o", "-l", "-p", "-i", "-e"].includes(a[i]) ? 2 : 1;
const host = a[i].replace(/^.*@/, "").replace(/:.*$/, ""), cmd = a.slice(i + 1).join(" ");
fs.appendFileSync(path.join(process.env.HOME, "ssh.log"), JSON.stringify([host, cmd.slice(0, 60)]) + "\\n");
if (fs.existsSync(path.join(process.env.HOME, ".unreachable-" + host))) { console.error("ssh: connect to host " + host + " port 22: Connection refused"); process.exit(255); }
const home = path.join(process.env.HOME, "m", host);
fs.mkdirSync(home, { recursive: true });
const r = spawnSync("/bin/sh", ["-c", cmd], { cwd: home, env: { ...process.env, HOME: home }, stdio: "inherit" });
process.exit(r.status ?? 1);
`;

export function standIns(home) {
  const bin = join(home, ".test-bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, text] of [["hc", FAKE_HC], ["gh", fakeGh(home)], ["ssh", FAKE_SSH]]) {
    writeFileSync(join(bin, name), text);
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

// The live terminals the stand-in herdr-core has (started by the hub, or put there by a test); with `all`, the finished too.
export const fakeTerminals = (home, { all = false } = {}) =>
  (existsSync(join(home, ".fake-hc.json")) ? JSON.parse(readFileSync(join(home, ".fake-hc.json"), "utf8")).terminals ?? [] : []).filter((t) => all || t.state !== "finished");
// Those terminals but the slots' shells (hub/slot-tab.js): their agents', and any a test put there.
export const agentTerminals = (home) => fakeTerminals(home).filter((t) => !t.labels?.["coord.shell"]);
// A machine under the hub, in its stand-in herdr-core, reached as u@<name> (the stand-in ssh's home <home>/m/<name>).
export function putMachine(home, name) {
  editHc(home, (state) => {
    if (!state.machines.some((m) => m.name === name)) state.machines.push({ name, target: `u@${name}` });
  });
}
export function putTerminal(home, t) {
  editHc(home, (state) => {
    state.terminals = [...(state.terminals ?? []), { labels: {}, status: null, state: "live", ...t }];
  });
}

// The Herdr app's layout of a machine's spaces ("" the hub's own), the document herdr-app it keeps in that machine's
// herdr-core, as the app leaves it after looking at its terminals (its source, src/window.rs adopt_layout): a pane whose
// terminal ended is taken out, its place given to what's beside it; a labelled terminal in no pane is put in the tab its
// labels name, to the right of the last pane at half its width, or in a tab or space made for it.
export function herdrApp(home, on = "") {
  const file = join(home, ".fake-hc.json");
  const state = JSON.parse(readFileSync(file, "utf8"));
  const docs = ((state.docs ??= {})[on] ??= {});
  const doc = (docs["herdr-app"] ??= { value: null, version: 0 });
  const value = structuredClone(doc.value ?? { spaces: [] });
  const local = (t) => (on ? t.address.slice(on.length + 1) : t.address);
  const here = (state.terminals ?? []).filter((t) => t.state !== "finished" && (on ? t.address.startsWith(`${on}/`) : !t.address.includes("/")));
  const live = new Set(here.map(local));
  const kept = (n) => {
    if (n.type === "block") return !n.content?.terminal || live.has(n.content.terminal) ? n : null;
    const children = (n.children ?? []).map(kept).filter(Boolean);
    if (!children.length) return null;
    return children.length === 1 ? { ...children[0], size: n.size } : { ...n, children };
  };
  for (const s of value.spaces) {
    for (const t of s.tabs) {
      const root = kept(t.root);
      t.root = root && (root.type === "block" ? { id: t.id, type: "row", children: [root] } : { ...root, id: t.id });
    }
    s.tabs = s.tabs.filter((t) => t.root);
  }
  value.spaces = value.spaces.filter((s) => s.tabs.length);
  const placed = new Set(JSON.stringify(value).match(/"terminal":"[^"]+"/g)?.map((m) => m.slice(12, -1)) ?? []);
  for (const t of here.filter((t) => t.labels?.["herdr.space"] && !placed.has(local(t)))) {
    const { "herdr.space": space, "herdr.tab": tab } = t.labels;
    let s = value.spaces.find((x) => x.id === space);
    if (!s) value.spaces.push((s = { id: space, name: "", folder: t.cwd, tabs: [] }));
    const block = { id: `app-${local(t)}`, type: "block", content: { terminal: local(t) }, size: { weight: 1 } };
    const at = s.tabs.find((x) => x.id === tab);
    if (!at) s.tabs.push({ id: tab, name: "", root: { id: tab, type: "row", children: [block] } });
    else if (at.root.type === "row") at.root.children.push(block);
    else at.root = { id: tab, type: "row", children: [{ ...at.root, id: `${tab}-was`, size: { weight: 1 } }, block] };
  }
  if (JSON.stringify(value) !== JSON.stringify(doc.value)) docs["herdr-app"] = { value, version: doc.version + 1 };
  writeFileSync(file, JSON.stringify(state));
  return value;
}

// What the user sees of a space: each of its tabs' panes, { terminal, left, top, width, height } in hundredths of it.
export function panesIn(home, space, on = "") {
  const part = (n, x, y, w, h) => {
    if (n.type === "block") return [{ terminal: n.content.terminal, left: Math.round(x), top: Math.round(y), width: Math.round(w), height: Math.round(h) }];
    const total = n.children.reduce((sum, c) => sum + (c.size?.weight ?? 1), 0);
    let at = 0;
    return n.children.flatMap((c) => {
      const share = (c.size?.weight ?? 1) / total;
      const before = at;
      at += share;
      return n.type === "column" ? part(c, x, y + before * h, w, share * h) : part(c, x + before * w, y, share * w, h);
    });
  };
  return (herdrApp(home, on).spaces.find((s) => s.id === space)?.tabs ?? []).map((t) => part(t.root, 0, 0, 100, 100));
}

// What herdr-core does when it loses a kept terminal's program (its machine restarted, or a signal killed it): the
// terminal stays live, the machine's shell running in its place, alone in it, its labels kept.
export function loseProgram(home, address) {
  setTerminal(home, address, { argv: ["/bin/zsh", "-l"], status: null, state: "live", pid: 9000, foreground: { argv: ["/bin/zsh", "-l"], pid: 9000 } });
}

// A slot's record as the hub's State keeps it (read through its log, as the hub does).
export const slotRecord = (home, slot) => node(home, `const { readSlot } = await import(mod + "/worker/records.js"); console.log(JSON.stringify(readSlot(${JSON.stringify(slot)})));`);

// Some of the hub's settings changed, as the hub changes them (an Event on its log).
export const setHub = (home, change) => node(home, `const { setHubSettings } = await import(mod + "/worker/hub-settings.js"); console.log(JSON.stringify(setHubSettings(${JSON.stringify(change)})));`);

// One of the user's profiles kept on the hub as given (an Event on its log, unchecked, so a broken one can be kept).
export const keepProfile = (home, name, profile) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "profile.saved", name: ${JSON.stringify(name)}, profile: ${JSON.stringify(profile)} }); console.log("{}");`);

// A stand-in claude on PATH answering each call with the next line of answers.json, its last argument (the prompt)
// kept in prompt-<n>.
export function fakeClaude(home, answers) {
  const bin = `${home}/bin`;
  sh(home, `mkdir -p "${bin}"`);
  writeFileSync(`${home}/answers.json`, answers.map((a) => JSON.stringify({ structured_output: a })).join("\n") + "\n");
  writeFileSync(`${bin}/claude`, `#!/bin/sh\nn=$(cat "${home}/calls" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${home}/calls"\nfor a; do last="$a"; done; printf %s "$last" > "${home}/prompt-$n"\nsed -n "\${n}p" "${home}/answers.json"\n`);
  chmodSync(`${bin}/claude`, 0o755);
  return bin;
}

// A plan in the plan format, as an agent stages it: `dir` made holding a plan.json saying `words`, with `more`'s fields
// over it (undefined takes one out), and `files` beside it. Says dir, the path to publish.
export function planIn(dir, words = "The plan.", more = {}, files = {}) {
  const plan = { title: "A plan", problem: words, today: "It works this way.", solution: "Fix it.", pros: ["It works."], cons: ["It takes a day."], ...more };
  for (const [path, text] of Object.entries({ "plan.json": JSON.stringify(plan), ...files })) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

// A document as an earlier hub kept it: one version holding `files` (each path's text), as they were then. `noted`: what
// the version says of being a plan, such as { plan: true }; nothing from before plans had one format.
export const publishedBefore = (home, slug, name, files, noted = {}) => node(home, `
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const { show } = await import(mod + "/worker/issues.js"); const { HUB } = await import(mod + "/worker/folders.js");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  const i = show(${JSON.stringify(slug)});
  const dir = [HUB(), "docs", i.repo, i.slug, ${JSON.stringify(name)}, "1"].join("/");
  for (const [path, text] of Object.entries(${JSON.stringify(files)})) {
    mkdirSync((dir + "/" + path).replace(/\\/[^/]*$/, ""), { recursive: true });
    writeFileSync(dir + "/" + path, text);
  }
  hubLog().append({ type: "doc.saved", repo: i.repo, slug: i.slug, name: ${JSON.stringify(name)}, doc: { title: ${JSON.stringify(name)}, publisher: "demo@t1", versions: [{ n: 1, at: "2026-12-01T00:00:00.000Z", by: "demo@t1", ...${JSON.stringify(noted)} }] } });
  console.log("{}");`);
