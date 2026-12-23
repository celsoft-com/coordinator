// What the hub's machine work tests share (work-*.test.js): a hub on machine m reached by the mod through its API,
// what herdr-core runs in an agent's tab, and the hub's commands, bus types and server parts run as the hub runs them.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fake } from "herdr";
import { scratch, makeRepo, makeHub, env, MOD, appMods, API, fakeHubApi, setHub, standIns, fakeTerminals, putTerminal, putMachine, node, placeOn } from "./helpers.js";

export const resetFake = () => {
  Object.assign(fake, { exec: null, runs: [], notes: [], shared: {}, knownAgents: null, spaces: [], agents: [], bin: null });
};

export const slots = await import(join(MOD, "slots.js"));

export const close = await import(join(MOD, "feature-close.js"));

export const hubRun = (home, ...args) => execFileSync("node", [join(MOD, "hub/hub-run.js"), ...args], { cwd: home, env: env(home), encoding: "utf8" });

export const AGENT = (await import(join(MOD, "shared", "shared.js"))).agentArgv().join(" ");

export const { SHIM } = await import(join(MOD, "shared/shared.js"));

// A hub on machine "m" (agents run there too), reached by the mod through its API, with the stand-in herdr-core
// and gh on its PATH, and repo demo on its list.
export function workHub(t, { machines = ["m"] } = {}) {
  // Its real path, as git reports it (the system's temp folder is behind a link on macOS).
  const home = realpathSync(scratch(t));
  fake.homes = { m: home };
  makeRepo(home, "demo");
  makeHub(home);
  setHub(home, { self: "m", machines });
  fakeHubApi(fake);
  fake.shared["coordinator.settings"] = { seen: { machine: "m", development: "~/Development", online: true }, api: { m: API("m") } };
  fake.coordCurrent = ["m"];
  fake.appHome = scratch(t);
  execFileSync("ln", ["-s", appMods(), join(fake.appHome, "mods")]);
  fake.shared["coordinator.checks"] = Object.fromEntries(machines.map((m) => [m, { problems: [], at: 0 }]));
  fake.bin = standIns(home);
  for (const m of machines.filter((m) => m !== "m")) putMachine(home, m);
  // The user's login shell there: one that runs a command as it is, with the tests' PATH.
  const shell = process.env.COORD_SHELL;
  process.env.COORD_SHELL = join(home, ".test-bin/plain-shell");
  t.after(() => {
    fake.bin = null;
    if (shell === undefined) delete process.env.COORD_SHELL;
    else process.env.COORD_SHELL = shell;
  });
  return home;
}

// What Herdr's tab would run, run where the hub started it: { code, args } of the Claude coord agent started.
export async function runTab(t, home, term) {
  writeFileSync(join(home, ".test-bin/claude"), `#!/bin/sh\nprintf '%s\\n' "$*" > "${home}/claude.args"\n`);
  chmodSync(join(home, ".test-bin/claude"), 0o755);
  const bin = join(home, ".local/share/coordinator/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "coord"), `#!/bin/sh\nexec node "${join(MOD, "worker/coord.js")}" "$@"\n`);
  chmodSync(join(bin, "coord"), 0o755);
  const p = spawn(term.argv[0], term.argv.slice(1), { cwd: term.cwd, env: env(home), stdio: "ignore" });
  t.after(() => p.kill("SIGKILL"));
  const code = await new Promise((resolve) => p.on("exit", resolve));
  return { code, args: readFileSync(join(home, "claude.args"), "utf8") };
}

// What herdr-core does with an agent's tab: runs it as it really runs, with a PATH of herdr-core's own that has no
// claude on it, the user's login shell giving `login` (folders); then keeps what it saw: a status once Claude ran
// there, else the terminal finished with its exit code and what it printed.
export async function herdrRuns(t, home, term, login) {
  const nodeBin = join(home, ".node-bin");
  if (!existsSync(nodeBin)) {
    mkdirSync(nodeBin);
    symlinkSync(process.execPath, join(nodeBin, "node"));
  }
  // coord installed there as on any machine: its bin/coord running this checkout's code.
  const coordHome = join(home, ".local/share/coordinator");
  if (!existsSync(join(coordHome, "bin/coord"))) {
    mkdirSync(join(coordHome, "bin"), { recursive: true });
    writeFileSync(join(coordHome, "bin/coord"), SHIM);
    chmodSync(join(coordHome, "bin/coord"), 0o755);
    symlinkSync(MOD, join(coordHome, "current"));
  }
  const loginShell = join(home, ".test-bin/login-shell");
  writeFileSync(loginShell, `#!/bin/sh\nPATH="${[...login, nodeBin, "/usr/bin", "/bin"].join(":")}"; export PATH\nshift\nexec /bin/sh -c "$1"\n`);
  chmodSync(loginShell, 0o755);
  let out = "";
  const code = await new Promise((resolve) => {
    const p = spawn(term.argv[0], term.argv.slice(1), { cwd: term.cwd, env: { HOME: home, PATH: `${nodeBin}:/usr/bin:/bin`, SHELL: loginShell, HC_TERMINAL_ID: term.address } });
    t.after(() => p.kill("SIGKILL"));
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("exit", resolve);
  });
  const ran = existsSync(join(home, "claude.args"));
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  const terminal = kept.terminals.find((x) => x.address === term.address);
  Object.assign(terminal, ran ? { status: "working" } : { state: "finished", exit_code: code, screen: out });
  writeFileSync(file, JSON.stringify(kept));
  return { code, out, args: ran ? readFileSync(join(home, "claude.args"), "utf8") : null };
}

// A message to a slot with no agent woken as the server's process wakes it (slot wake, --from the sender), while
// herdr-core runs its tab: { wake, tab, calls } with the hub's server methods it called.
export async function wakeWhileHerdrRuns(t, home, login) {
  const script = `const mod = ${JSON.stringify(MOD)}; const { runHere } = await import(mod + "/worker/coord.js"); const calls = [];
    const log = (k) => (p) => (calls.push([k, p]), k === "peek" ? "Messages came for this slot while no agent was running here:\\n\\nFrom web@t1: Please look at the login page." : k === "admit" ? { held: false } : {});
    const out = await runHere(["slot", "wake", "demo@t1", "--from", "web@t1"], { methods: { peek: log("peek"), take: log("take"), admit: log("admit"), send: log("send") } });
    console.log(JSON.stringify({ ...out, calls }));`;
  const proc = spawn("node", ["--input-type=module", "-e", script], { env: { ...env(home), COORD_START_WAIT_MS: "30000" } });
  t.after(() => proc.kill("SIGKILL"));
  let stdout = "";
  proc.stdout.on("data", (d) => (stdout += d));
  const exited = new Promise((resolve) => proc.on("exit", resolve));
  let term = null;
  for (let i = 0; i < 200 && !term; i++) {
    await new Promise((res) => setTimeout(res, 100));
    term = fakeTerminals(home).find((x) => x.labels["coord.slot"] === "demo@t1") ?? null;
  }
  assert.ok(term, "the hub opened the slot's terminal");
  const tab = await herdrRuns(t, home, term, login);
  await exited;
  return { ...JSON.parse(stdout.trim().split("\n").pop()), tab };
}

// A slot's worktree with a Claude started in it by hand: a process under terminal t7's in space sp1, with Claude's
// own record of its session. The process, ended by the test.
export function handStarted(t, home) {
  hubRun(home, "repos", "add", "org/demo");
  placeOn(home, "demo", "t5");
  const worktree = join(home, ".herdr/worktrees/demo/t5");
  execFileSync("git", ["-C", join(home, "Development/repos/org/demo"), "worktree", "add", "-q", "-b", "t5", worktree], { env: env(home) });
  const old = spawn("sleep", ["30"]);
  t.after(() => old.kill());
  execFileSync("mkdir", ["-p", join(home, ".claude/sessions")]);
  writeFileSync(join(home, ".claude/sessions", `${old.pid}.json`), JSON.stringify({ pid: old.pid, sessionId: "abc-123" }));
  putTerminal(home, { address: "t7", pid: process.pid, cwd: home, argv: ["claude"], status: "idle", labels: { "herdr.space": "sp1", "herdr.tab": "tb1" } });
  return { worktree, old };
}

// The slots and groups the hub's State has now.
export const slotsOf = (home) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); const s = hubLog().state(); console.log(JSON.stringify({ slots: Object.keys(s.slots ?? {}), groups: Object.keys(s.groups ?? {}) }));`);

export const branches = (home, repo = "demo") => execFileSync("git", ["-C", join(home, "Development/repos/org", repo), "branch", "--format=%(refname:short)"], { encoding: "utf8" }).split("\n").filter(Boolean);

// One of the console's bus types, as the hub's /mcp runs it: { code, stdout, stderr, seen } with the commands it ran.
export const asConsole = (home, type, body) =>
  node(home, `const { handleUser } = await import(mod + "/hub/bus.js"); const { answer } = await import(mod + "/hub/api.js");
    const seen = [];
    const out = await handleUser(${JSON.stringify(type)}, ${JSON.stringify(body)}, (args, env, input) => (seen.push(args), answer(args, input, null, null)));
    console.log(JSON.stringify({ ...out, seen }));`);

// The hub's State, as the mod's copy would have it.
export const stateOf = (home) => node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state()));`);

// Each slot's agent, as the hub's server keeps it in State from herdr-core's terminals: { slot: { machine, address,
// status } }, appended only when it changed.
export const keepAgents = (home) => node(home, `const { agentKeeper } = await import(mod + "/hub/server.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
  const { execFileSync } = await import("node:child_process"); const { HC } = await import(mod + "/worker/hc.js");
  const before = hubLog().state().seq;
  const keeper = agentKeeper(hubLog(), (done) => done(execFileSync(HC, [], { encoding: "utf8" })));
  keeper.read();
  console.log(JSON.stringify({ agents: hubLog().state().agents ?? null, appended: hubLog().state().seq - before }));`);

// The hub's messages as its server runs them: its own delivery (hc send, never waiting) and agent keeper, telling
// it after each read; runs `code` with mail, keep (reads the agents) and typed (what the agent's terminal took).
export const onHub = (home, code, more) => node(home, `
  const { messages } = await import(mod + "/hub/messages.js");
  const { agentKeeper, deliver, inSlots } = await import(mod + "/hub/server.js");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  const { HC } = await import(mod + "/worker/hc.js");
  const { execFileSync } = await import("node:child_process");
  const { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, rmdirSync } = await import("node:fs");
  const hc = (...a) => execFileSync(HC, a, { encoding: "utf8" });
  const listed = () => readFileSync(process.env.HOME + "/.fake-hc.json", "utf8");
  // The stand-in hc's file changed as herdr-core's state changes, holding its lock, since hc calls run meanwhile.
  const hcEdit = (change) => {
    const file = process.env.HOME + "/.fake-hc.json";
    const lock = file + ".lock";
    for (let i = 0; ; i++) {
      try { mkdirSync(lock); break; } catch {
        if (i > 2000) { rmSync(lock, { recursive: true, force: true }); continue; }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
    try {
      const k = JSON.parse(listed());
      change(k);
      writeFileSync(file + ".tmp", JSON.stringify(k));
      renameSync(file + ".tmp", file);
    } finally {
      rmdirSync(lock);
    }
  };
  const mail = messages({ log: hubLog(), agents: () => inSlots(JSON.parse(hc()).terminals), hc, deliver });
  const hooks = [() => mail.release()];
  const keep = () => agentKeeper(hubLog(), (done) => done(hc()), hooks).read();
  const typed = () => JSON.parse(listed()).terminals.flatMap((t) => t.typed ?? []);
  const until = async (ok) => {
    for (let i = 0; i < 600; i++) if (ok()) return; else await new Promise((d) => setTimeout(d, 50));
    throw new Error("Waited 30 seconds for " + ok);
  };
  const sent = (to) => hubLog().state().messages.filter((m) => m.to === to).map((m) => [m.message.replace(/ on .*$/, ""), m.state]);
  ${code}`, more);

// The throttle as the hub's server keeps it (its Throttles, its bringer, and its methods), on machine m, saving to the
// hub's log; each script below ticks it and brings back what it readies, as the server does, with no mod loaded.
export const SERVER_THROTTLE = `
  const { Throttles } = await import(mod + "/worker/throttle.js");
  const { bringer } = await import(mod + "/hub/server.js");
  const { runHere } = await import(mod + "/worker/coord.js");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  const work = await import(mod + "/hub/work.js");
  const log = hubLog();
  const GB = 1024 ** 3;
  let available = 8 * GB;
  const throttle = new Throttles(log.state().throttle, { hc: () => "", tell: () => {}, user: () => {}, on: () => true, agents: () => [],
    readings: () => ({ m: { sample: { total: 16 * GB, available, swap: 0 }, memory: {} } }), save: (all) => log.append({ type: "throttle.saved", throttle: all }) });
  const told = [];
  const methods = { throttleDone: ({ slot }) => throttle.done(slot), admit: (s) => throttle.admit(s), peek: () => "", take: () => {}, send: (m) => (told.push(m.message), m) };
  const runs = [];
  const bring = bringer((slot) => runs.push(runHere(["throttle", "bring", slot], { methods })));
  const ready = () => Object.values(log.state().throttle.machines ?? {}).flatMap((m) => m.ready ?? []);
  const away = () => Object.values(log.state().throttle.machines ?? {}).flatMap((m) => m.away ?? []);
  // Memory clears: the level falls after a minute below, and the first away comes back.
  const clear = (t0) => { available = 8 * GB; for (const now of [t0, t0 + 61_000]) { throttle.tick(now); bring(throttle.status().ready); } };
`;

// A machine whose herdr-core runs in a macOS login that has ended: the tests' stand-in id gives only the uid there
// (as macOS's does then) while <its home>/.login-lost exists, which the stand-in hc's restart takes away.
export function loginLost(home, machine) {
  const id = join(home, ".test-bin/id");
  writeFileSync(id, '#!/bin/sh\n[ -e "$HOME/.login-lost" ] && exec /usr/bin/id -u\nexec /usr/bin/id "$@"\n');
  chmodSync(id, 0o755);
  mkdirSync(join(home, "m", machine), { recursive: true });
  writeFileSync(join(home, "m", machine, ".login-lost"), "");
}

export const hcLog = (home) => (existsSync(join(home, "hc.log")) ? readFileSync(join(home, "hc.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);

// The hub's server reading its slots' agents once, as agentKeeper does each time: { lost, agents }, the Lost Agents it
// told of and State's agents after; the terminals it labels labelled as the server labels them.
export const keeperRead = (home) =>
  node(home, `const { agentKeeper, labelAgent } = await import(mod + "/hub/server.js"); const { hubLog } = await import(mod + "/worker/hub-log.js");
    const lost = []; await new Promise((done) => agentKeeper(hubLog(), undefined, [done], { label: labelAgent, lost: (g) => lost.push(...g) }).read());
    await new Promise((r) => setTimeout(r, 500));
    console.log(JSON.stringify({ lost, agents: hubLog().state().agents ?? {} }));`);

// coord slot recover run as the hub's server runs it, its server's methods answered here: { out, calls }. A message
// sent to a slot is kept for it and peeked by its start, as the server keeps it.
export const recoverRun = (home, pairs, { held = false } = {}) =>
  node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const calls = [];
    const kept = (slot) => calls.filter(([k, p]) => k === "send" && p.to === slot).map(([, p]) => p.message).join("\\n\\n");
    const log = (k) => (p) => (calls.push([k, p]), k === "peek" ? kept(p.slot) : k === "admit" ? { held: ${held} } : {});
    const out = await runHere(["slot", "recover", ...${JSON.stringify(pairs)}], { methods: { peek: log("peek"), take: log("take"), admit: log("admit"), send: log("send") } });
    if (out.code !== 0) throw new Error(out.stderr);
    console.log(JSON.stringify({ ...JSON.parse(out.stdout.trim().split("\\n").pop()), calls }));`, { COORD_START_WAIT_MS: "300" });

// A slot's agent started and running (its Claude reporting a status), seen by the hub's server: its terminal.
export async function runningAgent(t, home, slug) {
  hubRun(home, "issue", "new", slug, "Fix it", "--repos", "demo");
  await slots.startIssue("~/Development", { slug, repos: ["demo"] }, { on: "m" });
  const file = join(home, ".fake-hc.json");
  const kept = JSON.parse(readFileSync(file, "utf8"));
  const term = kept.terminals.find((x) => x.labels["coord.slot"] === `demo@${slug}`);
  Object.assign(term, { status: "working", foreground: { argv: term.argv, pid: term.pid } });
  writeFileSync(file, JSON.stringify(kept));
  const read = keeperRead(home);
  assert.deepEqual(Object.keys(read.agents), [`demo@${slug}`]);
  assert.equal(fakeTerminals(home).find((x) => x.address === term.address).labels["coord.agent"], "1", "labelled coord's own agent start");
  assert.equal(term.keep, true, "started kept, so herdr-core leaves a shell in its place when it loses it");
  return term;
}

// One of an agent's bus types, as the hub's /bus runs it for `slot`: { code, stdout, stderr }.
export const asAgent = (home, slot, type, body) =>
  node(home, `const { handle } = await import(mod + "/hub/bus.js"); const { answer } = await import(mod + "/hub/api.js");
    console.log(JSON.stringify(await handle(${JSON.stringify(slot)}, ${JSON.stringify(type)}, ${JSON.stringify(body)}, (args, env, input) => answer(args, input, ${JSON.stringify(slot)}, null))));`);

// A slot's work committed and landed as the hub lands it (`more`: a piece, not the end): { method, told, ... }.
export function landSlot(home, slot, more = false) {
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", `work in ${slot}`], { cwd: join(home, ".herdr/worktrees", ...slot.split("@")), env: env(home) });
  return node(home, `const { Landings } = await import(mod + "/hub/land.js");
    const told = [];
    const r = new Landings({ landings: {}, save() {} }, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null }).land({ slot: ${JSON.stringify(slot)}, more: ${more} });
    console.log(JSON.stringify({ ...r, told }));`);
}

// A group "team" led by api@lead, at work on api#lead.
export async function ledTeam(home) {
  makeRepo(home, "api");
  hubRun(home, "issue", "new", "lead", "Lead the work", "--repos", "api");
  await slots.startIssue("~/Development", { id: "api#lead" }, { on: "m", group: "team" });
  hubRun(home, "group", "lead", "team", "api@lead");
}

export const demoSlots = (home) => JSON.parse(hubRun(home, "group", "team", "--json")).slots.filter((x) => x.repo === "demo").map((x) => x.slot);
