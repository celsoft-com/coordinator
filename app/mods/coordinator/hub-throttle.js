// Each hub's throttle, as the mod sees and serves it: its level, and the agents ready to come back (a closed or
// paused slot to resume, or a held start to run), which only the app can do since it opens Herdr's tabs.

import { coordJson } from "./install.js";

// { level, away, ready, asked } on a hub, or null when it can't answer.
export const readThrottle = (machine) => coordJson(machine, ["throttle"]).catch(() => null);

// Asks a hub before starting there: { held } (held: it starts once memory is clear).
export const admit = (machine, start) => coordJson(machine, ["throttle", "admit", start.slot, ...(start.issue ? ["--issue", start.issue] : []), ...(start.repos?.length ? ["--repos", start.repos.join(",")] : [])]).catch(() => ({ held: false }));

// The app brought one back.
export const broughtBack = (machine, slot) => coordJson(machine, ["throttle", "done", slot]).catch(() => null);

export const THROTTLE_NOTE = { soft: ["Memory short", "warning"], hard: ["Memory nearly out", "danger"] };
