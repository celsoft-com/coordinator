// The mod's own copy of the hub's State, in memory only (nothing written to disk): loaded once from the hub, then kept
// current from the hub's Events, applied with the hub's own reducer (state.js), so it never drifts. Views draw from it
// and never ask the hub; when the hub can't answer, it keeps what it has, marked behind, and catches up when the hub
// answers again. Every copy of the mod (the panel, each view and dialog) runs from the same loaded module, so they
// share this one copy and its one request to the hub. Mod sync's reload of the mod would drop it, so Mod sync keeps it
// in Herdr's shared notes (memory, never disk) just before, and the new load draws it until the hub's State replaces it.
//
// Herdr runs every mod of a window in one script engine, which frees a reloaded mod's modules only with the whole engine
// (herdr-app src/window.rs): whatever a load's modules still hold after its reload stays until Herdr starts a fresh one.
// So each load retires the one before it, and when the engine is full anyway, the mod has Herdr start a fresh one.
import { shared, setShared, appHome, readTextFile, writeTextFile } from "herdr";
import { apply } from "./shared/state.js";
import { hub } from "./store.js";
import { hubGet, checkAgain } from "./install.js";
import { machineKey } from "./machine.js";
import { timed } from "./timing.js";
import { reportError, beingReplaced, outOfMemory } from "./errors.js";
import { reportView } from "./mod-view.js";
import { post } from "./notices.js";
import { forgetIcons } from "./shared/icons.js";

// What a copy holds: { key: the hub's machine key, seq, state, at: when it last heard from the hub, behind }.
let held = null;
// Whether the hub is being brought onto this mod's version of coord (install.js), so there's no State to read yet.
let updating = false;

// The copy kept for the next load as the mod reloads: { key, seq, state, at }, or null.
const KEPT = "coordinator.keptState";
// Whether this load kept one, which its own next load of State takes back when no reload came.
let keeping = false;
export function keepState() {
  if (!held) return;
  setShared(KEPT, { key: held.key, seq: held.seq, state: held.state, at: held.at });
  keeping = true;
}

// A reload evaluates the mod again in the same engine, so the load before this one is still there, with everything
// its modules hold, until Herdr starts a fresh engine. This load retires it as it starts: its State, the views it
// followed and Lucide's decoded icons let go. The engine's one global object is the only thing both loads reach.
const RETIRE = Symbol.for("coordinator.retire");
globalThis[RETIRE]?.();
globalThis[RETIRE] = () => {
  held = null;
  asking = null;
  followers.clear();
  forgetIcons();
};

// The hub's State as this copy has it, or null before it has any.
export const hubState = () => held?.state ?? null;

// What views draw from State that costs most, worked out as each State arrives, before any view is told to draw it:
// Herdr gives a draw 50ms and interrupts it past that, while the task bringing State gets 500ms. Each `fn(state)`
// keeps what it works out per State (a WeakMap on it), so the draw that follows finds it done. Each fails alone.
const preparers = [];
export const prepare = (fn) => void preparers.push(fn);
function prepared(state) {
  for (const fn of preparers) {
    try {
      fn(state);
    } catch (e) {
      reportError("preparing State", e);
    }
  }
}

// How current it is: { ready, behind, at, updating, kept: drawn from the copy kept before Mod sync's reload }.
export const hubStatus = () => ({ ready: Boolean(held), behind: held?.behind ?? false, at: held?.at ?? null, updating, kept: held?.kept ?? false, outOfMemory: full });

// Herdr's script engine out of memory as State loaded. Herdr starts a fresh engine only at a reload of a mod while it's
// nearly full, so the mod has it reload this one, by writing one of its own files again as it is, its State kept for
// the next load as Mod sync does; at most once in RESTART_MS (kept in shared notes, which outlive the engine), so a reload that
// leaves it full never loops. Until there's room again it's said (`full`): the panel's badge, and once in the bell.
const RESTART = "coordinator.memoryRestart";
const RESTART_MS = 10 * 60_000;
let full = false;
async function outOfRoom() {
  if (Date.now() - (shared(RESTART) ?? 0) >= RESTART_MS) {
    setShared(RESTART, Date.now());
    const file = `${appHome()}/mods/coordinator/shared/version.json`;
    const text = await readTextFile(file);
    if (text === null) return;
    keepState();
    beingReplaced(true);
    await writeTextFile(file, text, text);
    return;
  }
  if (full) return;
  full = true;
  post({ title: "Herdr's mods are out of memory", body: "Coordinator can't load the hub's State until Herdr starts its mods afresh: quit and reopen Herdr.", level: "warning" });
}

// Whether the hub's API last failed to answer, and when it last answered again after that (null before it has):
// the console's bus is reconnected then (console.js).
let unreached = false;
let returned = null;
export const hubReturned = () => returned;

// Keeps the mod's copy following the chosen hub from every view: one request to the hub at a time across all of them
// (loading State is a step of its own; waiting for Events, which the hub answers when it has one or after a while
// with none, is the next), each view's timer taking the next step. Every view following is redrawn the moment State
// or how current it is changes, through the cx it was last handed (Herdr's cx for a tick, never one kept from
// before); its own `changed()` runs as its answer comes, or at its next tick. Time is the views' ticks (`clock`, each
// gap at most TICK_MS), so a computer asleep never counts. Herdr never settles a request whose view closed under it
// (its task's owner gone), so once that view's timer has stopped for GONE_MS another view asks again at once; a view
// whose timer stopped is dropped. A request out across AWAY_MS with no tick (the computer asleep, or the app
// suspended) went on a connection that may have died meanwhile, and one waiting to receive never fails on its own, so
// it's asked again at once. A request out STUCK_MS while its view still ticks marks the copy behind, so the panel says
// so, and is asked again (the hub's coord checked afresh, install.js checkAgain); it's never logged: every host call Herdr makes is bounded (its fetch times out at 30 seconds,
// an exec at its timeout), and hubGet retries a hub out of reach (another address, its server started) for longer than
// that, so a request that slow is the hub out of reach, which the hub's error log never holds.
const STUCK_MS = 60_000;
const GONE_MS = 10_000;
const AWAY_MS = 10_000;
const TICK_MS = 2_000;
let clock = 0;
let lastTick = 0;
let asking = null;
let version = 0;
const followers = new Set();
function redrawAll() {
  version++;
  for (const f of followers) {
    if (clock - f.at > GONE_MS) {
      followers.delete(f);
      continue;
    }
    try {
      f.cx.notify();
    } catch {
      followers.delete(f);
    }
  }
}
const ask = (me, told) => {
  const now = Date.now();
  if (now - lastTick > AWAY_MS) asking = null;
  clock += Math.min(Math.max(now - lastTick, 0), TICK_MS);
  lastTick = now;
  me.at = clock;
  if (asking && clock - asking.by.at <= GONE_MS) {
    if (clock - asking.at < STUCK_MS) return;
    if (held && !held.behind) {
      held = { ...held, behind: true };
      redrawAll();
    }
  }
  // The view asking is gone, or its request is stuck while no copy of coord is on its way: what it waited on may be
  // the check of the hub's coord another view started and closed under, which never settles, so it's made again.
  if (asking && (clock - asking.by.at > GONE_MS || !updating)) checkAgain();
  const mine = (asking = { by: me, at: clock });
  me.cx.spawn(async () => {
    await followHub(redrawAll).catch(() => null);
    if (asking === mine) asking = null;
    told();
  });
};
export function follow(cx, changed) {
  const me = { cx, at: clock, seen: version };
  followers.add(me);
  // The view that asked runs its own `changed(cx)` as its answer comes; the rest at their next tick.
  const tell = () => {
    if (me.seen === version) return;
    me.seen = version;
    changed?.(me.cx);
    me.cx.notify();
  };
  cx.timer.every(1000, (now) => {
    me.cx = now ?? me.cx;
    followers.add(me);
    ask(me, tell);
    tell();
  });
  ask(me, tell);
}

// One step of following the chosen hub: State loaded when this copy has none (or is behind, or kept from before a
// reload, or its Events are gone from the hub's log), else the Events since its own applied; `changed()` whenever
// State or how current it is changes. A copy with none starts from the one kept before a reload, drawn until the
// hub's State replaces it: loaded whole, since this load's reducer may not be the one that made it. `get` is the
// test's hook; the app's is the hub's API.
export function followHub(changed, { get = hubGet } = {}) {
  // A request to the hub: its failing marks the hub unreached, and its answer after that, returned.
  const request = async (path, options) => {
    let r;
    try {
      r = await get(path, options);
    } catch (e) {
      unreached = true;
      throw e;
    }
    if (unreached) {
      unreached = false;
      returned = Date.now();
    }
    return r;
  };
  // A load asked again in place of one stuck out may land first; the stuck one's answer, read before it, is taken only
  // when nothing newer from this hub landed meanwhile, so the copy never moves back under Events asked from it.
  const load = async (key, h) => {
    const before = held;
    const r = await timed("State from the hub", () => request("/state", { copying: () => ((updating = true), changed()) }));
    if (held === before || (held?.key === key && held.seq < r.seq)) held = { key, seq: r.seq, state: r.state, at: Date.now(), behind: false };
    updating = false;
    full = false;
    if (keeping) setShared(KEPT, null);
    keeping = false;
    prepared(held.state);
    changed();
  };
  const step = async () => {
    const h = hub();
    if (!h) return;
    const key = machineKey(h.machine);
    if (held && held.key !== key) held = null;
    const kept = held ? null : shared(KEPT);
    if (kept) setShared(KEPT, null);
    if (kept?.key === key) {
      held = { ...kept, behind: false, kept: true };
      prepared(held.state);
      changed();
    }
    try {
      if (!held || held.behind || held.kept) return await load(key, h);
      const { events } = await request(`/events?after=${held.seq}`);
      // The Events since this copy's are gone from the hub's log (saved over): State loaded again, at once.
      if (events === null) return await load(key, h);
      let state = held.state;
      for (const e of events) state = apply(state, e);
      const moved = events.length > 0;
      const was = held.behind;
      held = { ...held, state, seq: state.seq, at: Date.now(), behind: false };
      if (moved) prepared(state);
      if (moved || was) changed();
    } catch (e) {
      // A gap, an Event this code doesn't know, or the hub out of reach: keep what's here, marked behind (and, but for
      // the hub out of reach, which the panel already says and the next step retries, said in the hub's error log).
      if (!e?.unreachable) reportError("hub State", e);
      if (outOfMemory(e)) await outOfRoom().catch(() => {});
      if (updating) {
        updating = false;
        changed();
      }
      if (held && !held.behind) {
        held = { ...held, behind: true };
        changed();
      }
    }
  };
  return step().finally(() => reportView(held, hubStatus()));
}
