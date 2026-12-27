// The hub's log, as every hub process opens it (log.js): each area's files from before the log brought in once,
// the first time a process finds the area isn't in State, and groups made once from the slots and issues before them. Run by Node on the hub, never loaded by the mod.

import { cpSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATE, isHub } from "./folders.js";
import { openLog } from "./log.js";
import { importedOf, empty, splitIssues } from "../shared/state.js";
import { IMPORTS } from "./imports.js";
import { FEATURES } from "../shared/features.js";

const opened = new Map();

// The hub's log at `dir` (default: ~/.local/state/coordinator/log), opened once per process.
export function hubLog(dir = join(STATE(), "log")) {
  if (!opened.has(dir)) {
    const log = openLog(dir);
    for (const [area, read] of Object.entries(IMPORTS)) if (!importedOf(log.state()).includes(area)) log.append({ type: "area.imported", area, data: read(dirname(dir)) });
    // Groups made once from the slots and issues of before them.
    if (!importedOf(log.state()).includes("groups")) log.append({ type: "groups.made" });
    // The default group made once, the loose slots folded into it.
    if (!importedOf(log.state()).includes("default-group")) log.append({ type: "groups.defaulted" });
    // Issues stored as one list per repo, once; each document's files copied first to its issue's repo's folder
    // (hub/docs/<repo>/<name>/<doc>), so the split never names a document whose files aren't there.
    if (!importedOf(log.state()).includes("issues-per-repo")) {
      const hub = join(dirname(dir), "hub");
      for (const [repo, list] of Object.entries(splitIssues(log.state()).docs ?? {}))
        for (const slug of Object.keys(list ?? {})) {
          const from = join(hub, "issues", slug, "docs");
          if (existsSync(from)) cpSync(from, join(hub, "docs", repo, slug), { recursive: true });
        }
      log.append({ type: "issues.split" });
    }
    // Each Feature's data moved once from where it was kept before it was a Feature (shared/features.js).
    for (const f of FEATURES.filter((f) => f.from)) if (!importedOf(log.state()).includes(`feature:${f.name}`)) log.append({ type: "plugin.moved", feature: f.name });
    // Each slot's open tasks moved once into its Runbooks, its task list retired.
    if (!importedOf(log.state()).includes("tasks-retired")) log.append({ type: "tasks.retired", at: new Date().toISOString() });
    // Every slot's Runbooks copied into it once.
    if (!importedOf(log.state()).includes("runbooks-copied")) log.append({ type: "runbooks.copied" });
    // A Re-apply on the log from before replays as it was.
    if (!importedOf(log.state()).includes("reapply-keeps")) log.append({ type: "reapply.keeps" });
    // What slots asked the user of managed scripts put once in their Runbooks.
    if (!importedOf(log.state()).includes("script-asks")) log.append({ type: "scripts.asked", at: new Date().toISOString() });
    opened.set(dir, log);
  }
  return opened.get(dir);
}

// The hub's State, or empty State on a machine that isn't the hub (so reading never makes a log there).
export const hubState = () => (isHub() ? hubLog().state() : empty());
