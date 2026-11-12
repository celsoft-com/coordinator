// The throttle on a hub: when memory runs short it holds new starts and closes idle agents; when it nearly runs
// out it asks working agents to stop at a safe point (biggest first) and closes them after a while; once it eases
// off, paused agents come back one a minute, then held starts. The rules are pure functions over samples and the
// throttle's state (tested as such); the server samples and acts. Run by Node, never loaded by the mod.

import { execFileSync } from "node:child_process";
import { freemem, totalmem } from "node:os";
import { readFileSync } from "node:fs";
import { LABEL } from "./shared.js";

export const DEFAULTS = { on: true, soft: { available: 0.15, swap: 0.5 }, hard: { available: 0.05, swap: 0.75 } };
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

// The throttle as a hub's server runs it: a tick every 5 seconds. deps: { hc, tell(slot, text), user(text),
// agents() → [{ slot, address, status, idleSince, pid }], memoryOf(pid), sample(), on(), save(state) }.
export class Throttle {
  constructor(state, deps) {
    this.s = { level: "ok", asked: {}, away: [], ready: [], ...state };
    this.d = deps;
  }

  status() {
    return { level: this.s.level, away: this.s.away, ready: this.s.ready, asked: Object.keys(this.s.asked) };
  }

  tick(now = Date.now()) {
    const before = this.s.level;
    // Switched off, it holds, closes and asks nothing, at once (anything away still comes back).
    if (!this.d.on()) {
      Object.assign(this.s, { level: "ok", streak: { mark: "ok", count: 0 }, below: null, asked: {} });
    } else Object.assign(this.s, level(this.s, reading(this.d.sample()), now));
    if (this.s.level !== before) {
      this.d.hc("label", "coordinator", `${LABEL.throttle}=${this.s.level}`);
      if (this.s.level !== "ok" && this.d.on()) this.d.user(this.s.level === "hard" ? "Memory is nearly out on this machine: working agents are asked to stop at a safe point, biggest first, and new starts are held." : "Memory is short on this machine: new starts are held, and idle agents are closed, to come back once it's clear.");
      if (this.s.level === "ok" && before !== "ok") this.d.user("Memory is clear again on this machine: closed agents come back one a minute, then held starts.");
    }
    const agents = this.d.agents().map((a) => ({ ...a, memory: a.pid ? this.d.memoryOf(a.pid) : 0 }));
    const p = plan(this.s, agents, now);
    if (p.act === "close" || p.act === "force") {
      if (p.act === "force") this.d.hc("keys", p.address, "esc");
      this.d.hc("send", p.address, "/exit");
      delete this.s.asked[p.slot];
      this.s.away = [...this.s.away.filter((x) => x.slot !== p.slot), { slot: p.slot, why: p.act === "force" ? "paused" : "idle", at: now }];
    } else if (p.act === "ask") {
      this.s.asked[p.slot] = { at: now, address: p.address };
      this.d.tell(p.slot, "Memory is nearly out on this machine: stop at a safe point, commit what you can, then run coord paused. You'll be brought back once it's clear, and carry on from here.");
    } else if (p.act === "return") {
      const back = this.s.away.find((x) => x.slot === p.slot);
      this.s.away = this.s.away.filter((x) => x.slot !== p.slot);
      this.s.ready = [...this.s.ready, back];
      this.s.lastReturn = now;
      this.d.hc("label", "coordinator", `${LABEL.ready}=${now}`);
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

  // A start asked for on this hub: held while memory is short (to start once it's clear), else let through.
  admit(start) {
    if (this.s.level === "ok" || !this.d.on()) return { held: false };
    this.s.away = [...this.s.away, { slot: start.slot, why: "held", at: Date.now(), start }];
    this.d.save(this.s);
    return { held: true, level: this.s.level };
  }

  // The app brought a ready one back (resumed it, or started it).
  done(slot) {
    this.s.ready = this.s.ready.filter((x) => x.slot !== slot);
    this.d.save(this.s);
    return this.status();
  }
}
