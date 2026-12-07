// The mod's own copy of the hub's State, in memory only (nothing written to disk): loaded once from the hub, then kept
// current from the hub's Events, applied with the hub's own reducer (state.js), so it never drifts. Views draw from it
// and never ask the hub; when the hub can't answer, it keeps what it has, marked behind, and catches up when the hub
// answers again. Every copy of the mod (the panel, each view and dialog) runs from the same loaded module, so they
// share this one copy and its one request to the hub. Mod sync's reload of the mod would drop it, so Mod sync keeps it
// in Herdr's shared notes (memory, never disk) just before, and the new load draws it until the hub's State replaces it.
import { shared, setShared } from "herdr";
import { apply } from "./shared/state.js";
import { hub } from "./store.js";
import { hubGet } from "./install.js";
import { machineKey } from "./machine.js";
import { timed } from "./timing.js";
import { reportError } from "./errors.js";
import { reportView } from "./mod-view.js";

// What a copy holds: { key: the hub's machine key, seq, state, at: when it last heard from the hub, behind }.
let held = null;
// Whether the hub is being brought onto this mod's version of coord (install.js), so there's no State to read yet.
let updating = false;

// The copy kept for the next load as Mod sync reloads the mod: { key, seq, state, at }, or null.
const KEPT = "coordinator.keptState";
export function keepState() {
  if (held) setShared(KEPT, { key: held.key, seq: held.seq, state: held.state, at: held.at });
}

// The hub's State as this copy has it, or null before it has any.
export const hubState = () => held?.state ?? null;

// How current it is: { ready, behind, at, updating, kept: drawn from the copy kept before Mod sync's reload }.
export const hubStatus = () => ({ ready: Boolean(held), behind: held?.behind ?? false, at: held?.at ?? null, updating, kept: held?.kept ?? false });

// Whether the hub's API last failed to answer, and when it last answered again after that (null before it has):
// the console's bus is reconnected then (console.js).
let unreached = false;
let returned = null;
export const hubReturned = () => returned;

// Keeps the mod's copy following the chosen hub from every view: one request to the hub at a time across all of them
// (loading State is a step of its own; waiting for Events, which the hub answers when it has one or after a while
// with none, is the next), each view's timer taking the next step. Every view following is redrawn the moment State
// or how current it is changes, through the cx it was last handed (Herdr's cx for a tick, never one kept from
// before); its own `changed()` runs as its answer comes, or at its next tick. A request that never ends (its view closed under it) stops
// holding the others back after a while; a view whose timer stopped (closed) is dropped. How long a request has been
// out counts only time the views' timers ran (each tick at most TICK_MS), so a computer asleep never counts as the hub
// not answering.
const STUCK_MS = 60_000;
const GONE_MS = 10_000;
const TICK_MS = 2_000;
let asking = 0;
let asks = 0;
let waited = 0;
let lastAsk = 0;
let version = 0;
const followers = new Set();
function redrawAll() {
  version++;
  for (const f of followers) {
    if (Date.now() - f.ticked > GONE_MS) {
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
// How long requests to the hub have gone unanswered since one first did past STUCK_MS (its connection dead), or null:
// the copy is marked behind meanwhile, so the panel says so, and the stall is reported once the hub answers again.
let stalled = null;
function answered() {
  if (stalled === null) return;
  const minutes = Math.max(1, Math.round(stalled / 60_000));
  reportError("hub State", new Error(`a request to the hub went unanswered for ${minutes} minute${minutes === 1 ? "" : "s"}; the view was behind meanwhile`));
  stalled = null;
}
const ask = (cx, told) => {
  const now = Date.now();
  const gap = Math.min(Math.max(now - lastAsk, 0), TICK_MS);
  lastAsk = now;
  if (asking) {
    waited += gap;
    if (stalled !== null) stalled += gap;
    if (waited < STUCK_MS) return;
    stalled ??= waited;
    if (held && !held.behind) {
      held = { ...held, behind: true };
      redrawAll();
    }
  }
  const mine = (asking = ++asks);
  waited = 0;
  cx.spawn(async () => {
    await followHub(redrawAll).catch(() => null);
    if (asking === mine) asking = 0;
    told();
  });
};
export function follow(cx, changed) {
  const me = { cx, ticked: Date.now(), seen: version };
  followers.add(me);
  // The view that asked runs its own `changed()` as its answer comes; the rest at their next tick.
  const tell = () => {
    if (me.seen === version) return;
    me.seen = version;
    changed?.();
    me.cx.notify();
  };
  cx.timer.every(1000, (now) => {
    me.cx = now ?? me.cx;
    me.ticked = Date.now();
    followers.add(me);
    ask(me.cx, tell);
    tell();
  });
  ask(cx, tell);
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
  const load = async (key, h) => {
    const r = await timed("State from the hub", () => request("/state", { copying: () => ((updating = true), changed()) }));
    held = { key, seq: r.seq, state: r.state, at: Date.now(), behind: false };
    answered();
    updating = false;
    if (shared(KEPT)) setShared(KEPT, null);
    changed();
  };
  const step = async () => {
    const h = hub();
    if (!h) return;
    const key = machineKey(h.machine);
    if (held && held.key !== key) held = null;
    const kept = held ? null : shared(KEPT);
    if (kept?.key === key) {
      held = { ...kept, behind: false, kept: true };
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
      answered();
      if (moved || was) changed();
    } catch (e) {
      // A gap, an Event this code doesn't know, or the hub out of reach: keep what's here, marked behind (and, but for
      // the hub out of reach, which the panel already says and the next step retries, said in the hub's error log).
      if (!e?.unreachable) reportError("hub State", e);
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
