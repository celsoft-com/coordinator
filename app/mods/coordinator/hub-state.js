// The mod's own copy of the hub's State: loaded once (from this computer's last copy at once, then the hub's), then
// kept current from the hub's Events, applied with the hub's own reducer (state.js), so it never drifts. Views draw
// from it and never ask the hub; when the hub can't answer, it keeps what it has, marked behind, and catches up
// when the hub answers again. Each copy of the mod (the panel, each view) keeps its own.

import { appHome, readTextFile } from "herdr";
import * as fs from "fs/promises";
import { apply } from "./shared/state.js";
import { hub } from "./store.js";
import { hubGet } from "./install.js";
import { machineKey } from "./machine.js";

const RETRY_MS = 3000;
const KEEP_EVERY_MS = 30_000;
const file = () => `${appHome()}/coordinator/hub-state.json`;

// What a copy holds: { key: the hub's machine key, seq, state, at: when it last heard from the hub, behind }.
let held = null;
let kept = 0;

// The hub's State as this copy has it, or null before it has any.
export const hubState = () => held?.state ?? null;

// How current it is: { ready, behind, at }.
export const hubStatus = () => ({ ready: Boolean(held), behind: held?.behind ?? false, at: held?.at ?? null });

// Kept on this computer now and then, so a reload draws at once.
async function keep() {
  if (!held) return;
  await fs.mkdir(`${appHome()}/coordinator`, { recursive: true });
  await fs.writeFile(`${file()}.tmp`, JSON.stringify(held));
  await fs.rename(`${file()}.tmp`, file());
}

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
    await followHub(() => version++, { forever: false, wait: async () => {} }).catch(() => null);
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

// Follows the chosen hub: `changed()` whenever State or how current it is changes. One step (forever false) or for
// as long as this copy runs. `wait(ms)` and `get` are the test's hooks; the app's are a timer and the hub's API.
export function followHub(changed, { wait = (ms) => new Promise((r) => setTimeout(r, ms)), get = hubGet, forever = true } = {}) {
  const step = async () => {
    const h = hub();
    if (!h) return wait(RETRY_MS);
    const key = machineKey(h.machine);
    if (held && held.key !== key) held = null;
    if (!held) {
      const last = JSON.parse((await readTextFile(file()).catch(() => null)) ?? "null");
      if (last?.key === key) {
        held = { ...last, behind: true };
        changed();
      }
    }
    try {
      if (!held || held.behind) {
        const r = await get(h.machine, "/state");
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
      if (Date.now() - kept > KEEP_EVERY_MS) {
        kept = Date.now();
        await keep().catch(() => null);
      }
    } catch (e) {
      // A gap, an Event this code doesn't know, or the hub out of reach: keep what's here, marked behind.
      if (held && !held.behind) {
        held = { ...held, behind: true };
        changed();
      }
      await wait(RETRY_MS);
    }
  };
  return (async () => {
    do await step();
    while (forever);
  })();
}
