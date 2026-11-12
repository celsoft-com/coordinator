// An agent's start in its slot, on the hub: the brief and its profiles' agent_started handlers as its system
// prompt, a plugin of the skills its profiles give it, its profiles' setup as Claude's flags, its slot's kept
// stage shown again, and the messages kept for its slot as its first prompt. Run by Node, never loaded by the mod.

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { brief, slotName } from "./shared.js";
import { leadBrief } from "./issues.js";
import { forRepo, combine, buildPlugin, setupFlags, keepReminders } from "./profiles.js";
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

// Claude's arguments for an agent in `slot` (from cwd), resuming or not, with `first` as its first prompt.
export function launchArgs({ slot, cwd, state, resume = false, first = "" }) {
  const name = slotName(slot.repo, slot.track);
  const { checkout, base } = repoOf(cwd);
  const given = combine(forRepo(slot.repo, checkout, base));
  const prompt = [brief(slot.repo, slot.track), leadBrief(slot.track, slot.repo), ...(given.handlers.agent_started ?? [])].filter(Boolean).join("\n\n");
  const dir = join(state, "launch", slot.repo, slot.track);
  keepReminders(dir, given.reminders);
  const hooks = given.reminders.length ? { UserPromptSubmit: [{ hooks: [{ type: "command", command: `"${process.execPath}" "${fileURLToPath(new URL("./coord.js", import.meta.url))}" remind` }] }] } : null;
  const { plugin, missing } = buildPlugin(given.skills, join(dir, "plugin"), hooks);
  const args = [
    ...(resume ? ["--continue"] : []),
    "--append-system-prompt", prompt,
    ...setupFlags(given.agent),
    ...(plugin ? ["--plugin-dir", plugin] : []),
    "--name", name,
    ...(first ? [first] : []),
  ];
  return { args, missing };
}

// Runs Claude for the slot in this terminal until it ends; a resume with nothing to continue starts fresh.
export function launch(opts) {
  const run = (resume) => spawnSync("claude", launchArgs({ ...opts, resume }).args, { stdio: "inherit", cwd: opts.cwd });
  let r = run(opts.resume);
  if (opts.resume && r.status !== 0) r = run(false);
  return r.status ?? 1;
}
