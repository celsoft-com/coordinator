// The hub's throttles, one per machine agents run on, as the mod sees them: the worst level and each machine's. The
// hub brings back what they closed or held itself.

import { coordJson } from "./install.js";

// Asks the hub before starting on machine `start.on`: { held } (held: it starts there once memory is clear).
export const admit = (start) => coordJson(["throttle", "admit", start.slot, ...(start.issue ? ["--issue", start.issue] : []), ...(start.repos?.length ? ["--repos", start.repos.join(",")] : []), ...(start.on ? ["--on", start.on] : [])]).catch(() => ({ held: false }));

export const THROTTLE_NOTE = { soft: ["Memory short", "warning"], hard: ["Memory nearly out", "danger"] };
