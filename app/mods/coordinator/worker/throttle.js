// The throttle, one per machine agents run on, kept by the hub: when a machine's memory runs short it holds new
// starts there and closes idle agents there; when it nearly runs out it asks working agents there to stop at a
// safe point (biggest first) and closes them after a while; once it eases off, paused agents come back one a
// minute, then held starts. A Claude usage limit on a machine's account (shared/feature-limit.js) holds starts and returns
// there as short memory does. The rules are pure functions over samples and the throttle's state (tested as such);
// each machine samples itself (coord stats), the hub's server reads every machine and acts. Run by Node, never
// loaded by the mod.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { availableParallelism, cpus, freemem, homedir, loadavg, totalmem } from "node:os";
import { readFileSync, statSync, statfsSync } from "node:fs";
import { LABEL, THROTTLE_LIMITS } from "../shared/shared.js";
import { ROOT, versionFile } from "./install-code.js";
import { Refusal } from "./refusal.js";
import { errorLog } from "./errors.js";

export const DEFAULTS = THROTTLE_LIMITS;
const RISE = 2; // samples in a row past a mark before the level rises
const FALL_MS = 60_000; // below it this long before it falls
export const PACE_MS = 30_000; // between actions
export const PAUSE_MS = 3 * 60_000; // an asked agent's time to stop on its own
export const RETURN_MS = 60_000; // between paused agents coming back

// Memory and swap now: { total, available, swap } in bytes. Available counts what the OS can hand out at once
// (macOS: free, inactive, speculative and purgeable pages; Linux: MemAvailable).
export function sample() {
  const total = totalmem();
  try {
    const m = readFileSync("/proc/meminfo", "utf8");
    const kb = (k) => Number(m.match(new RegExp(`^${k}:\\s+(\\d+)`, "m"))?.[1] ?? 0) * 1024;
    return { total, available: kb("MemAvailable"), swap: kb("SwapTotal") - kb("SwapFree") };
  } catch {}
  try {
    const vm = execFileSync("vm_stat", { encoding: "utf8" });
    const page = Number(vm.match(/page size of (\d+)/)?.[1] ?? 4096);
    const pages = (k) => Number(vm.match(new RegExp(`Pages ${k}:\\s+(\\d+)`))?.[1] ?? 0);
    const swapUsed = execFileSync("sysctl", ["-n", "vm.swapusage"], { encoding: "utf8" }).match(/used = ([\d.]+)M/)?.[1];
    return { total, available: (pages("free") + pages("inactive") + pages("speculative") + pages("purgeable")) * page, swap: Number(swapUsed ?? 0) * 1024 * 1024 };
  } catch {}
  return { total, available: freemem(), swap: 0 };
}

// Which mark a sample is past: "hard", "soft" or "ok".
export function reading(s, marks = DEFAULTS) {
  const avail = s.available / s.total;
  const swap = s.swap / s.total;
  if (avail <= marks.hard.available || swap >= marks.hard.swap) return "hard";
  if (avail <= marks.soft.available || swap >= marks.soft.swap) return "soft";
  return "ok";
}

const RANK = { ok: 0, soft: 1, hard: 2 };

// The level after a sample: it rises after RISE readings past a higher mark in a row, and falls only once it has
// read below its level for FALL_MS. state: { level, streak: { mark, count }, below } (below: since when).
export function level(state, mark, now) {
  const s = { level: "ok", streak: { mark: "ok", count: 0 }, below: null, ...state };
  const streak = s.streak.mark === mark ? { mark, count: s.streak.count + 1 } : { mark, count: 1 };
  let next = s.level;
  let below = s.below;
  if (RANK[mark] > RANK[s.level] && streak.count >= RISE) {
    next = mark;
    below = null;
  } else if (RANK[mark] < RANK[s.level]) {
    below ??= now;
    if (now - below >= FALL_MS) {
      next = mark;
      below = null;
    }
  } else below = null;
  return { level: next, streak, below };
}

// What to do now, at most one thing per PACE_MS: { act: "close" | "ask" | "force" | "return" | "none", ... }.
// agents: [{ slot, address, status ("working" | "idle" | "done" | "blocked"), idleSince, memory }];
// state: { level, last (time of the last action), asked: { slot: { at, address } }, away: [{ slot, why, at }] }.
export function plan(state, agents, now) {
  const asked = state.asked ?? {};
  // An asked agent that hasn't stopped in time is closed, whatever the pace.
  for (const [slot, a] of Object.entries(asked)) if (now - a.at >= PAUSE_MS && agents.some((x) => x.slot === slot)) return { act: "force", slot, address: a.address };
  if (now - (state.last ?? -Infinity) < PACE_MS) return { act: "none" };
  // One just closed may still show for a moment: never twice.
  const gone = new Set((state.away ?? []).map((x) => x.slot));
  agents = agents.filter((a) => !gone.has(a.slot));
  if (state.level === "soft" || state.level === "hard") {
    const idle = agents.filter((a) => (a.status === "idle" || a.status === "done") && !asked[a.slot]).sort((a, b) => (a.idleSince ?? now) - (b.idleSince ?? now));
    if (idle.length) return { act: "close", slot: idle[0].slot, address: idle[0].address, why: "idle" };
  }
  if (state.level === "hard") {
    const working = agents.filter((a) => a.status === "working" && !asked[a.slot]).sort((a, b) => (b.memory ?? 0) - (a.memory ?? 0));
    if (working.length) return { act: "ask", slot: working[0].slot, address: working[0].address };
  }
  // Below hard: one agent back a minute, the paused first, oldest first.
  if (state.level !== "hard" && (state.away ?? []).length && now - (state.lastReturn ?? -Infinity) >= RETURN_MS) {
    // Paused agents first, then closed ones and held starts, oldest first; held work only once all is clear.
    const next = [...state.away].sort((a, b) => (b.why === "paused") - (a.why === "paused") || a.at - b.at)[0];
    if (state.level === "ok" || next.why === "paused") return { act: "return", slot: next.slot };
  }
  return { act: "none" };
}

// Each process's memory, summed over its tree: { pid: bytes }.
export function treeMemory() {
  const rows = execFileSync("ps", ["-eo", "pid=,ppid=,rss="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const kids = new Map();
  const rss = new Map();
  for (const [pid, ppid, kb] of rows) {
    rss.set(pid, kb * 1024);
    kids.set(ppid, [...(kids.get(ppid) ?? []), pid]);
  }
  const total = (pid) => (rss.get(pid) ?? 0) + (kids.get(pid) ?? []).reduce((n, k) => n + total(k), 0);
  return { of: total };
}

// One machine's throttle (`where`: its name in what the user is told). deps: { hc, tell(slot, text), user(text),
// agents() → [{ slot, address, status, idleSince, memory }], sample() (null when there's no reading yet), on(),
// save(state), limited(now) (whether a Claude usage limit stops the agents there) }.
export class Throttle {
  constructor(state, deps, where = "this machine") {
    this.s = { level: "ok", asked: {}, away: [], ready: [], ...state };
    this.d = deps;
    this.where = where;
  }

  status() {
    return { level: this.s.level, away: this.s.away, ready: this.s.ready, asked: Object.keys(this.s.asked) };
  }

  tick(now = Date.now()) {
    const before = this.s.level;
    // Switched off, it holds, closes and asks nothing, at once (anything away still comes back).
    const sampled = this.d.sample();
    if (!this.d.on()) {
      Object.assign(this.s, { level: "ok", streak: { mark: "ok", count: 0 }, below: null, asked: {} });
    } else if (sampled) Object.assign(this.s, level(this.s, reading(sampled), now));
    // The user told as memory runs short, never as it clears: what comes back then is routine.
    if (this.s.level !== before && this.s.level !== "ok" && this.d.on()) this.d.user(this.s.level === "hard" ? `Memory is nearly out on ${this.where}: working agents there are asked to stop at a safe point, biggest first, and new starts there are held.` : `Memory is short on ${this.where}: new starts there are held, and idle agents there are closed, to come back once it's clear.`);
    const agents = this.d.agents().map((a) => ({ ...a, memory: a.memory ?? 0 }));
    let p = plan(this.s, agents, now);
    if (p.act === "return" && this.d.limited?.(now)) p = { act: "none" };
    if (p.act === "close" || p.act === "force") {
      if (p.act === "force") this.d.hc("keys", p.address, "esc");
      this.d.hc("send", p.address, "/exit");
      delete this.s.asked[p.slot];
      this.s.away = [...this.s.away.filter((x) => x.slot !== p.slot), { slot: p.slot, why: p.act === "force" ? "paused" : "idle", at: now }];
    } else if (p.act === "ask") {
      this.s.asked[p.slot] = { at: now, address: p.address };
      this.d.tell(p.slot, `Memory is nearly out on ${this.where}: stop at a safe point, commit what you can, then send paused. You'll be brought back once it's clear, and carry on from here.`);
    } else if (p.act === "return") {
      const back = this.s.away.find((x) => x.slot === p.slot);
      this.s.away = this.s.away.filter((x) => x.slot !== p.slot);
      this.s.ready = [...this.s.ready, back];
      this.s.lastReturn = now;
    }
    if (p.act !== "none") {
      if (p.act !== "return") this.s.last = now;
      this.d.save(this.s);
    }
    return p;
  }

  // An asked agent stopping on its own: it's away, paused, and closes now.
  paused(slot, address) {
    delete this.s.asked[slot];
    this.s.away = [...this.s.away.filter((x) => x.slot !== slot), { slot, why: "paused", at: Date.now() }];
    if (address) this.d.hc("send", address, "/exit");
    this.d.save(this.s);
    return this.status();
  }

  // A start asked for on this machine: held while memory is short or a usage limit lasts there (to start once it's
  // clear), `why` saying which, else let through. One held already keeps its place.
  admit(start) {
    const short = this.s.level !== "ok" && this.d.on();
    if (!short && !this.d.limited?.(Date.now())) return { held: false };
    const was = this.s.away.find((x) => x.slot === start.slot);
    if (!was) this.s.away = [...this.s.away, { slot: start.slot, why: "held", at: Date.now(), start }];
    this.d.save(this.s);
    return { held: true, level: this.s.level, why: short ? `memory is short on ${this.where}` : `Claude's usage limit holds on ${this.where}` };
  }

  // The hub brought a ready one back (resumed it, or started it), or found nothing to bring back.
  done(slot) {
    this.s.ready = this.s.ready.filter((x) => x.slot !== slot);
    this.d.save(this.s);
    return this.status();
  }
}

const RANKED = ["ok", "soft", "hard"];

// Every machine's throttle, as the hub's server keeps them: one per machine agents run on, by its name. deps: { self
// (the hub's own computer's name), hc, tell, user, agents() → [{ slot, address, status, idleSince, machine }],
// readings() → { machine: { sample, memory: { address: bytes } } }, on(), limited(machine, now), save(all) }.
export class Throttles {
  constructor(saved, deps) {
    // A throttle kept before there was one per machine is the hub's own computer's, saved once as its (once the hub
    // knows its own name).
    const old = !saved?.machines && saved && Object.keys(saved).length && deps.self;
    const machines = old ? { [deps.self]: saved } : saved?.machines ?? {};
    this.d = deps;
    this.all = {};
    for (const [name, state] of Object.entries(machines)) this.all[name] = this.make(name, state);
    this.level = this.worst();
    if (old) deps.save(this.saved());
  }

  make(name, state = {}) {
    const d = this.d;
    return new Throttle(state, {
      hc: d.hc,
      tell: d.tell,
      user: d.user,
      on: d.on,
      limited: (now) => d.limited?.(name, now),
      sample: () => d.readings()[name]?.sample ?? null,
      agents: () => d.agents().filter((a) => a.machine === name).map((a) => ({ ...a, memory: d.readings()[name]?.memory?.[a.address] ?? 0 })),
      save: () => d.save(this.saved()),
    }, name);
  }

  of(name) {
    if (!name) throw new Refusal("The throttle needs the machine's name.", 2);
    return (this.all[name] ??= this.make(name));
  }

  saved() {
    return { machines: Object.fromEntries(Object.entries(this.all).map(([k, t]) => [k, t.s])) };
  }

  worst() {
    return Object.values(this.all).reduce((w, t) => (RANKED.indexOf(t.s.level) > RANKED.indexOf(w) ? t.s.level : w), "ok");
  }

  // Each machine with a reading ticked (the hub's own computer only once it knows its name); the worst level shown on
  // the server's terminal, which the mod watches.
  tick(now = Date.now()) {
    const out = {};
    for (const name of Object.keys(this.d.readings()).filter(Boolean)) out[name] = this.of(name).tick(now);
    const worst = this.worst();
    if (worst !== this.level) {
      this.level = worst;
      this.d.hc("label", "coordinator", `${LABEL.throttle}=${worst}`);
    }
    return out;
  }

  // The worst level, everything away and ready on every machine, and each machine's own.
  status() {
    const each = Object.fromEntries(Object.entries(this.all).map(([k, t]) => [k, t.status()]));
    const list = Object.values(each);
    return { level: this.worst(), away: list.flatMap((x) => x.away), ready: list.flatMap((x) => x.ready), asked: list.flatMap((x) => x.asked), machines: each };
  }

  // A start asked for on machine `on`.
  admit(start) {
    return this.of(start.on).admit(start);
  }

  // An asked agent stopping on its own, on whichever machine asked it.
  paused(slot, address) {
    const at = Object.values(this.all).find((t) => t.s.asked[slot]);
    const machine = this.d.agents().find((a) => a.slot === slot)?.machine;
    if (!at && !machine) throw new Refusal(`${slot} has no agent running, so there's nothing to pause.`, 2);
    (at ?? this.of(machine)).paused(slot, address);
    return this.status();
  }

  done(slot) {
    for (const t of Object.values(this.all)) if (t.s.ready.some((x) => x.slot === slot)) t.done(slot);
    return this.status();
  }
}

// This machine's reading for the hub (coord stats): its memory now, and each of its agents' (by its terminal's
// address here, summed over the agent's process tree). terminals: herdr-core's own here, [{ address, pid }].
// Also its disk (the volume holding its home: free and total bytes) and load (the last minute's, and its cores), for
// the Machines panel.
export function stats(terminals) {
  const tree = treeMemory();
  return {
    sample: sample(),
    memory: Object.fromEntries(terminals.filter((t) => t.pid && !String(t.address).includes("/")).map((t) => [t.address, tree.of(t.pid)])),
    disk: disk(),
    load: { now: loadavg()[0], cores: availableParallelism?.() ?? cpus().length },
    // The code coord runs here (its version.json), for the user to see when a change has reached it.
    code: versionFile(ROOT),
    login: login(),
    errors: errorsChanged(),
    claude: claudeAccount(),
    // Its home, so a slot's {worktree} fact is a full path there (shared/feature-runbook.js factsOf).
    home: homedir(),
  };
}

// The Claude account this machine is signed in to, whose usage limit its agents share, as a mark the same wherever that
// account is signed in and saying nothing of whose it is; null when Claude Code (~/.claude.json) names none.
export function claudeAccount(home = homedir()) {
  try {
    const { accountUuid, organizationUuid } = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")).oauthAccount;
    return accountUuid ? createHash("sha256").update(`${accountUuid} ${organizationUuid ?? ""}`).digest("hex").slice(0, 12) : null;
  } catch {
    return null;
  }
}

// When this machine's errors.log last changed, or null when it has none: the Error Watcher reads a log only after.
export function errorsChanged() {
  try {
    return statSync(errorLog()).mtime.toISOString();
  } catch {
    return null;
  }
}

// Whether this process's macOS login (herdr-core's core's, since coord stats runs through hc exec) still serves it:
// false once the login has ended (`id -un` gives only the uid), when the hub restarts the core (work.js relogin).
export function login() {
  try {
    return !/^\d*$/.test(execFileSync("id", ["-un"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  } catch {
    return false;
  }
}

function disk() {
  try {
    const f = statfsSync(homedir());
    return { free: f.bavail * f.bsize, total: f.blocks * f.bsize };
  } catch {
    return null;
  }
}
