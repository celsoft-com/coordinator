// An agent's start in its slot, on the slot's machine, from the launch file the hub prepared there: the brief and
// its profiles' agent_started handlers as its system prompt, a plugin per skill group its profiles pick, its
// profiles' setup as Claude's flags, Coordinator's MCP server (the Port) beside the user's own, and the messages
// kept for its slot as its first prompt; or a Claude taken on, carrying on its own session the same way. Run by Node, never loaded by the mod.

import { spawnSync } from "node:child_process";
import { delimiter, dirname, join } from "node:path";
import { accessSync, constants, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { HC } from "./hc.js";
import { execFileSync } from "node:child_process";
import { brief, slotName } from "../shared/shared.js";
import { leadBrief } from "./groups.js";
import { apply } from "./accounts.js";
import { forRepo, combine, buildPlugins, setupFlags } from "./profiles.js";
import { effective } from "./repo-settings.js";
import { launchFile } from "./start.js";
import { ROOT, versionFile } from "./install-code.js";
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

// What an agent in the slot is told at its start: the brief (in the group it works in, as the hub handed it over, naming
// the version of the coord writing it),
// its group's lead (as the hub handed it over, else read here on the hub), its repo's tenets (as the hub handed them
// over), its profiles' agent_started handlers.
const startPrompt = (slot, given, lead = leadBrief(slot.group, slot.repo), shown = slot.group, tenets = "") => [brief(slot.repo, slot.group, shown, versionFile(ROOT)?.version), lead, tenets, ...(given.handlers.agent_started ?? [])].filter(Boolean).join("\n\n");

// Claude's own record of its running sessions: { pid, sessionId } per process.
const SESSIONS = () => join(homedir(), ".claude", "sessions");
const running = () => {
  try {
    return readdirSync(SESSIONS()).filter((f) => /^\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(SESSIONS(), f), "utf8"))).filter((r) => {
      try {
        process.kill(r.pid, 0);
        return true;
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
};

// The Claude session whose process runs under process `root` (a terminal's), or null.
export function sessionIn(root) {
  const parent = new Map(execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number)));
  const under = (pid) => {
    for (let p = pid, n = 0; p && n < 64; p = parent.get(p), n++) if (p === root) return true;
    return false;
  };
  return running().find((r) => under(r.pid))?.sessionId ?? null;
}

// Waits (up to `seconds`) until no process here runs Claude session `id`, as when a taken-on Claude's old tab closes.
function whenFree(id, seconds = 20) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let n = 0; n < seconds * 4 && running().some((r) => r.sessionId === id); n++) Atomics.wait(wait, 0, 0, 250);
}

// Claude's arguments for an agent in `slot` (from cwd), resuming (true: its last conversation here; a session id:
// that one) or not, with `first` as its first prompt.
// An agent sees only what Coordinator gives it, as the old coordinator's did: no user-level settings, skills or
// plugins (--setting-sources project,local), its skills as a plugin per group its profiles pick, and settings of its
// own that keep commits and PRs unattributed. Its work reaches GitHub only through the bus (land, push, pr): git
// push and gh's writes are refused it, gh's reads (runs and their logs, checks, PRs, issues) left to it; a secrets
// file, or the hub's store of Repo Secrets, is never read or written with its own tools (only a managed script the user
// approved runs with them, `script`). A deny stops honest mistakes, not a determined agent. Every send on the bus is allowed
// outright. A plan is only ever a document of its issue, so Claude's own ways to plan are off: its plan mode, and its
// built-in plan sidebar, whose note on a message naming a plan sends the plan to a file under ~/.claude/plans. Claude's
// docs don't say a built-in plugin can be turned off here; it's known only from real sessions (2.1.357). A question for the
// user is only ever a task of its Runbook, so Claude's own question prompt is off too: while one is open the hub's
// messages can't reach the agent, and its answer is lost with it.
const SETTINGS = {
  attribution: { commit: "", pr: "" },
  enabledPlugins: { "cc-plugin-plan@builtin": false },
  permissions: {
    allow: ["mcp__bus__send", "Read(~/.local/state/coordinator/script-output/**)"],
    deny: [
      "EnterPlanMode",
      "AskUserQuestion",
      "Read(**/.env)",
      "Read(**/.env.*)",
      "Read(**/*.secrets)",
      "Edit(**/.env)",
      "Edit(**/.env.*)",
      "Edit(**/*.secrets)",
      "Read(~/.local/state/coordinator/hub/secrets/**)",
      "Edit(~/.local/state/coordinator/hub/secrets/**)",
      "Bash(git push *)",
      "Bash(git * push *)",
      "Bash(*gh api *)",
      "Bash(*gh pr create *)",
      "Bash(*gh pr merge *)",
      "Bash(*gh pr close *)",
      "Bash(*gh pr reopen *)",
      "Bash(*gh pr edit *)",
      "Bash(*gh pr review *)",
      "Bash(*gh pr comment *)",
      "Bash(*gh pr ready *)",
      "Bash(*gh pr lock *)",
      "Bash(*gh pr unlock *)",
      "Bash(*gh pr update-branch *)",
      "Bash(*gh pr revert *)",
      "Bash(*gh issue create *)",
      "Bash(*gh issue close *)",
      "Bash(*gh issue reopen *)",
      "Bash(*gh issue edit *)",
      "Bash(*gh issue comment *)",
      "Bash(*gh issue delete *)",
      "Bash(*gh issue transfer *)",
      "Bash(*gh issue pin *)",
      "Bash(*gh issue unpin *)",
      "Bash(*gh issue lock *)",
      "Bash(*gh issue unlock *)",
      "Bash(*gh issue develop *)",
      "Bash(*gh run rerun *)",
      "Bash(*gh run cancel *)",
      "Bash(*gh run delete *)",
      "Bash(*gh workflow run *)",
      "Bash(*gh workflow enable *)",
      "Bash(*gh workflow disable *)",
      "Bash(*gh repo create *)",
      "Bash(*gh repo delete *)",
      "Bash(*gh repo edit *)",
      "Bash(*gh repo fork *)",
      "Bash(*gh repo rename *)",
      "Bash(*gh repo archive *)",
      "Bash(*gh repo unarchive *)",
      "Bash(*gh repo sync *)",
      "Bash(*gh repo deploy-key *)",
      "Bash(*gh release *)",
      "Bash(*gh secret *)",
      "Bash(*gh variable *)",
      "Bash(*gh label *)",
      "Bash(*gh gist *)",
      "Bash(*gh ruleset *)",
      "Bash(*gh cache delete *)",
      "Bash(*gh auth *)",
      "Bash(*gh extension *)",
      "Bash(*gh alias *)",
      "Bash(*gh config set *)",
      "Bash(*gh stack push*)",
      "Bash(*gh stack submit*)",
      "Bash(*gh stack sync*)",
      "Bash(*gh stack link*)",
      "Bash(*gh stack merge*)",
    ],
  },
};

// `handed`: the slot's launch file from the hub (start.js), with what only the hub knows; without it, read here.
export function launchArgs({ slot, cwd, state, resume = false, first = "", handed = null }) {
  const name = slotName(slot.repo, slot.group);
  const { checkout, base } = repoOf(cwd);
  let defaults = true;
  try {
    defaults = (handed ? effective(slot.repo, checkout, base, handed.settings ?? {}) : effective(slot.repo, checkout, base)).defaults;
  } catch {}
  const given = combine(forRepo(slot.repo, checkout, base, handed ? { mine: handed.mine ?? [], full: handed.full } : {}), { defaults });
  const prompt = handed ? startPrompt(slot, given, handed.lead ?? "", handed.group ?? slot.group, handed.tenets ?? "") : startPrompt(slot, given);
  const dir = join(state, "launch", slot.repo, slot.group);
  const { plugins, missing } = buildPlugins(given.skills, join(dir, "plugins"));
  const settings = join(dir, "settings.json");
  writeFileSync(settings, `${JSON.stringify(SETTINGS, null, 2)}\n`);
  // Coordinator's one MCP server, the Port (port.js), reading the hub's address and its token from its launch file,
  // beside the user's own MCP servers; with no launch file (an agent started on the hub before the bus), none.
  const mcp = join(dir, "mcp.json");
  writeFileSync(mcp, `${JSON.stringify({ mcpServers: handed ? { bus: { command: process.execPath, args: [fileURLToPath(new URL("./port.js", import.meta.url)), launchFile(state, slot.repo, slot.group)] } } : {} }, null, 2)}\n`);
  const args = [
    ...(typeof resume === "string" ? ["--resume", resume] : resume ? ["--continue"] : []),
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

// Whether `claude` is on this terminal's PATH, as spawnSync finds it.
const claudeHere = () =>
  (process.env.PATH ?? "").split(delimiter).filter(Boolean).some((d) => {
    try {
      accessSync(join(d, "claude"), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });

// Runs Claude for the slot in this terminal until it ends; a resume with nothing to continue starts fresh. A session
// taken on from terminal `replaces` ends that terminal only once Claude can run here, so a start that can't leaves it.
export function launch(opts) {
  if (!claudeHere()) return cantRun({ code: "ENOENT" });
  const { checkout } = repoOf(opts.cwd);
  // Its org's GitHub identity where the repo lacks it: <development>/repos/<org>/<repo>.
  try {
    apply(checkout, dirname(dirname(dirname(checkout))));
  } catch {}
  if (opts.replaces) {
    try {
      execFileSync(HC, ["kill", opts.replaces], { stdio: "ignore" });
    } catch {}
  }
  if (typeof opts.resume === "string") whenFree(opts.resume);
  // Starting afresh, it's given its issue first; carrying its conversation on, only what's new.
  const fresh = [opts.handed?.work, opts.first].filter(Boolean).join("\n\n");
  const run = (resume) => spawnSync("claude", launchArgs({ ...opts, resume, first: resume ? opts.first : fresh }).args, { stdio: "inherit", cwd: opts.cwd });
  let r = run(opts.resume);
  if (r.error) return cantRun(r.error);
  if (opts.resume && r.status !== 0) r = run(false);
  if (r.error) return cantRun(r.error);
  return r.status ?? 1;
}

// Claude couldn't be run at all: said on the terminal's screen, where the hub reads why its start failed.
function cantRun(error) {
  console.error(error.code === "ENOENT" ? "Couldn't run claude: it isn't on PATH here." : `Couldn't run claude: ${error.message}`);
  return 127;
}
