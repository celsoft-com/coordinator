// The hub's log, as every hub process opens it (log.js): each area's files from before the log brought in once,
// the first time a process finds the area isn't in State. Run by Node on the hub, never loaded by the mod.

import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { openLog } from "./log.js";
import { importedOf } from "./state.js";
import { IMPORTS } from "./imports.js";

const opened = new Map();

// The hub's log at `dir` (default: ~/.local/state/coordinator/log), opened once per process.
export function hubLog(dir = join(homedir(), ".local/state/coordinator/log")) {
  if (!opened.has(dir)) {
    const log = openLog(dir);
    for (const [area, read] of Object.entries(IMPORTS)) if (!importedOf(log.state()).includes(area)) log.append({ type: "area.imported", area, data: read(dirname(dir)) });
    opened.set(dir, log);
  }
  return opened.get(dir);
}
