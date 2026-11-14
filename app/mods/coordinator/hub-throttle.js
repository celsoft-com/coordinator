// The hub's throttles, one per machine agents run on, as the mod sees and serves them: the worst level and each
// machine's, and the agents ready to come back (a closed or paused slot to resume, or a held start to run on its
// machine), each brought back by asking the hub, which opens its space.

import { coordJson } from "./install.js";

// Asks the hub before starting on machine `start.on`: { held } (held: it starts there once memory is clear).
export const admit = (machine, start) => coordJson(machine, ["throttle", "admit", start.slot, ...(start.issue ? ["--issue", start.issue] : []), ...(start.repos?.length ? ["--repos", start.repos.join(",")] : []), ...(start.on ? ["--on", start.on] : [])]).catch(() => ({ held: false }));

// The app brought one back.
export const broughtBack = (machine, slot) => coordJson(machine, ["throttle", "done", slot]).catch(() => null);

export const THROTTLE_NOTE = { soft: ["Memory short", "warning"], hard: ["Memory nearly out", "danger"] };
