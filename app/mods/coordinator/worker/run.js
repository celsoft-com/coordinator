// One run of a coord command (coord.js main): where it writes, reads and acts, what its arguments say, and how it ends,
// for every module of commands (commands-*.js here and in hub/). Run by Node, never loaded by the mod.

import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { format } from "node:util";
import { slotName, slotOf } from "../shared/shared.js";
import { logBug } from "./errors.js";

export const USAGE = `coord: a machine's system work, for the hub and the Herdr app. Everything else is the hub's: the user's
Coordinator in Herdr, and an agent's bus tool, send(type, body), whose types are listed at its start.

coord serve                    the hub's server (started by status)
coord status                   the hub's server running on this code, started when it isn't
coord stats                    this machine's memory and each of its agents', for the hub's throttle
coord step <name>              on a slot's machine, for the hub: one step of its local work (steps.js; JSON on stdin and stdout)
coord slot receive <slot>      a slot's start handed to this machine by the hub (its launch file on stdin)
coord agent [--resume] [--session <id> [--replaces <terminal>]]   start this slot's agent here (what Herdr runs in its tab), from its launch file
coord session <address> --slot <repo@group>   the Claude session running in that terminal here, and the slot's worktree
coord skills install-here|uninstall-here '<install>'   one of the hub's skill installs, applied on this machine
coord github accounts | receive <login> | forget <login> | orgs-receive | clone <org/repo>
                               gh's accounts here (fingerprints only), one the hub pipes in or signed out, which account
                               acts for each org, and a repo cloned here as its org's account
coord git-credential get        git's helper for GitHub: the org's account, from gh
coord hub token                 a new token for the user's mod to reach this hub's API (printed once, as JSON with its url)
coord hub key                   the hub's public SSH key
coord hub url                   the address of the hub's API (https at its Tailscale name), as JSON
coord hub address               the hub's server, its API listening: records its address, and when it moved, forgets paired browsers and moves running agents onto it
coord hub settings [--set <json>]  this machine's hub settings, if it's the hub (how the mod finds and sets up the hub)
coord remind                   nothing (agents' hooks from before the hub sent reminders still run it)`;

// Where a run writes, reads and acts: this process (run as a command), or one request the hub's server answers
// itself (runHere), each its own even when several run at once.
export class Exit extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.exitCode = code;
  }
}
export const context = new AsyncLocalStorage();
export const PROCESS = { out: (t) => process.stdout.write(t), err: (t) => process.stderr.write(t), input: () => readFileSync(0, "utf8"), as: () => process.env.COORD_AS_SLOT || null, methods: null };
export const io = () => context.getStore() ?? PROCESS;
export const print = (...a) => io().out(`${format(...a)}\n`);
// The folder a run is in: this process's, run as a command; none for a request the hub's server answers, so no
// slot is ever worked out from where the server happens to run.
export const cwd = () => (io() === PROCESS ? process.cwd() : "/");

export function fail(message, code = 1) {
  io().err(`${message}\n`);
  throw new Exit(code);
}

// The command a run is: what its errors are logged from.
export const source = () => `coord ${(io().argv ?? []).slice(0, 2).join(" ")}`.trim();
// A caught error answered as this run's failure, logged first when it's a bug in our own code (worker/errors.js).
export function failed(e) {
  if (e instanceof Exit) throw e;
  logBug(e, source());
  fail(e.message, typeof e.code === "number" ? e.code : 1);
}

// Who's running this: an agent the hub's API knows by its token runs as its slot (COORD_AS_SLOT, set by the API
// alone); else the slot of the worktree it's run in.
export function me() {
  if (io().as()) return { slot: io().as(), address: null };
  const s = slotOf(cwd());
  return { slot: s ? slotName(s.repo, s.group) : null, address: io() === PROCESS ? process.env.HC_TERMINAL_ID ?? null : null };
}

// Flags (--name value, --all) out of the arguments, the rest kept in order.
export function flags(args) {
  const out = { rest: [] };
  for (let i = 0; i < args.length; i++) {
    const m = args[i].match(/^--([a-z-]+)$/);
    if (!m) out.rest.push(args[i]);
    else if (["all", "json", "remove", "more", "combined", "resume", "worktree", "forget", "task", "remove-worktrees", "keep-branch", "user", "runbook", "queued", "once", "follower", "again", "step", "draft", "ready"].includes(m[1])) out[m[1]] = true;
    else out[m[1]] = args[++i] ?? "";
  }
  return out;
}
