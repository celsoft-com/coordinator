// The Hub's log of Events: the only way its State changes. Any process on the Hub (its server, `coord land`, the
// PR watcher, a start being prepared) appends to it under one lock: it reads the Events it hasn't seen, numbers its
// own next, writes it to disk and flushes before applying it, so every Event has one place in one order and a crash
// loses nothing confirmed. Now and then State is saved at its number and the log starts afresh; a process that
// finds the log replaced loads the saved State and goes on from there. Run by Node on the Hub, never loaded by the mod.

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, watch, writeFileSync, writeSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { apply, empty } from "../shared/state.js";
import { SCHEMA } from "../shared/schema.js";
import { lockedSync } from "./lock.js";

const SAVE_EVERY = 500;

// Under test (tests/fakes/register.js gives each test process a scratch HOME and names the real one), a log inside
// the real home is refused before anything is made, so no test can reach the live hub's log.
function untested(dir) {
  const real = process.env.COORD_TEST_REAL_HOME;
  if (real && (resolve(dir) + sep).startsWith(resolve(real) + sep)) throw new Error(`A test may never open a log in the real home: ${dir}`);
}

// The log in `dir`. `seed()` gives State the very first time, when there's neither saved State nor a log.
export function openLog(dir, { seed = empty } = {}) {
  untested(dir);
  mkdirSync(dir, { recursive: true });
  const SAVED = join(dir, "state.json");
  const LOG = join(dir, "events.jsonl");
  const LOCK = join(dir, ".lock");
  let state = empty();
  let offset = 0;
  let file = null;
  const since = [];
  const waiting = new Set();

  // The lock, taken once however deep: work done while holding it (locked) appends without taking it again.
  let held = false;
  const withLock = (work) => {
    if (held) return work();
    return lockedSync(LOCK, () => {
      held = true;
      try {
        return work();
      } finally {
        held = false;
      }
    });
  };

  const inode = () => (existsSync(LOG) ? statSync(LOG).ino : null);
  function reload() {
    state = existsSync(SAVED) ? JSON.parse(readFileSync(SAVED, "utf8")) : empty();
    offset = 0;
    file = inode();
    since.length = 0;
  }
  // The Events other processes appended since this one last looked, applied; a replaced log (saved over) reloads.
  function catchUp() {
    if (inode() !== file) reload();
    if (!existsSync(LOG)) return;
    const size = statSync(LOG).size;
    if (size <= offset) return;
    const fd = openSync(LOG, "r");
    const buf = Buffer.alloc(size - offset);
    try {
      readSync(fd, buf, 0, buf.length, offset);
    } finally {
      closeSync(fd);
    }
    const text = buf.toString("utf8");
    const whole = text.lastIndexOf("\n") + 1;
    for (const line of text.slice(0, whole).split("\n")) {
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      if (e.seq <= state.seq) continue;
      state = apply(state, e);
      since.push(e);
    }
    offset += Buffer.byteLength(text.slice(0, whole));
  }
  const tell = () => {
    for (const w of [...waiting]) w();
  };

  function save() {
    writeFileSync(`${SAVED}.tmp`, JSON.stringify(state));
    renameSync(`${SAVED}.tmp`, SAVED);
    writeFileSync(`${LOG}.tmp`, "");
    renameSync(`${LOG}.tmp`, LOG);
    offset = 0;
    file = inode();
    since.length = 0;
  }

  withLock(() => {
    // The very first time, State is seeded (from what was kept before the log) and saved at once, so never twice.
    if (!existsSync(SAVED) && !existsSync(LOG)) {
      state = seed();
      save();
    }
    reload();
    catchUp();
  });

  // One Event ({ type, ...its fields }) appended: numbered after every Event before it, on disk, then applied.
  // Says it as appended; refuses one State can't take, writing nothing.
  function append(event) {
    const e = withLock(() => {
      catchUp();
      const e = { ...event, seq: state.seq + 1, at: event.at ?? new Date().toISOString(), schema: SCHEMA };
      const next = apply(state, e, { strict: true });
      const line = `${JSON.stringify(e)}\n`;
      const fd = openSync(LOG, "a");
      try {
        writeSync(fd, line);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      if (file === null) file = inode();
      offset += Buffer.byteLength(line);
      state = next;
      since.push(e);
      if (since.length >= SAVE_EVERY) save();
      return e;
    });
    tell();
    return e;
  }

  // The Events after `n`, or null when they're gone (saved over): the asker loads State again.
  function after(n) {
    catchUp();
    if (n >= state.seq) return [];
    const first = since[0]?.seq ?? state.seq + 1;
    return n + 1 < first ? null : since.filter((e) => e.seq > n);
  }

  // The same, waiting up to `ms` for one when there are none yet (another process's Events are seen within a second).
  // One this process can't apply (a gap, or newer code's) rejects it, never thrown from a timer.
  function wait(n, ms = 25_000) {
    const now = after(n);
    if (now === null || now.length) return Promise.resolve(now);
    return new Promise((resolve, reject) => {
      const look = (last) => {
        let got;
        try {
          got = after(n);
        } catch (e) {
          stop();
          return reject(e);
        }
        if (last || got === null || got.length) {
          stop();
          resolve(got);
        }
      };
      const check = () => look(false);
      const stop = () => {
        waiting.delete(check);
        clearTimeout(timer);
        clearInterval(poll);
      };
      const timer = setTimeout(() => look(true), ms);
      const poll = setInterval(check, 1000);
      waiting.add(check);
    });
  }

  // State as of every Event appended by any process.
  const current = () => {
    catchUp();
    return state;
  };

  // For a long-lived process (the hub's server): another process's Event tells its waiters at once.
  function follow() {
    try {
      const w = watch(dir, () => tell());
      w.unref?.();
    } catch {}
  }

  // Runs `work` with State current and no other process appending until it's done: a read, then the Events it
  // appends from what it read, can't be undercut by another process's change between them. Says what it returns.
  const locked = (work) =>
    withLock(() => {
      catchUp();
      return work();
    });

  return { state: current, append, after, wait, locked, save: () => withLock(() => (catchUp(), save())), follow };
}
