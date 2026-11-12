// One process at a time: a folder made atomically is the lock; one older than `stale` ms is from a process that
// died and is taken over. Run by Node, never loaded by the mod.

import { mkdirSync, rmSync, statSync } from "node:fs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Runs `work` holding the lock and says true; when another holds it, runs `meanwhile` instead and says false.
export async function exclusive(path, { stale = 15000 } = {}, work, meanwhile) {
  try {
    mkdirSync(path);
  } catch {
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
