// One process at a time: a folder made atomically is the lock; one older than `stale` ms is from a process that
// died and is taken over. A lock that can't be made for any reason but another holding it (its folder gone) is an
// error at once, never waited on. Run by Node, never loaded by the mod.

import { mkdirSync, rmSync, statSync, utimesSync } from "node:fs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cantLock = (path, e) => new Error(`Can't take the lock ${path}: ${e.message}`);

// Runs `work` holding the lock and says true; when another holds it, runs `meanwhile` instead and says false.
export async function exclusive(path, { stale = 15000 } = {}, work, meanwhile) {
  try {
    mkdirSync(path);
  } catch (e) {
    if (e.code !== "EEXIST") throw cantLock(path, e);
    let age = 0;
    try {
      age = Date.now() - statSync(path).mtimeMs;
    } catch {}
    if (age < stale) {
      await meanwhile();
      return false;
    }
    rmSync(path, { recursive: true, force: true });
    mkdirSync(path, { recursive: true });
  }
  try {
    await work();
    return true;
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

// Runs `work` holding the lock, however long it takes (kept fresh every few seconds, so one a process left as it died is
// taken over within `stale` ms), waiting for another that holds it. Says what `work` returns; with `wait` false, null at
// once when another holds it.
export async function holding(path, work, { wait = true, stale = 60_000 } = {}) {
  for (;;) {
    let said;
    const mine = await exclusive(path, { stale }, async () => {
      const fresh = setInterval(() => {
        try {
          utimesSync(path, new Date(), new Date());
        } catch {}
      }, stale / 10);
      try {
        said = await work();
      } finally {
        clearInterval(fresh);
      }
    }, () => {});
    if (mine) return said;
    if (!wait) return null;
    await sleep(200);
  }
}

// Waits while `path` exists and is younger than `stale` ms (another process's work in progress), up to `max` ms.
export async function waitWhile(path, { stale = 60000, max = 20000 } = {}) {
  for (let waited = 0; waited < max; waited += 100) {
    try {
      if (Date.now() - statSync(path).mtimeMs > stale) return;
    } catch {
      return;
    }
    await sleep(100);
  }
}

// Runs `work` holding the lock, waiting (without an event loop: briefly) while another process holds it, and giving
// up with an error after `max` ms; a lock older than `stale` ms is from a process that died and is taken over. Says
// what `work` returns.
export function lockedSync(path, work, { stale = 30000, max = 30000 } = {}) {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(path);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw cantLock(path, e);
      let age;
      try {
        age = Date.now() - statSync(path).mtimeMs;
      } catch {
        continue;
      }
      if (age >= stale) {
        rmSync(path, { recursive: true, force: true });
        continue;
      }
      if (Date.now() - started >= max) throw new Error(`Gave up after ${max} ms waiting for the lock ${path}, which another process holds.`);
      Atomics.wait(pause, 0, 0, 20);
    }
  }
  try {
    return work();
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

// Whether the process `pid` runs on this machine.
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}
