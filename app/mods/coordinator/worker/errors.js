// This machine's error log, ~/.local/state/coordinator/errors.log (shared/errors.js says a line): appended to by coord
// and, on the hub, by its server and for the mod; at ERROR_LOG_MAX it's renamed errors.log.1 (one old file kept) and a
// new one started. Run by Node, never loaded by the mod.

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { errorLine, isBug, ERROR_LOG_MAX } from "../shared/errors.js";
import { versionOf } from "./install-code.js";

export const errorLog = () => join(homedir(), ".local/state/coordinator/errors.log");

export function logLine(line) {
  const f = errorLog();
  try {
    mkdirSync(dirname(f), { recursive: true });
    if (existsSync(f) && statSync(f).size >= ERROR_LOG_MAX) renameSync(f, `${f}.1`);
    appendFileSync(f, `${JSON.stringify(line)}\n`);
  } catch {
    // Logging an error never makes another.
  }
}

const version = () => {
  try {
    return versionOf();
  } catch {
    return null;
  }
};

// Where a line from this machine comes from: the hub (its server and every hub command), or coord on a machine.
const place = () => (existsSync(join(homedir(), ".local/state/coordinator/hub")) ? "hub" : "coord");

// `error` logged from `source`.
export const logError = (error, source) => logLine(errorLine({ place: place(), version: version(), source, error }));
// Logged only when it's a bug in our own code (isBug), never a refusal or a failed command.
export const logBug = (error, source) => isBug(error) && logError(error, source);

// This machine's lines, oldest first, those after `since` (an ISO time) alone when given.
export function readErrors({ since = null } = {}) {
  const f = errorLog();
  return [`${f}.1`, f].filter((p) => existsSync(p)).flatMap((p) => readFileSync(p, "utf8").split("\n")).filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((l) => l && (!since || l.at > since));
}

// A failure the hub's server (or a process of its own) met at `what`: said on its output, as before, and logged.
export function report(what, error) {
  const message = String(error?.message ?? error).trim();
  console.error(`${what}: ${message}`);
  logError(typeof error === "string" ? { message, stack: null } : error, what);
}
