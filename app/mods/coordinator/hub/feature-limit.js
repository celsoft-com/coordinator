// Usage limits, its hub side (hub/features.js; its data is shared/feature-limit.js): agents Claude's usage limit
// stopped, brought back once it's over, by the hub alone since every agent on the account, leads too, stops at once.
// herdr-core reports a turn Claude's API refused as the status `error` with Claude's line, which says when a limit
// resets. While agents of an account are stopped so, the hub tries one at a time: just after the reset when it's known,
// else backing off from 5 minutes to 30, never giving up. Once one that was stopped has gone for a minute the limit is
// over, and the rest are told to carry on, leads first, one every 15 seconds; one stopped again puts the limit back. An
// agent stopped by an error that isn't surely a limit is tried the same way, on its own.
// Claude Code continues by itself at a reset under a day away (three times in a row at most), so the hub looks 3 minutes
// after a reset, and tells only the agents still stopped. Where Claude Code asks what to do instead, which holds the
// agent's prompt, the hub picks waiting, by its words, and never anything else. Run by Node on the hub.

import { execFile } from "node:child_process";
import { carryOn, refused, saysLimit, whoOf, machinesOf } from "../shared/feature-limit.js";
import { UNREACHABLE } from "../shared/shared.js";
import { HC } from "../worker/hc.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const AFTER_RESET = 3 * MINUTE;
const BACKOFF = [5, 10, 20, 30];
// How long an agent that was stopped goes on before the limit is over, and one told to carry on is given to take it.
const PROOF = MINUTE;
const SPACING = 15_000;
// How often, and how many times, a blocked agent's screen is read for Claude Code's menu, which may be drawn late.
const LOOK = 5_000;
const LOOKS = 3;
// How many of its screen's last lines a menu about a limit is looked for in, and how many tries of an agent stopped by
// something else before the user is told.
const MENU_LINES = 14;
const TELL_AFTER = 3;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const RESETS = /resets (?:([A-Z][a-z]{2}) (\d{1,2})(?:, (\d{4}))? at |(Sun|Mon|Tue|Wed|Thu|Fri|Sat) )?(\d{1,2})(?::(\d\d))?(am|pm)(?: \(([^)]+)\))?/;

// A time's wall clock in `zone` (the hub's own when undefined), as the UTC time reading the same.
function wall(ms, zone) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
// The time whose wall clock in `zone` reads as `utc` does in UTC.
function unwall(utc, zone) {
  const near = utc - (wall(utc, zone) - utc);
  return near - (wall(near, zone) - utc);
}

// When the limit `said` names resets (ms), said at `at`: "resets 9:47am (America/Los_Angeles)", "resets Mon 12:00am",
// "resets Dec 30 at 8:52pm (…)", "resets Jan 2, 2027 at 12am (…)"; null when it doesn't say, or says what can't be (a
// reset over 8 days away).
export function resetsAt(said, at) {
  const m = String(said ?? "").match(RESETS);
  if (!m) return null;
  const [, month, day, year, weekday, hour, minute, half, zone] = m;
  try {
    const now = new Date(wall(at, zone));
    const time = (y, mo, d) => unwall(Date.UTC(y, mo, d, (Number(hour) % 12) + (half === "pm" ? 12 : 0), Number(minute ?? 0)), zone);
    const [y, mo, d] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
    // Named to the minute, so one in the minute just gone is now, not the next day's, week's or year's.
    const passed = (t) => t + MINUTE < at;
    let t;
    if (month) {
      t = time(Number(year ?? y), MONTHS.indexOf(month), Number(day));
      if (!year && passed(t)) t = time(y + 1, MONTHS.indexOf(month), Number(day));
    } else {
      const ahead = weekday ? (DAYS.indexOf(weekday) - now.getUTCDay() + 7) % 7 : 0;
      t = time(y, mo, d + ahead);
      if (passed(t)) t = time(y, mo, d + ahead + (weekday ? 7 : 1));
    }
    return passed(t) || t - at > 8 * DAY ? null : t;
  } catch {
    // A time zone this Node doesn't know.
    return null;
  }
}

// The key that waits in Claude Code's limit menu, when that's what a blocked agent's screen ends with: the row that
// waits and continues by itself, else the one that waits. Null for any other screen, so nothing else is ever answered.
export function waitKey(screen) {
  const lines = String(screen ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!/^enter to confirm · esc to cancel$/i.test(lines.at(-1) ?? "")) return null;
  const rows = [];
  let i = lines.length - 2;
  for (let m; (m = lines[i]?.match(/^(?:❯\s*)?(\d)\. (.+)$/)); i--) rows.push({ key: m[1], says: m[2] });
  if (lines[i] !== "What do you want to do?") return null;
  const stop = rows.find((r) => r.says === "Stop and wait for limit to reset");
  return (stop && rows.find((r) => /^Wait here, then continue automatically\b/.test(r.says)) || stop)?.key ?? null;
}

// Whether a blocked agent's screen ends with Claude's own line of a usage limit, or a row to pick naming one.
const asksOfLimit = (screen) => screen.split("\n").map((l) => l.trim()).filter(Boolean).slice(-MENU_LINES).some((l) => (l.startsWith("⎿") && saysLimit(l)) || /^(?:❯\s*)?\d\. .*\blimit\b/i.test(l));

const backoff = (tries) => BACKOFF[Math.min(tries, BACKOFF.length - 1)] * MINUTE;

// When an agent is tried next: just after the first reset the stopped agents name that's still to come, else at
// `otherwise`, as the backoff has it.
function nextTry(stopped, now, otherwise) {
  const resets = stopped.map(([, a]) => resetsAt(a.said, a.at)).filter((r) => r !== null && r + AFTER_RESET > now);
  return resets.length ? Math.min(...resets) + AFTER_RESET : otherwise;
}

// A blocked agent's screen read, and Claude Code's limit menu answered with waiting as soon as it's read there:
// done("answered"), "unknown" for a prompt about a limit with no row it knows, or null for any other screen.
function answerMenu(address, done) {
  execFile(HC(), ["read", address, "--json"], { encoding: "utf8" }, (e, out) => {
    let text = "";
    try {
      text = e ? "" : (JSON.parse(out).text ?? "");
    } catch {}
    const key = waitKey(text);
    if (key) execFile(HC(), ["keys", address, key], () => {});
    done(key ? "answered" : asksOfLimit(text) ? "unknown" : null);
  });
}

// What runs after each read of the slots' agents. What it must keep over a restart is in State; the rest is in memory:
// `was`, each agent seen stopped, and since when it's going again; `told`, each told to carry on, with what it was
// stopped at (`at`), when, and whether it's typed in (hc send waits while the user has a draft there); `tried`, when
// each was last told, so a try goes to another agent each time; `menus`, what a blocked agent's screen showed; `deaf`, each
// that took no turn of being told, how many times and when it's told again.
export function limiter() {
  let limits = null;
  const was = new Map();
  const told = new Map();
  const tried = new Map();
  const menus = new Map();
  const deaf = new Map();
  let lastTold = -Infinity;

  // Whether a blocked agent may be on Claude Code's limit menu, its screen read a few times as it blocks, an unknown
  // menu about a limit again as a try backs off, the user told of it once.
  const onMenu = (slot, a, { tell, now }) => {
    const m = menus.get(slot) ?? { address: a.address, looks: 0, next: now, shows: null };
    menus.set(slot, m);
    if (now >= m.next && (m.shows || m.looks < LOOKS)) {
      m.looks++;
      m.next = now + (m.shows === "unknown" ? backoff(m.looks) : m.shows ? MINUTE : LOOK);
      answerMenu(a.address, (shows) => {
        m.shows = shows;
        if (shows !== "unknown" || m.said) return;
        m.said = true;
        m.next = now + backoff(0);
        tell(`${slot} is stopped at a question of Claude Code's about a usage limit that the hub doesn't know, so it's yours to answer there. The hub looks again now and then, in case it's gone.`);
      });
    }
    return Boolean(m.shows) || m.looks < LOOKS;
  };

  return ({ state, deliver, change, tell, now }) => {
    limits ??= new Map(Object.entries(state.hubPlugins?.hub?.plugins?.limit?.limits ?? {}));
    const keep = (who, limit) => {
      if (limit) limits.set(who, limit);
      else limits.delete(who);
      change({ who, limit });
    };
    const agents = state.agents ?? {};
    const leads = new Set(Object.values(state.groups ?? {}).map((g) => g.lead).filter(Boolean));

    const bringBack = ([slot, a]) => {
      const mark = { address: a.address, at: a.at, when: now, typed: false };
      told.set(slot, mark);
      tried.set(slot, now);
      lastTold = now;
      deliver(a.address, carryOn(a.said), { sent: () => (mark.typed = true), failed: () => told.get(slot) === mark && told.delete(slot) });
    };

    for (const map of [was, told, menus, deaf]) for (const [slot, x] of map) if (agents[slot]?.address !== x.address) map.delete(slot);
    for (const slot of tried.keys()) if (!agents[slot]) tried.delete(slot);
    const over = new Set();
    const again = new Set();
    const stopped = new Map();
    for (const [slot, a] of Object.entries(agents)) {
      if (a.status === UNREACHABLE) continue;
      if (a.status !== "blocked") menus.delete(slot);
      // Neither stopped nor going until it's known to be some other prompt.
      else if (onMenu(slot, a, { tell, now })) continue;
      const mark = told.get(slot);
      if (refused(a)) {
        const who = whoOf(slot, a, state);
        was.set(slot, { address: a.address, who, going: null });
        stopped.set(who, [...(stopped.get(who) ?? []), [slot, a]]);
        if (mark && mark.at !== a.at) {
          told.delete(slot);
          again.add(who);
        } else if (mark?.typed && now - mark.when >= PROOF) {
          // Typed in, and its agent took no turn of it: tried again less and less often, the user told once.
          told.delete(slot);
          const times = (deaf.get(slot)?.times ?? 0) + 1;
          deaf.set(slot, { address: a.address, times, next: now + backoff(times) });
          if (times === TELL_AFTER && limits.get(who)?.lifted) tell(`Claude answers again on ${machinesOf(state, who)}, but ${slot} doesn't take up its work: look at its terminal. The hub goes on telling it to, every half hour at most.`);
        }
        continue;
      }
      told.delete(slot);
      deaf.delete(slot);
      const w = was.get(slot);
      if (!w) continue;
      w.going ??= now;
      if (now - w.going < PROOF) continue;
      was.delete(slot);
      over.add(w.who);
    }

    for (const who of new Set([...stopped.keys(), ...limits.keys()])) {
      const mine = stopped.get(who) ?? [];
      let limit = limits.get(who) ?? null;
      if (!mine.length) {
        if (![...was.values()].some((w) => w.who === who)) keep(who, null);
        continue;
      }
      const { said } = mine.at(-1)[1];
      if (!limit) {
        limit = { since: now, said, tries: 0, next: nextTry(mine, now, now + backoff(0)) };
        keep(who, limit);
        if (saysLimit(said)) tell(`Claude's usage limit stopped work on ${machinesOf(state, who)}: ${said}. The hub tries an agent again ${RESETS.test(said) ? "just after it resets" : "in 5 minutes, then less often"}, and brings back every agent it stopped once Claude answers. There's nothing for you to do.`);
      }
      if (again.has(who)) {
        const { lifted, ...still } = limit;
        limit = { ...still, said, next: nextTry(mine, now, lifted ? now + backoff(limit.tries) : limit.next) };
        keep(who, limit);
      } else if (over.has(who) && !limit.lifted) {
        limit = { ...limit, lifted: true };
        keep(who, limit);
      }
      // Leads first as they're all brought back; while trying, the one tried longest ago, so one that can't take it never
      // keeps the rest waiting.
      const lead = ([a], [b]) => leads.has(b) - leads.has(a);
      const longest = ([a], [b]) => (tried.get(a) ?? 0) - (tried.get(b) ?? 0);
      const waiting = mine.filter(([slot]) => !told.has(slot) && !(limit.lifted && now < deaf.get(slot)?.next)).sort((a, b) => (limit.lifted ? lead(a, b) || longest(a, b) : longest(a, b) || lead(a, b)));
      if (!waiting.length) continue;
      if (limit.lifted) {
        if (now - lastTold >= SPACING) bringBack(waiting[0]);
      } else if (now >= limit.next) {
        const tries = limit.tries + 1;
        keep(who, { ...limit, tries, next: now + backoff(tries) });
        if (tries === TELL_AFTER && !saysLimit(said)) tell(`Claude has refused ${who} ${tries} times: ${said || "it doesn't say why"}. The hub goes on trying it, every half hour at most; look at it if you know why.`);
        bringBack(waiting[0]);
      }
    }
  };
}

export default { name: "limit", actions: {}, watchAgents: limiter };
