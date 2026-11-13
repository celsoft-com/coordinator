// An agent's start in its slot, on the slot's machine, from the launch file the hub prepared there: the brief and
// its profiles' agent_started handlers as its system prompt, a plugin per skill group its profiles pick, its
// profiles' setup as Claude's flags, Coordinator's MCP server (the Port) beside the user's own, and the messages
// kept for its slot as its first prompt. Run by Node, never loaded by the mod.

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { brief, slotName, COORD_HOME } from "./shared.js";
import { leadBrief } from "./issues.js";
import { seed, give } from "./secrets.js";
import { apply } from "./accounts.js";
import { forRepo, combine, buildPlugins, setupFlags, keepReminders } from "./profiles.js";
import { effective } from "./repo-settings.js";
import { launchFile } from "./start.js";
import { fileURLToPath } from "node:url";

// The repo's main checkout and default branch, from the worktree.
function repoOf(cwd) {
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8" }).trim();
  const checkout = dirname(common);
  let base = "main";
  try {
    base = execFileSync("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd: checkout, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().replace(/^origin\//, "");
  } catch {}
  return { checkout, base };
}

// What an agent in the slot is told at its start: the brief, its issue's lead (as the hub handed it over, else read
// here on the hub), its profiles' agent_started handlers.
const startPrompt = (slot, given, lead = leadBrief(slot.track, slot.repo)) => [brief(slot.repo, slot.track), lead, ...(given.handlers.agent_started ?? [])].filter(Boolean).join("\n\n");

// What a Claude started in a slot outside Coordinator is told to take it on: what an agent's start says, and that
// its bus tool (and its profiles' skills and setup) come only with a start from Coordinator.
export function adoption(slot, cwd) {
  const { checkout, base } = repoOf(cwd);
  const given = combine(forRepo(slot.repo, checkout, base));
  return `Coordinator is taking you on as this slot's agent. ${startPrompt(slot, given)}\n\nYou were started outside Coordinator, so you don't have its bus tool yet: it comes when the user starts this slot's agent from Coordinator (Resume). Until then, tell the user here what you'd send on the bus.`;
}

// Claude's arguments for an agent in `slot` (from cwd), resuming or not, with `first` as its first prompt.
// An agent sees only what Coordinator gives it, as the old coordinator's did: no user-level settings, skills or
// plugins (--setting-sources project,local), its skills as a plugin per group its profiles pick, and settings of its
// own that keep commits and PRs unattributed.
const SETTINGS = { attribution: { commit: "", pr: "" } };

// `handed`: the slot's launch file from the hub (start.js), with what only the hub knows; without it, read here.
export function launchArgs({ slot, cwd, state, resume = false, first = "", handed = null }) {
  const name = slotName(slot.repo, slot.track);
  const { checkout, base } = repoOf(cwd);
  let defaults = true;
  try {
    defaults = (handed ? effective(slot.repo, checkout, base, handed.settings ?? {}) : effective(slot.repo, checkout, base)).defaults;
  } catch {}
  const given = combine(forRepo(slot.repo, checkout, base, handed ? { mine: handed.mine ?? [], full: handed.full } : {}), { defaults });
  const prompt = handed ? startPrompt(slot, given, handed.lead ?? "") : startPrompt(slot, given);
  const dir = join(state, "launch", slot.repo, slot.track);
  keepReminders(dir, given.reminders);
  const hooks = given.reminders.length ? { UserPromptSubmit: [{ hooks: [{ type: "command", command: `"${process.execPath}" "${fileURLToPath(new URL("./coord.js", import.meta.url))}" remind` }] }] } : null;
  const { plugins, missing } = buildPlugins(given.skills, join(dir, "plugins"), hooks);
  const settings = join(dir, "settings.json");
  writeFileSync(settings, `${JSON.stringify(SETTINGS, null, 2)}\n`);
  // Coordinator's one MCP server, the Port (port.js), reading the hub's address and its token from its launch file,
  // beside the user's own MCP servers; with no launch file (an agent started on the hub before the bus), none.
  const mcp = join(dir, "mcp.json");
  writeFileSync(mcp, `${JSON.stringify({ mcpServers: handed ? { bus: { command: process.execPath, args: [fileURLToPath(new URL("./port.js", import.meta.url)), launchFile(state, slot.repo, slot.track)] } } : {} }, null, 2)}\n`);
  const args = [
    ...(resume ? ["--continue"] : []),
    "--setting-sources", "project,local",
    "--settings", settings,
    "--mcp-config", mcp,
    "--append-system-prompt", prompt,
    ...setupFlags(given.agent),
    ...plugins.flatMap((p) => ["--plugin-dir", p]),
    "--name", name,
    ...(first ? [first] : []),
  ];
  return { args, missing };
}

// Runs Claude for the slot in this terminal until it ends; a resume with nothing to continue starts fresh.
export function launch(opts) {
  const { checkout } = repoOf(opts.cwd);
  if (opts.handed?.secrets) give(opts.cwd, opts.handed.secrets);
  else seed(opts.cwd, checkout);
  // Its org's GitHub identity where the repo lacks it: <development>/repos/<org>/<repo>.
  try {
    apply(checkout, dirname(dirname(dirname(checkout))));
  } catch {}
  const run = (resume) => spawnSync("claude", launchArgs({ ...opts, resume }).args, { stdio: "inherit", cwd: opts.cwd });
  let r = run(opts.resume);
  if (opts.resume && r.status !== 0) r = run(false);
  return r.status ?? 1;
}
