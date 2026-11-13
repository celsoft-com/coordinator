// The Hub's log of Events: the only way its State changes. Only the Hub's server holds it. Each Event is numbered,
// written to disk and flushed before it's applied or answered, so a crash loses nothing confirmed; now and then
// State is saved at its number and the Events before it dropped, and a restart loads it and replays the rest.
// Run by Node on the Hub, never loaded by the mod.

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { apply, empty } from "./state.js";

const SAVE_EVERY = 500;

// The log in `dir`. `seed()` gives State the first time, when there's neither saved State nor a log.
export function openLog(dir, { seed = empty } = {}) {
  mkdirSync(dir, { recursive: true });
  const SAVED = join(dir, "state.json");
  const LOG = join(dir, "events.jsonl");
  let state = existsSync(SAVED) ? JSON.parse(readFileSync(SAVED, "utf8")) : existsSync(LOG) ? empty() : seed();
  const since = [];
  if (existsSync(LOG))
    for (const line of readFileSync(LOG, "utf8").split("\n")) {
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      if (e.seq <= state.seq) continue;
      state = apply(state, e);
      since.push(e);
    }
  const waiting = new Set();

  function save() {
    writeFileSync(`${SAVED}.tmp`, JSON.stringify(state));
    renameSync(`${SAVED}.tmp`, SAVED);
    writeFileSync(LOG, "");
    since.length = 0;
  }
  // A log new to State kept from before it (seed): saved at once, so the seed is never made twice.
  if (!existsSync(SAVED)) save();

  // One Event ({ type, ...its fields }) appended: numbered, on disk, then applied. Says it as appended.
  function append(event) {
    const e = { ...event, seq: state.seq + 1, at: event.at ?? new Date().toISOString() };
    const next = apply(state, e);
    const fd = openSync(LOG, "a");
    try {
      writeSync(fd, `${JSON.stringify(e)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    state = next;
    since.push(e);
    for (const w of [...waiting]) w();
    if (since.length >= SAVE_EVERY) save();
    return e;
  }

  // The Events after `n`, or null when they're gone (saved over): the asker loads State again.
  function after(n) {
    if (n >= state.seq) return [];
    const first = since[0]?.seq ?? state.seq + 1;
    return n + 1 < first ? null : since.filter((e) => e.seq > n);
  }

  // The same, waiting up to `ms` for one when there are none yet.
  function wait(n, ms = 25_000) {
    const now = after(n);
    if (now === null || now.length) return Promise.resolve(now);
    return new Promise((resolve) => {
      const done = () => {
        waiting.delete(done);
        clearTimeout(timer);
        resolve(after(n));
      };
      const timer = setTimeout(done, ms);
      waiting.add(done);
    });
  }

  return { state: () => state, append, after, wait, save };
}
