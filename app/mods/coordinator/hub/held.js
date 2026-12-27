// What a managed script printed, held on the hub until the user shares it with the agent or keeps it private
// (hub/feature-scripts.js): each output in a private file of its own, named by a task of the slot's Runbook (its
// `waiting.output`), never in State or its log, where agents could read it, and deleted once decided or once no task
// names it. Run by Node on the hub, never loaded by the mod.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HUB } from "../worker/folders.js";

const dir = () => join(HUB(), "held");
const fileOf = (id) => join(dir(), `${id}.json`);
// How long a file has to name its task, so one just written is never taken for one no task names.
const NAMED_MS = 60_000;

// `run` (what a run came to, its output included) held: the id it's held by.
export function hold(run) {
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const id = randomUUID();
  writeFileSync(fileOf(id), JSON.stringify(run), { mode: 0o600, flag: "wx" });
  return id;
}

// What's held by `id`, or null when it's gone.
export const heldOf = (id) => (existsSync(fileOf(id)) ? JSON.parse(readFileSync(fileOf(id), "utf8")) : null);

export const letGo = (id) => rmSync(fileOf(id), { force: true });

// Every output held that no task names any more (`named`, the ids they name) deleted.
export function letGoOthers(named, now = Date.now()) {
  if (!existsSync(dir())) return;
  for (const f of readdirSync(dir())) if (!named.has(f.replace(/\.json$/, "")) && now - statSync(join(dir(), f)).mtimeMs > NAMED_MS) rmSync(join(dir(), f), { force: true });
}
