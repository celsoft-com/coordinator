// The hub's commands on what it keeps of errors and of what the user's mods see (coord.js main).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorLine } from "../shared/errors.js";
import { logError, logLine, readErrors } from "../worker/errors.js";
import { hubLog } from "../worker/hub-log.js";
import { live } from "../worker/install-code.js";
import { HUB } from "../worker/issues.js";
import { agentMachines, isSelf } from "../worker/machines.js";
import { fail, flags, io, print } from "../worker/run.js";
import { attempt } from "../worker/server-link.js";
import { on } from "../worker/steps.js";
import { handOver } from "./feature-runbook.js";
import { kept, say } from "./sending.js";
import * as watcher from "./watcher.js";
import * as work from "./work.js";

// Coordinator's error logs (worker/errors.js), the hub's: `errors add` keeps an error the user's mod met (its JSON on
// stdin) in the hub's log; `errors` reads the hub's log with each machine's that runs agents, oldest first, each line
// naming its machine, the last --limit (default 50), after --since, from --machine alone when given; `errors keep`
// opens the Error Watcher when it isn't running (hub/watcher.js), and `errors watch` is its pane's loop (--once:
// one pass).
async function errors(args) {
  const f = flags(args);
  if (!existsSync(HUB)) fail("Coordinator's error logs are read on the hub.", 3);
  if (f.rest[0] === "add") {
    if (io().as()) fail("Only the user's mod reports its errors here.", 2);
    let r;
    try {
      r = JSON.parse(io().input());
    } catch {
      fail("Send the error as JSON.", 2);
    }
    if (typeof r?.source !== "string" || typeof r?.message !== "string") fail("An error needs its source and message.", 2);
    const text = (v) => (typeof v === "string" ? v : null);
    const line = errorLine({ place: "mod", machine: text(r.machine), version: text(r.version), source: r.source, error: { message: r.message, stack: text(r.stack) } });
    logLine(line);
    return print(f.json ? JSON.stringify(line) : `Logged ${line.key}.`);
  }
  if (f.rest[0] === "watch" || f.rest[0] === "keep") {
    if (io().as()) fail("The error watcher is the hub's own.", 2);
    if (f.rest[0] === "keep") {
      const place = watcher.placeOf();
      if (place.why) fail(`The error watcher doesn't run: ${place.why}.`, 3);
      watcher.ready(place);
      const address = await work.openWatcher(place, [process.execPath, live("hub/hub-run.js"), "errors", "watch"]);
      return print(address ? `The error watcher runs in ${place.slot}'s space (${address}).` : `The error watcher runs in ${place.slot}'s space already.`);
    }
    const stamp = () => new Date().toLocaleTimeString([], { hour12: false });
    return watcher.watch({
      once: Boolean(f.once),
      print: (line) => print(`${stamp()} ${line}`),
      hand: async (slot) => handOver(slot, { send: say }),
      // A fresh agent for the slot, opening with what's kept for it (its Step): the throttle asked first.
      start: async (slot) => {
        const place = watcher.placeOf();
        if ((await attempt("admit", { slot, on: place.machine }))?.held) return `held: memory is short on ${place.machine}`;
        return work.startSlot(place.repo, watcher.GROUP, place.machine, { kept: kept(), anew: true });
      },
      report: (e) => logError(e, "coord errors watch"),
    });
  }
  const since = f.since ?? null;
  const state = hubLog().state();
  const self = state.hub?.self ?? null;
  const found = readErrors({ since }).map((l) => ({ ...l, machine: l.machine ?? (l.place === "mod" ? null : self) }));
  const unread = [];
  // A machine whose last check found what stops it working (but a login the hub restarts itself) isn't read: it's named
  // once as not set up, with the first of what it lacks.
  const unready = [];
  for (const m of agentMachines().filter((m) => !isSelf(m) && (!f.machine || f.machine === m))) {
    const lacks = (state.checks?.[m]?.problems ?? []).find((p) => p.level === "error" && p.id !== "login");
    if (lacks) {
      unready.push({ machine: m, why: lacks.say });
      continue;
    }
    try {
      found.push(...(await on(m).errors({ since })).map((l) => ({ ...l, machine: m })));
    } catch (e) {
      unread.push({ machine: m, why: String(e.message).trim().split("\n").pop() });
    }
  }
  const limit = Number(f.limit) || 50;
  const shown = found.filter((l) => !f.machine || l.machine === f.machine).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).slice(-limit);
  if (f.json) return print(JSON.stringify({ errors: shown, unread, unready }, null, 2));
  if (!shown.length) print(`No errors${since ? ` since ${since}` : ""}.`);
  for (const l of shown) print(`${l.at} ${l.place} on ${l.machine ?? "the user's computer"} (${l.version ?? "?"}), ${l.source} [${l.key}]: ${l.message}${l.stack ? `\n  ${l.stack.split("\n").slice(1, 4).map((x) => x.trim()).join("\n  ")}` : ""}`);
  for (const u of unread) print(`Couldn't read ${u.machine}'s log: ${u.why}`);
  for (const u of unready) print(`${u.machine} isn't set up (Settings, Hub, Machines): ${u.why}`);
}

// What the user's mods see (mod-view.js), the hub's: `view add` keeps one a mod reports (its JSON on stdin), the last
// VIEWS_KEPT of them; `views` reads them, newest first.
const VIEWS_KEPT = 5;
async function views(args, command) {
  const f = flags(args);
  if (!existsSync(HUB)) fail("What the mods see is kept on the hub.", 3);
  const file = join(HUB, "mod-views.json");
  const kept = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  if (command === "view" && f.rest[0] === "add") {
    if (io().as()) fail("Only the user's mod reports what it sees.", 2);
    let v;
    try {
      v = JSON.parse(io().input());
    } catch {
      fail("Send the view as JSON.", 2);
    }
    const all = [{ at: new Date().toISOString(), ...v }, ...kept].slice(0, VIEWS_KEPT);
    writeFileSync(file, `${JSON.stringify(all, null, 1)}\n`);
    return print(f.json ? JSON.stringify({ kept: all.length }) : "Kept.");
  }
  print(JSON.stringify(kept.slice(0, Number(f.limit) || VIEWS_KEPT), null, 2));
}

export default { errors, views, view: views };
