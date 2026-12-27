// coord's commands doing a machine's own work, for the hub or the terminals it opens there (coord.js main).

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { STATE } from "./folders.js";
import { LABEL, parseSlot, slotName, slotOf } from "../shared/shared.js";
import { HC } from "./hc.js";
import { USAGE, cwd, fail, failed, flags, io, print } from "./run.js";
import { call } from "./server-link.js";

// On a slot's machine, for the hub: one step of its local work (steps.js), its JSON in on stdin and out on stdout.
async function step(args) {
  const { here } = await import("./steps.js");
  const step = Object.hasOwn(here, args[0] ?? "") ? here[args[0]] : null;
  if (!step) fail(`There's no step ${args[0]}; there are ${Object.keys(here).join(", ")}.`, 2);
  try {
    print(JSON.stringify(step(JSON.parse(io().input())) ?? null));
  } catch (e) {
    failed(e);
  }
}

// The agent's own start in its slot (what Herdr runs in its tab): everything it's given worked out here.
async function agent(args) {
  const slot = slotOf(cwd());
  if (!slot) fail("coord agent runs in a slot's worktree, ~/.herdr/worktrees/<repo>/<group>.", 2);
  // The launch file the hub left for it (start.js): its messages are given once, then cleared from the file.
  const start = await import("./start.js");
  const handed = start.readLaunch(STATE(), slot.repo, slot.group);
  // Its terminal marked as Coordinator's, with the stage the hub keeps for it: herdr-core here, no server.
  if (process.env.HC_TERMINAL_ID) {
    const stage = handed?.stage ?? { name: "", text: "" };
    try {
      execFileSync(HC(), ["label", process.env.HC_TERMINAL_ID, `${LABEL.stage}=${stage.name}`, `${LABEL.stageText}=${stage.text}`, `${LABEL.slot}=${slotName(slot.repo, slot.group)}`], { stdio: "ignore" });
    } catch {}
  }
  // Every start and resume is prepared by the hub first, which leaves it.
  if (!handed) fail(`The hub hasn't prepared ${slotName(slot.repo, slot.group)} here: start or resume it from Coordinator.`, 3);
  const first = handed.first ?? "";
  if (first) start.receive(STATE(), slotName(slot.repo, slot.group), JSON.stringify({ ...handed, first: "" }));
  const { launch } = await import("./launch.js");
  const f = flags(args);
  process.exit(launch({ slot, cwd: cwd(), state: STATE(), resume: f.session || Boolean(f.resume), replaces: f.replaces || null, first, handed }));
}

// On a slot's machine: its launch file, prepared by the hub, kept; read from stdin.
async function receive(args) {
  const start = await import("./start.js");
  const slot = flags(args.slice(1)).rest[0];
  if (!slot) fail(USAGE, 2);
  try {
    print(JSON.stringify(start.receive(STATE(), slot, io().input())));
  } catch (e) {
    failed(e);
  }
}

// On a machine: the Claude session running in terminal <address> here, by Claude's own record of each process
// (~/.claude/sessions/<pid>.json), the one whose process is in that terminal, and the slot's worktree here, where
// its agent carries it on: { session, folder }.
async function session(args) {
  const f = flags(args);
  const address = f.rest[0];
  const slot = parseSlot(f.slot ?? "");
  if (!address || !slot) fail("coord session <address> --slot <repo@group>", 2);
  const folder = join(homedir(), ".herdr", "worktrees", slot.repo, slot.group);
  if (!existsSync(folder)) fail(`${f.slot} has no worktree here (${folder}).`, 3);
  // hc get, not ls: only it gives the terminal's process.
  let term = null;
  try {
    term = JSON.parse(execFileSync(HC(), ["get", address, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {}
  if (!term?.pid) fail(`${address} isn't a terminal here.`, 3);
  const { sessionIn } = await import("./launch.js");
  const id = sessionIn(term.pid);
  if (!id) fail(`${address} isn't running Claude.`, 3);
  print(JSON.stringify({ session: id, folder }));
}

// git's credential helper for GitHub (set by coord github receive): the org's account's token, on output only.
async function gitCredential(args) {
  if (args[0] === "get") {
    const accounts = await import("./accounts.js");
    const dev = (await import("./hub-settings.js")).hubSettings().development ?? "~/Development";
    io().out(accounts.credential(io().input(), dev, cwd()));
  }
}

// Agents started before reminders moved to the hub still run this from their hook as each prompt is sent: it says
// nothing and succeeds, since a hook that fails with 2 refuses every prompt.
async function remind() {}

// This machine's memory and each of its agents', for the hub's throttle: their process ids from hc with no command,
// since ls --json leaves them out.
async function stats() {
  const { stats } = await import("./throttle.js");
  print(JSON.stringify(stats(JSON.parse(execFileSync(HC(), [], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })).terminals)));
}

async function status() {
  print(JSON.stringify(await call("status"), null, 2));
}

async function serve(args) {
  (await import("../hub/server.js")).serve(args[0]);
}

export default { step, agent, "slot receive": receive, session, "git-credential": gitCredential, remind, stats, status, serve };
