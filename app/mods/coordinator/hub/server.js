// coord serve: the hub's server, the only one there is, run by herdr-core on the hub as the terminal
// "coordinator" and started on demand by coord there. It answers the mod and agents over the hub's API (the quick
// requests itself), and coord on the hub over a socket in its state folder; keeps the records; lands slots and
// watches their PRs; reads every machine for the throttle; and keeps the user's GitHub accounts given to every
// machine. herdr-core does the listing and delivery.
// Run by Node, never loaded by the mod.

import { createServer } from "node:net";
import { execFile, execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SOCKET, STATE, isHub } from "../worker/folders.js";
import { parseSlot, slotName, slotOfTerminal, agentSlotOf, sender, LABEL, UNREACHABLE, LOCKED, isAgentStart } from "../shared/shared.js";
import { logStore } from "./land.js";
import { changes } from "./changes.js";
import { checkoutOf } from "../worker/repo-settings.js";
import { handlersFor } from "../worker/profiles.js";
import { messages, sendArgs } from "./messages.js";
import { hubLog as openHubLog } from "../worker/hub-log.js";
import { hubSettings } from "../worker/hub-settings.js";
import { Throttles, stats } from "../worker/throttle.js";
import { hc, HC } from "../worker/hc.js";
import { Refusal } from "../worker/refusal.js";
import { live, liveVersion, versionOf, versionFile, ROOT } from "../worker/install-code.js";
import { startSignIn } from "../worker/accounts.js";
import * as api from "./api.js";
import { agentMachines, coordOn, isSelf, selfName } from "../worker/machines.js";
import { writeSlot, readSlot, setBadge, TONES } from "../worker/records.js";
import { step, keep, countOf, REMINDING } from "../worker/reminders.js";
import { placeOf } from "./watcher.js";
import { readmitter } from "./readmit.js";
import { HUB_FEATURES } from "./features.js";
import { FEATURES } from "../shared/features.js";
import { limitedOn } from "../shared/feature-limit.js";
import { createInterface } from "node:readline";

import { report } from "../worker/errors.js";
import { moveIn } from "../worker/secrets-store.js";
const WATCH_MS = 60_000;
const REPOS_MS = 2 * 60_000;
const GIVE_MS = 10 * 60_000;
const READ_MS = 20_000;
const STAGE_TEXT = LABEL.stageText;
const STAGE = LABEL.stage;
const HERE = dirname(fileURLToPath(import.meta.url));

// The throttle's ready entries brought back (`start(slot)`: coord throttle bring, in a process of its own), each once
// per readying, however many times it's called while it stays ready; one left by a server that stopped mid-bring is
// brought by the next server's.
export function bringer(start) {
  const bringing = new Set();
  return (ready) => {
    const now = new Map(ready.map((r) => [`${r.slot}|${r.at}`, r.slot]));
    for (const k of bringing) if (!now.has(k)) bringing.delete(k);
    for (const [key, slot] of now) {
      if (bringing.has(key)) continue;
      bringing.add(key);
      start(slot);
    }
  };
}

// A machine whose herdr-core runs in a macOS login that has ended (its reading's `login` false) has `start` run for it
// (the hub's relogin, in a process of its own) once per loss: not again until it's read healthy, however that went.
// (machine, login) for each reading.
export function reloginer(start) {
  const lost = new Set();
  return (machine, login) => {
    if (login !== false) return void lost.delete(machine);
    if (lost.has(machine)) return;
    lost.add(machine);
    start(machine);
  };
}

// The Error Watcher kept running (hub/watcher.js): `start` (coord errors keep, in a process of its own) when none
// runs and it can, at most once every `every` ms while it's missing. (running, can) for each reading.
export function watcherKeeper(start, every = 60_000) {
  let tried = -Infinity;
  return (running, can) => {
    if (running || !can || Date.now() - tried < every) return;
    tried = Date.now();
    start();
  };
}

// Each machine agents run on as the throttle last read it (`readings`, else why not, `unread`): { [machine]: { reading:
// { memory, swap, disk, load } } | { error } }, rounded as the Machines panel shows it (free memory, swap and free
// disk to a whole percent, load to a tenth), so a reading changes only when what's shown does.
const percent = (n, total) => Math.round((n / total) * 100) * (total / 100);
export const machineStats = (machines, readings, unread = {}) => Object.fromEntries(machines.map((m) => {
  const r = readings[m];
  if (!r) return [m, { error: unread[m] ?? "not read yet" }];
  const { total, available, swap } = r.sample;
  return [m, { reading: {
    memory: { total, available: percent(available, total) },
    swap: percent(swap, total),
    ...(r.disk ? { disk: { total: r.disk.total, free: percent(r.disk.free, r.disk.total) } } : {}),
    ...(r.load ? { load: { now: Math.round(r.load.now * 10) / 10, cores: r.load.cores } } : {}),
  }, ...(r.code ? { code: r.code } : {}), ...(r.errors ? { errors: r.errors } : {}), ...(r.home ? { home: r.home } : {}), ...(r.claude ? { claude: r.claude } : {}) }];
}));

// Each machine's reading into State for the Machines panel, only when what it shows changed.
export function recordStats(log, machines, readings, unread) {
  const kept = log.state().stats ?? {};
  for (const [machine, stats] of Object.entries(machineStats(machines, readings, unread)))
    if (JSON.stringify(kept[machine]) !== JSON.stringify(stats)) log.append({ type: "stats.read", machine, stats });
}

// The code's version: a hash of the files that run, so a client can tell a server running older code.
// The Version this process runs (install-code.js): a server whose isn't current any more restarts on the current one.
export const codeVersion = () => versionOf();

// An older version kept which accounts the user's computer sent in the hub's settings (github_received); nothing reads
// or writes it now, so the server takes it out as it starts.
export function dropReceived(log) {
  if (log.state().hub?.github_received) log.append({ type: "hub.settings", change: { github_received: null } });
}

// The code this server runs (its version.json) in State for the user to see, only when State has it otherwise.
export function recordCode(log, code = versionFile(ROOT)) {
  if (code && JSON.stringify(log.state().server?.code) !== JSON.stringify(code)) log.append({ type: "server.code", code });
}

// Each Feature kept on the hub brought in line with Coordinator's code, as its `shipped` says, as the user.
export function shipFeatures(log) {
  for (const f of FEATURES.filter((f) => f.shipped && f.on === "hub")) {
    const change = f.shipped(log.state().hubPlugins?.hub?.plugins?.[f.name] ?? f.empty());
    if (change) log.append({ type: "plugin.changed", feature: f.name, hub: "hub", change, by: null });
  }
}

// The list of secrets each repo had before there was one, moved into it (worker/secrets-store.js), the user told what's
// left for them to pick.
export function moveSecrets(tell) {
  const { differing } = moveIn();
  if (differing.length) tell(`Repos had different values for ${differing.join(", ")}: pick which to keep in Coordinator (Secrets, in the panel's header). Until you do, scripts run without ${differing.length > 1 ? "them" : "it"}.`);
}

// This machine's own terminals only: herdr-core also lists those of the machines it reaches (machine/t7), and a
// hub's server acts on its own machine alone, never another's agents.
export const ownTerminal = (t) => !String(t.address ?? "").includes("/");


// On the hub, a terminal on a machine agents run on (machine/t7): its agents are the hub's to deliver to.
const onAgentMachine = (t) => isHub() && agentMachines().includes(String(t.address ?? "").split("/")[0]);

// The agents in slots among herdr-core's terminals, as hc with no command lists them (with their labels, which
// ls --json leaves out): each terminal whose program reports a status and whose slot its own start labelled, but its
// shell (whatever the user runs there).
export const inSlots = (terminals) =>
  terminals.filter((t) => t.status && agentSlotOf(t)).map((t) => {
    const s = agentSlotOf(t);
    return { ...s, slot: slotName(s.repo, s.group), address: t.address, status: t.status?.state ?? t.status, idleSince: t.status_ms ?? null, turn: t.turn ?? 0, ...(Object.values(t.records ?? {}).some((r) => r.state === "working") ? { running: true } : {}), ...(t.status?.msg ? { said: t.status.msg } : {}) };
  });

// Each slot's agent running now, from herdr-core's terminals (those of this machine and the machines agents run on):
// { slot: { machine, address, status, turn } }, the machine named as the hub's settings name it, `turn` herdr-core's count
// of the turns its agent has ended (none before its first), `running` true while one at rest has a program of its own
// still going (a command or subagent in the background, which Claude Code reports as a record of its own),
// `said` and `at` what one whose turn failed (status error) says of it and since when.
export function slotAgents(terminals, mine = (t) => ownTerminal(t) || onAgentMachine(t), self = selfName()) {
  const out = {};
  for (const a of inSlots(terminals.filter(mine))) {
    const at = String(a.address);
    out[a.slot] = { machine: at.includes("/") ? at.split("/")[0] : self, address: a.address, status: a.status, ...(a.turn ? { turn: a.turn } : {}), ...(a.running && ["idle", "done"].includes(a.status) ? { running: true } : {}), ...(a.status === "error" ? { said: String(a.said ?? "").slice(0, 200), at: a.idleSince } : {}) };
  }
  return out;
}

// The agents State has (`before`) on machines herdr-core lists but can't reach now, and those at a `silent` address
// (silentAgents, its machine not answering): it leaves their terminals out of its listing until they're back, at the
// same addresses, so each is kept as it was, its status unknown, never taken as ended and then as a new agent.
export function awayAgents(before, machines, silent = new Set()) {
  const away = new Set((machines ?? []).filter((m) => m.state !== "connected").map((m) => m.name));
  return Object.fromEntries(Object.entries(before ?? {}).filter(([, a]) => away.has(a.machine) || silent.has(a.address)).map(([slot, a]) => [slot, { ...a, status: UNREACHABLE }]));
}

// Each agent at rest whose slot's record says it's locked out (readmit.js), its status saying so in place of idle or done.
export const lockedAgents = (slots, agents) =>
  Object.fromEntries(Object.entries(agents).map(([slot, a]) => [slot, slots?.[slot]?.locked && ["idle", "done"].includes(a.status) ? { ...a, status: LOCKED } : a]));

// The addresses of the agents State has (`before`) that a listing leaves out on another machine it calls connected. That's
// one that ended, or one whose machine's link stalls: herdr-core goes on calling it connected for 45 seconds, waits 3 for
// its terminals, then lists none of them. Only the machine itself can say which (hasEnded).
export function silentAgents(before, { terminals, machines }) {
  const listed = new Set((terminals ?? []).map((t) => t.address));
  const connected = new Set((machines ?? []).filter((m) => m.state === "connected").map((m) => m.name));
  return Object.values(before ?? {}).filter((a) => String(a.address).includes("/") && connected.has(a.machine) && !listed.has(a.address)).map((a) => a.address);
}

// Whether the terminal's machine answers that its program ended or that it isn't there (done(true)); a stalled link
// answers nothing, a working one within milliseconds.
const ANSWER_MS = 2000;
const hasEnded = (address, done) =>
  execFile(HC(), ["get", address, "--json"], { encoding: "utf8", timeout: ANSWER_MS }, (e, out, err) => done(e ? refusalKind(err) === "not_found" : JSON.parse(out).state === "finished"));

// This machine's own agents, and on the hub, those on every machine agents run on.
const agents = () => inSlots(JSON.parse(hc()).terminals.filter((t) => ownTerminal(t) || onAgentMachine(t)));

// Reminders: each agent's turns counted from herdr-core, and those due sent while it works (reminders.js), one at a
// time per slot; read without holding the server up. The counts are kept in reminding.json, by slot, so changing
// them never touches the slot's record (whose every change refreshes the user's panel).
const REMIND_MS = 10_000;
// How soon after herdr-core reports a change the slots' agents are read again, and how often they're read anyway.
const AGENTS_SOON_MS = 300;
const AGENTS_MS = 10_000;
// herdr-core's live events, each reading the slots' agents again soon, followed again should they stop.
function followTurns(changed = () => {}) {
  const child = spawn(HC(), ["events", "--json"], { stdio: ["ignore", "pipe", "ignore"] });
  createInterface({ input: child.stdout }).on("line", () => changed());
  child.on("exit", () => setTimeout(() => followTurns(changed), 5000).unref?.());
}

// Lost Agents: each slot whose agent State has (`before`, State's agents) and herdr-core's listing no longer runs,
// because herdr-core lost its program (its machine restarted, or a signal killed it) and put the machine's shell in its
// terminal in place. Only a terminal labelled coord.agent counts (labelAgents: coord's own start, seen running), so a
// Claude the user quit in a shell of theirs never does. [{ slot, address }], the address as the hub's herdr-core names it.
export function lostAgents(before, terminals, now) {
  const at = new Map(terminals.map((t) => [t.address, t]));
  return Object.entries(before ?? {}).flatMap(([slot, a]) => {
    const t = at.get(a.address);
    if (now[slot] || !t || t.state !== "live" || t.status || !t.keep || !t.labels?.[LABEL.agent] || isAgentStart(t.argv)) return [];
    return [{ slot, address: a.address }];
  });
}

// Each agent terminal coord's own start runs, labelled coord.agent once (the label outlives a loss, lostAgents).
export const unlabelled = (terminals) => terminals.filter((t) => t.status && isAgentStart(t.argv) && !t.labels?.[LABEL.agent] && slotOfTerminal(t)).map((t) => t.address);

// An agent terminal labelled coord.agent, without holding the server up.
export const labelAgent = (address) => execFile(HC(), ["label", address, `${LABEL.agent}=1`], () => {});
// Lost Agents' slots brought back in a process of the hub's own (coord slot recover), one at a time.
export const recoverLost = (gone) =>
  spawn(process.execPath, [live("hub/hub-run.js"), "slot", "recover", ...gone.map((g) => `${g.slot}=${g.address}`)], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "" } }).unref();

// The running agents the API refuses given a fresh token (readmit.js) in a process of the hub's own, telling done()
// whether something's left to try again.
export const readmitLocked = (done) =>
  spawn(process.execPath, [live("hub/hub-run.js"), "slot", "readmit"], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "" } }).on("exit", (code) => done(code !== 0)).unref();

// The slots' agents kept in the hub's State (agents.read), read from herdr-core's listing without holding the server
// up, and appended only when they changed; `soon()` reads again shortly after herdr-core reports a change. Each hook
// in `after` runs after each listing, each failing alone (messages held for an agent blocked on a prompt typed in once
// it isn't, the Features' watchAgents); lost()
// is told the Lost Agents a listing finds, before State drops them, and label() each agent terminal to label.
export function agentKeeper(log, list = (done) => execFile(HC(), [], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (e, out) => done(e ? null : out)), after = [], { lost = () => {}, label = () => {} } = {}) {
  let reading = false;
  let again = false;
  let timer = null;
  const read = () => {
    if (reading) return void (again = true);
    reading = true;
    list((out) => {
      let listed = null;
      let asked = [];
      try {
        if (out) {
          listed = JSON.parse(out);
          asked = silentAgents(log.state().agents, listed);
        }
      } catch (e) {
        report("agents", e);
      }
      if (!asked.length) return record(listed);
      const silent = new Set(asked);
      let left = asked.length;
      for (const address of asked)
        hasEnded(address, (ended) => {
          if (ended) silent.delete(address);
          if (!--left) record(listed, silent);
        });
    });
  };
  const record = (listed, silent) => {
    try {
      if (listed) {
        const terminals = (listed.terminals ?? []).filter((t) => ownTerminal(t) || onAgentMachine(t));
        const now = { ...awayAgents(log.state().agents, listed.machines, silent), ...lockedAgents(log.state().slots, slotAgents(terminals, () => true)) };
        for (const address of unlabelled(terminals)) label(address);
        const gone = lostAgents(log.state().agents, terminals, now);
        if (JSON.stringify(log.state().agents ?? {}) !== JSON.stringify(now)) log.append({ type: "agents.read", agents: now });
        if (gone.length) lost(gone);
        for (const hook of after) {
          try {
            hook();
          } catch (e) {
            report("agents", e);
          }
        }
      }
    } catch (e) {
      report("agents", e);
    } finally {
      reading = false;
      if (again) {
        again = false;
        read();
      }
    }
  };
  const soon = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      read();
    }, AGENTS_SOON_MS);
    timer.unref?.();
  };
  return { read, soon };
}
// Each agent's turns counted from herdr-core's listing, and the reminders due kept for its slot (reminders.js), given
// with the answer to its next bus call (api.js).
export function remindAll(list = (done) => execFile(HC(), [], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }, (e, out) => done(e ? null : out)), file = REMINDING()) {
  list((out) => {
    if (!out) return;
    let terminals;
    try {
      terminals = JSON.parse(out).terminals;
    } catch {
      return;
    }
    for (const a of inSlots(terminals.filter((t) => ownTerminal(t) || onAgentMachine(t)))) {
      const rec = readSlot(a.slot);
      if (!rec.reminders?.length) continue;
      const was = countOf(file, a.slot);
      const c = step(was, a, rec.reminders);
      if (JSON.stringify(c) !== JSON.stringify(was)) keep(file, a.slot, c);
    }
  });
}

// The stages landing sets; agents name any other.
const LANDING_STAGES = ["landing", "pr", "landed"];
const STAGE_NAME = /^[a-z][a-z0-9_]{0,23}$/;

// An agent names its slot's stage, shown live on its terminal (every Herdr client sees it) and kept on its issue.
function stage({ from, name, text }) {
  if (!from.slot) throw new Refusal("A stage is a slot's: name it (--slot repo@group), or send stage on the bus.", 2);
  if (!STAGE_NAME.test(name ?? "")) throw new Refusal("A stage is one lowercase word or snake_case, at most 24 characters, such as planning or building.", 2);
  if (LANDING_STAGES.includes(name)) throw new Refusal(`${name} is landing's own stage: land sets it.`, 4);
  const line = (text ?? "").split("\n")[0].slice(0, 200);
  if (from.address) hc("label", from.address, `${STAGE}=${name}`, `${STAGE_TEXT}=${line}`);
  writeSlot(from.slot, { stage: { name, text: line || null, at: new Date().toISOString() } });
  return { slot: from.slot, stage: name, text: line || null };
}




// A request from a slot (on the bus) with its agent's terminal, found among `agents()`, so labels reach it.
export const addressed = (from, agents) => (from?.slot && !from.address ? { ...from, address: agents().find((a) => a.slot === from.slot)?.address ?? null } : from);

// The hub's delivery (messages.js deliver), never holding its server up: hc send waits while the user has an unfinished
// draft in the agent's terminal, so it runs on its own; it refuses a program blocked on a prompt, and one just started
// whose output hasn't settled (unavailable, nothing typed), and one whose program ended as it went out (finished),
// which are no errors: the message is held and typed in as the hub next reads its agents, or kept for the slot's next
// agent once that read shows this one gone (messages.js notTaken, release).
const HELD_KINDS = ["blocked", "unavailable", "finished"];
const refusalKind = (err) => {
  try {
    return JSON.parse(err).error?.kind ?? null;
  } catch {
    return null;
  }
};
export const deliver = (address, text, failed, { only, sent } = {}) =>
  execFile(HC(), sendArgs(address, text, only), { encoding: "utf8" }, (e, _out, err) => {
    if (!e) return sent?.();
    if (!only && !HELD_KINDS.includes(refusalKind(err))) report(`delivering to ${address}`, String(err || e.message));
    failed();
  });

// The Features' hooks on each read of the slots' agents (hub/features.js `watchAgents`), each made once, each failing
// alone; `tell` sends the user a message.
export function agentWatchers(features = HUB_FEATURES, send = deliver, clock = Date.now, tell = () => {}) {
  const watchers = features.filter((f) => f.watchAgents).map((f) => ({ name: f.name, watch: f.watchAgents() }));
  return (log) => {
    const ctx = { state: log.state(), now: clock(), tell, deliver: (address, text, { only, sent, failed = () => {} } = {}) => send(address, text, failed, { only, sent }) };
    for (const w of watchers) {
      try {
        w.watch({ ...ctx, change: (change) => log.append({ type: "plugin.changed", feature: w.name, hub: "hub", change, by: null }) });
      } catch (e) {
        report(`the ${w.name} Feature`, e);
      }
    }
  };
}

// path: the client's PATH, since the terminal herdr-core runs this in may have a thinner one (no hc, gh, git).
export function serve(path) {
  if (path) process.env.PATH = path;
  mkdirSync(STATE(), { recursive: true });
  // The hub's State, changed only by Events on its log (log.js); seeded the first time from the files kept before it.
  const hubLog = openHubLog(join(STATE(), "log"));
  // Events other processes append (coord land, the PR watcher) reach the mod's waiting requests at once.
  hubLog.follow();
  const mail = messages({ log: hubLog, agents, hc, deliver });
  const history = changes();
  // Each machine's memory and its agents', read every 20 seconds (the hub's own computer here, the rest with coord
  // stats there, never holding the server up); a machine out of reach has no reading, and its level holds.
  const readings = {};
  // Why each machine had no reading the last time (its error), for the Machines panel.
  const unread = {};
  const machineOfTerminal = (t) => (String(t.address).includes("/") ? String(t.address).split("/")[0] : selfName());
  const throttle = new Throttles(hubLog.state().throttle ?? {}, {
    self: selfName(),
    // On its own, never waiting here (closing an agent waits while the user has a draft in its terminal).
    hc: (...a) => execFile(HC(), a, () => {}),
    tell: (slot, message) => mail.send({ from: { name: "coordinator" }, to: slot, message }),
    user: (message) => mail.send({ from: { name: "coordinator" }, to: "user", message }),
    // Every agent in a slot, on every machine herdr-core reaches, with its status, idle since, and machine.
    agents: () =>
      inSlots(JSON.parse(hc()).terminals).map((a) => ({ ...a, machine: machineOfTerminal(a) })),
    readings: () => readings,
    // Switched off in the hub's settings ("throttle": false), it holds and closes nothing.
    on: () => hubSettings().throttle !== false,
    limited: (machine, now) => limitedOn(hubLog.state(), machine, now),
    save: (all) => hubLog.append({ type: "throttle.saved", throttle: all }),
  });
  // Each agent the throttle readied to come back brought back by the hub, in a process of its own.
  const bringBack = bringer((slot) => spawn(process.execPath, [live("hub/hub-run.js"), "throttle", "bring", slot], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "" } }).unref());
  const relogin = reloginer((m) => spawn(process.execPath, [live("hub/hub-run.js"), "machine", "relogin", m], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "" } }).unref());
  const keepWatcher = watcherKeeper(() => spawn(process.execPath, [live("hub/hub-run.js"), "errors", "keep"], { cwd: homedir(), detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "", HC_TERMINAL_ID: "" } }).unref());
  let reading = false;
  const readMachines = async () => {
    if (reading) return;
    reading = true;
    try {
      const terminals = JSON.parse(hc()).terminals;
      const self = selfName();
      // The hub's own computer, when agents run on it.
      if (agentMachines().includes(self) || terminals.some((t) => ownTerminal(t) && t.status && slotOfTerminal(t))) readings[self] = stats(terminals);
      else delete readings[self];
      // Every machine at once, so one asleep or out of reach delays none of the others.
      await Promise.all(agentMachines().filter((m) => !isSelf(m)).map(async (m) => {
        try {
          const r = JSON.parse(await coordOn(m, ["stats"], 30));
          readings[m] = { sample: r.sample, disk: r.disk, load: r.load, code: r.code, errors: r.errors, home: r.home, claude: r.claude, memory: Object.fromEntries(Object.entries(r.memory ?? {}).map(([a, b]) => [`${m}/${a}`, b])) };
          delete unread[m];
          relogin(m, r.login);
        } catch (e) {
          delete readings[m];
          unread[m] = String(e.message ?? e).trim().split("\n").pop() || "out of reach";
        }
      }));
      keepWatcher(terminals.some((t) => ownTerminal(t) && t.labels?.[LABEL.watcher]), !placeOf(hubLog.state()).why);
      throttle.tick();
      bringBack(throttle.status().ready);
      recordStats(hubLog, agentMachines(), readings, unread);
    } catch (e) {
      report("throttle", e);
    } finally {
      reading = false;
    }
  };
  const withAddress = (from) => addressed(from, agents);
  const watchAgents = agentWatchers(undefined, undefined, undefined, (message) => mail.send({ from: { name: "coordinator" }, to: "user", message }));
  const landingStore = logStore();
  rmSync(SOCKET(), { force: true });
  const version = codeVersion();
  const fresh = () => liveVersion() === version;
  // Another Version current: this server stops, and its loop (server-link.js SERVER_LOOP) starts the current one.
  setInterval(() => {
    if (!fresh()) process.exit(0);
  }, 5000).unref();
  // The hub's API at its Tailscale name, once its certificate is there; refused (logged, and tried again by the next
  // `hub token`) without Tailscale. Once it listens, the hub checks whether its address moved (`coord hub address`,
  // in a process of its own) and renews its certificate each day.
  let api_ = null;
  const listenApi = () => {
    api_ ??= api.listen((m) => report("hub API", m), fresh, () => methods).then(
      (servers) => {
        if (servers) api.runCoord(["hub", "address"]).then((r) => r.code !== 0 && report("hub address", r.stderr));
        return servers;
      },
      (e) => {
        report("hub API", e);
        api_ = null;
        throw e;
      });
    return api_;
  };
  listenApi().catch(() => {});
  setInterval(() => api.renew().catch((e) => report("hub API certificate", e)), 24 * 3600_000).unref();
  // One look as the server starts too: what the server before it was still to try, or was never asked.
  const tokenRefused = readmitter(readmitLocked);
  setTimeout(tokenRefused, 15_000).unref();
  const methods = {
    // The API refused an agent's token (api.js).
    tokenRefused,
    hello: () => ({ version, pid: process.pid }),
    ls: () => agents(),
    // A request on the bus names its slot, not its terminal: the slot's agent's is found here, so its labels show.
    // The hub's State, and the Events after a number (waiting a while for one), for the mod's own copy.
    hubState: () => ({ seq: hubLog.state().seq, state: hubLog.state() }),
    events: ({ after, wait = true }) => (wait ? hubLog.wait(after) : hubLog.after(after)),
    send: (p) => mail.send({ ...p, from: withAddress(p.from) }),
    log: (p) => mail.log(p),
    take: (p) => mail.take(p),
    peek: (p) => mail.peek(p),
    waiting: () => mail.waiting(),
    inbox: () => mail.inbox(),
    seen: (p) => mail.markSeen(p),
    stage: (p) => stage({ ...p, from: withAddress(p.from) }),
    changes: (p) => {
      const { checkout, base } = p.from ? checkoutOf(p.repo) : {};
      return history.read(p.repo, { ...p, checkout, base });
    },
    status: () => landingStore.get(),
    slot: ({ slot }) => ({ ...readSlot(slot), watching: landingStore.get().landings[slot] ?? null }),
    throttle: () => throttle.status(),
    // Each machine agents run on as the throttle last read it: { reading: { memory, swap, disk, load } } or { error }.
    admit: (p) => throttle.admit(p),
    paused: ({ from }) => throttle.paused(from.slot, from.address ?? agents().find((a) => a.slot === from.slot)?.address ?? null),
    throttleDone: ({ slot }) => throttle.done(slot),
    badge: ({ from, slot, name, label, tone }) => {
      if (!parseSlot(slot)) throw new Refusal(`${slot} isn't a slot: repo@group.`, 2);
      if (!name?.trim()) throw new Refusal("A badge needs a name, which keys it.", 2);
      if (tone && !TONES.includes(tone)) throw new Refusal(`A badge's tone is ${TONES.join(", ")}.`, 2);
      return setBadge(slot, { name: name.trim(), label: label?.trim(), tone, by: sender(from) });
    },
    // GitHub's sign-in, run here by gh as this server's child, so it outlives the call that started it.
    // The hub's API, listening once the hub has a token (coord hub token asks after making one).
    listenApi: async () => ({ listening: Boolean(await listenApi()) }),
    githubSignIn: ({ login }) => startSignIn(login ?? null),
    stop: () => {
      setImmediate(() => process.exit(0));
      return { stopping: true };
    },
  };
  const server = createServer((conn) => {
    let buffer = "";
    conn.on("data", (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        // A method may answer later (a promise), as GitHub's sign-in does once gh gives its code.
        const failed = (e) => ({ error: { message: e.message, code: e instanceof Refusal ? e.code : 1 } });
        Promise.resolve()
          .then(() => {
            const { method, params } = JSON.parse(line);
            if (!methods[method]) throw new Refusal(`unknown method ${method}`, 2);
            return methods[method](params ?? {});
          })
          .then((result) => ({ result }), failed)
          .then((reply) => conn.write(`${JSON.stringify(reply)}\n`));
      }
    });
  });
  server.listen(SOCKET(), () => console.log(`coord serving on ${SOCKET()} (${version})`));
  // Landings watched from a process of its own (coord landings watch), never in this one.
  const watch = () => spawn(process.execPath, [live("hub/hub-run.js"), "landings", "watch"], { detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "" } }).unref();
  setInterval(watch, WATCH_MS);
  // Each repo's own settings and profiles read again now and then, from a process of its own, into State when they
  // say something new (a landing changed them, a teammate pushed).
  const readRepos = () => spawn(process.execPath, [live("hub/hub-run.js"), "repos", "read"], { detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "" } }).unref();
  setInterval(readRepos, REPOS_MS);
  setTimeout(readRepos, 5_000).unref?.();
  // The worktrees of the hub's repos on every machine agents run on, read into State the same way.
  const readWorktrees = () => spawn(process.execPath, [live("hub/hub-run.js"), "worktrees", "read"], { detached: true, stdio: "ignore", env: { ...process.env, COORD_AS_SLOT: "" } }).unref();
  setInterval(readWorktrees, REPOS_MS);
  setTimeout(readWorktrees, 10_000).unref?.();
  // The hub's GitHub accounts kept given to every machine agents run on (a new account, a renewed token, one signed
  // out), from a process of its own, since reaching machines takes a while.
  const giveGithub = () => {
    if (!isHub()) return;
    spawn(process.execPath, [live("hub/hub-run.js"), "github", "give", "--json"], { detached: true, stdio: "ignore" }).unref();
  };
  setInterval(giveGithub, GIVE_MS);
  setTimeout(giveGithub, 30_000).unref?.();
  recordCode(hubLog);
  shipFeatures(hubLog);
  dropReceived(hubLog);
  try {
    moveSecrets((message) => mail.send({ from: { name: "coordinator" }, to: "user", message }));
  } catch (e) {
    report("secrets moved into one list", e);
  }
  // A GitHub sign-in a server before this one was running ended with it.
  const signIn = hubLog.state().signIn;
  if (signIn && (signIn.state === "starting" || signIn.state === "waiting")) hubLog.append({ type: "github.signIn", signIn: { ...signIn, state: "failed", code: null, error: "The hub restarted during the sign-in: sign in again." } });
  setInterval(readMachines, READ_MS);
  readMachines();
  const keeper = agentKeeper(hubLog, undefined, [() => mail.release(), () => watchAgents(hubLog)], { label: labelAgent, lost: recoverLost });
  setInterval(keeper.read, AGENTS_MS);
  keeper.read();
  followTurns(keeper.soon);
  setInterval(() => remindAll(), REMIND_MS);
  watch();
}
