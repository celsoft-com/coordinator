// coord: the command on every machine, kept current by the hub. Run as a command (by the hub on a machine, by
// the user), it does its work there; on the hub, its server runs the quick ones itself (main), each request's
// output, input and slot its own, and reaches its own server's methods directly. Each area's commands are a module of
// their own (commands-*.js, a machine's here and the hub's in hub/), its default export their functions by command. Run
// by Node, never loaded by the mod.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { logError } from "./errors.js";
import { Exit, PROCESS, USAGE, context, fail, source } from "./run.js";

// Each area's module, loaded as one of its commands runs: hub/ isn't on a machine that isn't the hub.
const machine = () => import("./commands-machine.js");
const issues = () => import("../hub/commands-issues.js");
const messages = () => import("../hub/commands-messages.js");
const landing = () => import("../hub/commands-landing.js");
const slots = () => import("../hub/commands-slots.js");
const machines = () => import("../hub/commands-machines.js");
const repos = () => import("../hub/commands-repos.js");
const features = () => import("../hub/commands-features.js");
const errors = () => import("../hub/commands-errors.js");

// Every command by its name, or by its name and its first argument where another area does that one.
export const COMMANDS = {
  serve: machine, status: machine, stats: machine, step: machine, agent: machine, session: machine, remind: machine, "git-credential": machine, "slot receive": machine,
  github: () => import("./commands-github.js"),
  skills: () => import("./commands-skills.js"),
  hub: () => import("./commands-hub.js"),
  issue: issues, doc: issues, plan: issues,
  group: () => import("../hub/commands-groups.js"),
  send: messages, log: messages, inbox: messages, seen: messages, ls: messages,
  land: landing, landings: landing, push: landing, pr: landing, changes: landing,
  slot: slots, adopt: slots, stage: slots, paused: slots, throttle: slots,
  machine: machines, worktrees: machines, worktree: machines,
  repo: repos, repos, secrets: repos, profiles: repos,
  feature: features, catalog: features,
  errors, view: errors, views: errors,
};

// What coord does as a command: a machine's system work. Every other command is the hub's, run only by its server
// (for the user's mod through its API, for an agent through the bus) or a process the server starts (hub-run.js).
const SYSTEM = { serve: null, status: null, stats: null, step: null, agent: null, session: null, remind: null, "git-credential": null, slot: ["receive"], hub: ["token", "key", "settings", "url"], github: ["accounts", "receive", "forget", "orgs-receive", "clone"], skills: ["install-here", "uninstall-here"] };
export const system = ([command, sub]) => Object.hasOwn(SYSTEM, command) && (SYSTEM[command] === null || SYSTEM[command].includes(sub));
const NOT_HERE = (command) => `coord ${command ?? ""} isn't a coord command: coord does only a machine's system work. Agents: use your bus tool, send(type, body) (its types were listed at your start; send type "catalog" lists them again). The user: Coordinator in Herdr.\n\n${USAGE}`;

// One run of coord: its command and arguments. `hub`: the hub's server (or a process it started) running it, so any
// command; else only system work.
export async function main(argv, { hub = false } = {}) {
  const [command, ...args] = argv;
  if (!hub && !system(argv)) fail(command ? NOT_HERE(argv.slice(0, 2).join(" ")) : USAGE, command ? 2 : 0);
  const name = [`${command} ${args[0]}`, command].find((n) => Object.hasOwn(COMMANDS, n ?? ""));
  if (!name) fail(USAGE, command ? 2 : 0);
  await (await COMMANDS[name]()).default[name](args, command);
}

// A command the hub's server answers itself: { code, stdout, stderr }. `as`: the slot an agent's request runs as;
// `methods`: the server's own, called directly.
export async function runHere(argv, { input, as = null, methods }) {
  let stdout = "";
  let stderr = "";
  const run = { out: (t) => (stdout += t), err: (t) => (stderr += t), input: () => input ?? "", as: () => as, methods, argv };
  try {
    await context.run(run, () => main(argv, { hub: true }));
    return { code: 0, stdout, stderr };
  } catch (e) {
    if (e instanceof Exit) return { code: e.exitCode, stdout, stderr };
    logError(e, `coord ${argv.slice(0, 2).join(" ")}`);
    return { code: 1, stdout, stderr: `${stderr}${e?.message ?? e}\n` };
  }
}

// Runs as a process: coord itself (system work only), or the hub's own (hub-run.js, any command).
export async function runProcess(argv, options) {
  PROCESS.argv = argv;
  const crash = (e) => {
    logError(e, source());
    process.stderr.write(`${e?.stack ?? e}\n`);
    process.exit(1);
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
  // A reader gone (the hub's server that started this one exited, moving to a new version) leaves no one to answer:
  // the command's work goes on, its output unread.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", (e) => { if (e.code !== "EPIPE") crash(e); });
  try {
    await main(argv, options);
  } catch (e) {
    if (e instanceof Exit) process.exit(e.exitCode);
    crash(e);
  }
}

// Run as a command.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await runProcess(process.argv.slice(2));
