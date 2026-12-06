// A line of Coordinator's error logs: one JSON object per line of errors.log in each machine's coord state folder
// (coord there, and on the hub its server too; the mod's errors are reported to the hub's). Its key is the same for
// every repeat of one error (its place, source and first line, numbers and paths blanked), so readers count repeats as
// one. Loaded by the mod, the hub and every machine alike.

export const ERROR_LOG_MAX = 1024 * 1024;

const BUGS = [TypeError, ReferenceError, RangeError, SyntaxError, EvalError, URIError];
// A bug in Coordinator's own code: one of JavaScript's own errors, never a refusal, a failed command or the network.
export const isBug = (e) => BUGS.some((B) => e instanceof B) && !(e instanceof TypeError && e.message === "fetch failed");

const blank = (t) => String(t ?? "").split("\n")[0].replace(/(?:\/[\w.@-]+)+/g, "<path>").replace(/\d+/g, "N");
// FNV-1a, 32 bits: the same everywhere, with nothing to load.
function hash(t) {
  let h = 0x811c9dc5;
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}
export const errorKey = ({ place, source, message }) => hash(`${place}|${source}|${blank(message)}`);

// The line for `error` (an Error or anything thrown) at `place` (mod, hub or coord), from `source` (the module and
// function, or the coord command).
export function errorLine({ place, machine = null, version = null, source, error, at = new Date().toISOString() }) {
  const message = String(error?.message ?? error).slice(0, 2000);
  const stack = typeof error?.stack === "string" ? error.stack.slice(0, 8000) : null;
  return { at, place, machine, version, source: String(source).slice(0, 200), message, stack, key: errorKey({ place, source, message }) };
}
