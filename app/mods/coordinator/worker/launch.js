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

// gh's writes: the commands refused whole, and the ones refused of a command whose reads an agent keeps, by every name
// gh has for each.
const GH_WHOLE = ["api", "release", "secret", "variable", "label", "gist", "ruleset", "auth", "ext", "alias", "codespace", "cs "];
const GH_WRITES = {
  pr: ["create", "new", "merge", "close", "reopen", "edit", "review", "comment", "ready", "lock", "unlock", "update-branch", "revert"],
  issue: ["create", "new", "close", "reopen", "edit", "comment", "delete", "transfer", "pin", "unpin", "lock", "unlock", "develop", "artifact create", "artifact edit", "artifact delete"],
  run: ["rerun", "cancel", "delete"],
  workflow: ["run", "enable", "disable"],
  repo: ["create", "new", "delete", "edit", "fork", "rename", "archive", "unarchive", "sync", "deploy-key", "autolink create", "autolink delete"],
  discussion: ["create", "edit", "comment"],
  project: ["close", "copy", "create", "delete", "edit", "field-create", "field-delete", "item-add", "item-archive", "item-create", "item-delete", "item-edit", "link", "unlink", "mark-template"],
  cache: ["delete"],
  config: ["set"],
  "ssh-key": ["add", "delete"],
  "gpg-key": ["add", "delete"],
  "agent-task": ["create"],
  "agent-tasks": ["create"],
  agent: ["create"],
  agents: ["create"],
  skill: ["publish"],
  skills: ["publish"],
  stack: ["push", "submit", "sync", "link", "merge"],
};

// The rules refusing them. Claude Code matches a rule against the command as written, and a last " *" takes the bare
// command (`gh pr merge`, which merges the branch's PR) only as the rule's one wildcard, so each ends in "*" with no
// space. Flags before the last word (`gh -R org/repo pr merge`) hide the rest from those, so they're refused whatever
// follows, reads too, which take their flags last; `gh --help` and `gh pr --help`, one flag alone, are left.
const GH_DENIES = [
  ...GH_WHOLE.map((c) => `Bash(*gh ${c}*)`),
  ...Object.entries(GH_WRITES).flatMap(([c, writes]) => [`Bash(gh ${c} -* *)`, ...writes.map((w) => `Bash(*gh ${c} ${w}*)`)]),
  "Bash(gh -* *)",
];

// Claude's arguments for an agent in `slot` (from cwd), resuming (true: its last conversation here; a session id:
// that one) or not, with `first` as its first prompt.
// An agent sees only what Coordinator gives it: no user-level settings, skills or
// plugins (--setting-sources project,local), its skills as a plugin per group its profiles pick, and settings of its
// own that keep commits and PRs unattributed. Its work reaches GitHub only through the bus (land, push, pr): git
// push and gh's writes are refused it, gh's reads (runs and their logs, checks, PRs, issues) left to it; a secrets
// file (anywhere, "//": a pattern without it covers only the agent's worktree), or the hub's store of secrets, is
// never read or written with its own tools (only a managed script the user approved runs with them, `script`). A deny
// stops honest mistakes, not a determined agent. Every send on the bus is allowed outright. A plan is only ever a
// document of its issue, so Claude's own ways to plan are off: its plan mode, and its built-in plan sidebar, whose note
// on a message naming a plan sends the plan to a file under ~/.claude/plans. Claude's docs don't say a built-in plugin
// can be turned off here; it's known only from real sessions (2.1.357). A question for the user is only ever a task of
// its Runbook, so Claude's own question prompt is off too: while one is open the hub's messages can't reach the agent,
// and its answer is lost with it.
const SETTINGS = {
  attribution: { commit: "", pr: "" },
  enabledPlugins: { "cc-plugin-plan@builtin": false },
  permissions: {
    allow: ["mcp__bus__send", "Read(~/.local/state/coordinator/script-output/**)"],
    deny: [
      "EnterPlanMode",
      "AskUserQuestion",
      ...["Read", "Edit"].flatMap((tool) => ["//**/.env", "//**/.env.*", "//**/*.secrets", "~/.local/state/coordinator/hub/secrets/**", "~/.local/state/coordinator/hub/held/**"].map((path) => `${tool}(${path})`)),
      ...["git push *", "git -* push*", "git subtree push*", "git lfs push*", "git submodule * push*"].map((c) => `Bash(${c})`),
      ...GH_DENIES,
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
      execFileSync(HC(), ["kill", opts.replaces], { stdio: "ignore" });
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
