// The mod's own copy of the hub's State, in memory only (nothing written to disk): loaded once from the hub, then kept
// current from the hub's Events, applied with the hub's own reducer (state.js), so it never drifts. Views draw from it
// and never ask the hub; when the hub can't answer, it keeps what it has, marked behind, and catches up when the hub
// answers again. Every copy of the mod (the panel, each view and dialog) runs from the same loaded module, so they
// share this one copy and its one request to the hub.
import { apply } from "./shared/state.js";
import { hub } from "./store.js";
import { hubGet } from "./install.js";
import { machineKey } from "./machine.js";
import { timed } from "./timing.js";

// What a copy holds: { key: the hub's machine key, seq, state, at: when it last heard from the hub, behind }.
let held = null;

// The hub's State as this copy has it, or null before it has any.
export const hubState = () => held?.state ?? null;

// How current it is: { ready, behind, at }.
export const hubStatus = () => ({ ready: Boolean(held), behind: held?.behind ?? false, at: held?.at ?? null });

// Keeps the mod's copy following the chosen hub from a view, every view on its own timer: one request to the hub at a
// time across all of them (the hub answers when it has an Event, or after a while with none), and each view, at its
// next tick (the one that asked, as its answer comes), told of a change it hasn't seen: `changed()` when given, then
// cx.notify(). A request that never ends (its view closed under it) stops holding the others back after a while.
const STUCK_MS = 60_000;
let asking = 0;
let version = 0;
const ask = (cx, told) => {
  if (asking && Date.now() - asking < STUCK_MS) return;
  const mine = (asking = Date.now());
  cx.spawn(async () => {
    await followHub(() => version++).catch(() => null);
    if (asking === mine) asking = 0;
    told();
  });
};
export function follow(cx, changed) {
  let seen = version;
  // The view that asked is told as its answer comes; the rest at their next tick.
  const tell = () => {
    if (seen === version) return;
    seen = version;
    changed?.();
    cx.notify();
  };
  const tick = () => {
    ask(cx, tell);
    tell();
  };
  ask(cx, tell);
  cx.timer.every(1000, tick);
}

// One step of following the chosen hub: `changed()` whenever State or how current it is changes. Each view's follow
// takes the next step on its own timer. `get` is the test's hook; the app's is the hub's API.
export function followHub(changed, { get = hubGet } = {}) {
  const step = async () => {
    const h = hub();
    if (!h) return;
    const key = machineKey(h.machine);
    if (held && held.key !== key) held = null;
    try {
      if (!held || held.behind) {
        const r = await timed("State from the hub", () => get(h.machine, "/state"));
        held = { key, seq: r.seq, state: r.state, at: Date.now(), behind: false };
        changed();
      }
      const { events } = await get(h.machine, `/events?after=${held.seq}`);
      // The Events since this copy's are gone from the hub's log (saved over): State loaded again, at once.
      if (events === null) {
        const r = await get(h.machine, "/state");
        held = { key, seq: r.seq, state: r.state, at: Date.now(), behind: false };
        changed();
        return;
      }
      let state = held.state;
      for (const e of events) state = apply(state, e);
      const moved = events.length > 0;
      held = { ...held, state, seq: state.seq, at: Date.now(), behind: false };
      if (moved) changed();
    } catch (e) {
      // A gap, an Event this code doesn't know, or the hub out of reach: keep what's here, marked behind.
      if (held && !held.behind) {
        held = { ...held, behind: true };
        changed();
      }
    }
  };
  return step();
}
