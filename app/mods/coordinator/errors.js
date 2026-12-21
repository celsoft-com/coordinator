// Errors the mod meets (a view's draw or a click throwing, or Herdr interrupting one, a notice of an error), reported to
// the hub's error log (`coord errors add`, through its API) for agents to read there. Each is reported at most once in
// QUIET_MS by its key, so a view failing on every draw reports once. A refusal the hub answered with (`refused`,
// install.js coordJson) isn't reported: the hub logs any bug behind it itself. Reporting never throws, and never posts
// a notice of its own.

import { errorLine } from "./shared/errors.js";
import { coordAsIs } from "./install.js";
import { hub } from "./store.js";
import { ownVersion } from "./sync.js";
import { hubState, hubStatus } from "./hub-state.js";

const QUIET_MS = 10 * 60_000;
const sent = new Map();

// Herdr's script engine out of memory: every mod's memory is full (one ceiling for the window's mods, which keeps the
// code of each reload), and stays so until Herdr starts its mods afresh. It throws its own "out of memory" error, or
// null when it can't make even that; either is said one way, under one key, so it's one error in the hub's log.
const OUT_OF_MEMORY = "Herdr's mods ran out of memory; they stay out of it until Herdr restarts them";
export const outOfMemory = (error) => error === null || error?.message === "out of memory";

export function reportError(source, error) {
  try {
    if (!hub() || error?.refused) return;
    const line = errorLine({ place: "mod", source, error: outOfMemory(error) ? { message: OUT_OF_MEMORY, stack: error?.stack } : error });
    if (Date.now() - (sent.get(line.key) ?? -Infinity) < QUIET_MS) return;
    sent.set(line.key, Date.now());
    ownVersion()
      .then((v) => coordAsIs(["errors", "add"], { input: JSON.stringify({ ...line, version: v ? `${v.version}-${v.hashes?.mod ?? ""}` : null }) }))
      .catch(() => {});
  } catch {
    // Reporting an error never makes another.
  }
}

// The draws and clicks running now, each marked as Herdr calls in and unmarked as it returns. Herdr stops a script
// that runs too long with an error nothing catches (no catch or finally runs), so a mark still there the next time
// Herdr calls in is one it interrupted.
const running = [];
// Set as Mod sync copies a new version of this mod in: Herdr reloads it then, stopping whatever this load runs, which
// is the reload's doing and no bug.
let replacing = false;
export const beingReplaced = (on) => {
  replacing = on;
};

// Runs `fn` for Herdr, marked as `source` while it runs, after reporting any it interrupted before.
export function marked(source, fn) {
  interrupted();
  running.push(source);
  try {
    return fn();
  } finally {
    running.pop();
  }
}

// Each draw or click Herdr interrupted reported, with how State stood, which says whether it was big or kept; none
// once Mod sync began replacing this load.
export function interrupted() {
  if (!running.length) return;
  if (replacing) return void running.splice(0);
  const s = hubState();
  const st = hubStatus();
  const how = s ? `State ${st.kept ? "kept from before Mod sync's reload" : "from the hub"}, Event ${s.seq}: ${Object.keys(s.slots ?? {}).length} slots, ${Object.keys(s.groups ?? {}).length} groups, ${Object.values(s.issues ?? {}).reduce((n, l) => n + Object.keys(l ?? {}).length, 0)} issues` : "no State yet";
  for (const source of running.splice(0)) reportError(source, { message: `interrupted: Herdr stopped it before it finished (it ran too long, or the mod reloaded as it ran)\n${how}`, stack: null });
}

// `fn` as a handler: anything it throws, or a promise it returns rejects with, reported from `source`, then thrown on
// as before; marked as it runs, so an interrupt is reported too.
export const guarded = (source, fn) => (...args) => {
  try {
    const r = marked(source, () => fn(...args));
    if (typeof r?.catch === "function") r.catch((e) => reportError(source, e));
    return r;
  } catch (e) {
    reportError(source, e);
    throw e;
  }
};
