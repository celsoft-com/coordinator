// Errors the mod meets (a view's draw or a click throwing, a notice of an error), reported to the hub's error log
// (`coord errors add`, through its API) for agents to read there. Each is reported at most once in QUIET_MS by its
// key, so a view failing on every draw reports once. Reporting never throws, and never posts a notice of its own.

import { errorLine } from "./shared/errors.js";
import { coordAsIs } from "./install.js";
import { hub } from "./store.js";
import { ownVersion } from "./sync.js";

const QUIET_MS = 10 * 60_000;
const sent = new Map();

export function reportError(source, error) {
  try {
    if (!hub()) return;
    const line = errorLine({ place: "mod", source, error });
    if (Date.now() - (sent.get(line.key) ?? -Infinity) < QUIET_MS) return;
    sent.set(line.key, Date.now());
    ownVersion()
      .then((v) => coordAsIs(["errors", "add"], { input: JSON.stringify({ ...line, version: v ? `${v.version}-${v.hashes?.mod ?? ""}` : null }) }))
      .catch(() => {});
  } catch {
    // Reporting an error never makes another.
  }
}

// `fn` as a handler: anything it throws, or a promise it returns rejects with, reported from `source`, then thrown on
// as before.
export const guarded = (source, fn) => (...args) => {
  try {
    const r = fn(...args);
    if (typeof r?.catch === "function") r.catch((e) => reportError(source, e));
    return r;
  } catch (e) {
    reportError(source, e);
    throw e;
  }
};
