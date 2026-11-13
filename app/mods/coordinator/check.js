// What a machine needs, checked there: Node for coord, git for worktrees,
// Claude Code for agents (as Herdr's knownAgents sees it, so the two agree), herdr-core's hc, gh (logged in) for landing by PR,
// (Folders, and repos, are made when they're needed.) Each problem comes with what to do about
// it, for that machine's OS. Nothing is installed for the user.

import { run, shared, setShared, knownAgents } from "herdr";
import { sh, forgetPath, machineKey } from "./machine.js";

const NODE_MIN = 18;

// One "name<TAB>value" line each, run in the user's shell (machine.js), so tools are found as they'd find them.
const CHECK = `dev="$1"; case "$dev" in "~") dev="$HOME";; "~/"*) dev="$HOME/\${dev#"~/"}";; esac
found() { command -v "$1" 2>/dev/null; }
ver() { command -v "$1" >/dev/null 2>&1 && "$@" 2>/dev/null | head -n 1; }
printf 'os\\t%s\\n' "$(uname -s)"
printf 'shell\\t%s\\n' "$(basename "\${SHELL:-sh}")"
printf 'brew\\t%s\\n' "$(command -v brew >/dev/null 2>&1 || [ -x /opt/homebrew/bin/brew ] || [ -x /usr/local/bin/brew ]; [ $? = 0 ] && echo yes)"
pm=; for m in apt-get dnf pacman zypper apk; do command -v $m >/dev/null 2>&1 && { pm=$m; break; }; done
printf 'pm\\t%s\\n' "$pm"
printf 'wsl\\t%s\\n' "$(grep -qi microsoft /proc/version 2>/dev/null && echo yes)"
printf 'home\\t%s\\n' "$HOME"
printf 'node\\t%s\\n' "$(ver node --version)"
printf 'git\\t%s\\n' "$(found git)"
printf 'claude\\t%s\\n' "$(found claude)"
# Installed where the shell can't see it: Claude's installer puts it in ~/.local/bin.
for c in "$HOME/.local/bin/claude" "$HOME/.claude/local/claude"; do [ -x "$c" ] && { printf 'claude_at\\t%s\\n' "$c"; break; }; done
printf 'hc\\t%s\\n' "$(found hc || { [ -x "$HOME/.local/bin/hc" ] && echo "$HOME/.local/bin/hc"; })"
printf 'trust\t%s\n' "$(node -e "$2" 2>/dev/null)"
if command -v gh >/dev/null 2>&1; then
  if gh auth status --hostname github.com >/dev/null 2>&1; then printf 'gh\\tok\\n'; printf 'gh_user\\t%s\\n' "$(gh auth status --hostname github.com 2>&1 | sed -n 's/.*account \\([^ ]*\\).*/\\1/p' | head -n 1)"; else printf 'gh\\tnologin\\n'; fi
else printf 'gh\\t\\n'; fi`;

// Claude asks before working in a folder it hasn't been told to trust, and trusting a folder trusts every
// folder in it: "yes" when Herdr's worktrees folder is trusted (it, or a folder it's in).
const WORKTREES = ".herdr/worktrees";
export const TRUSTED = `const h = require("os").homedir(); let p; try { p = require(h + "/.claude.json").projects || {}; } catch { p = {}; }
let d = h + "/${WORKTREES}"; let ok = false;
while (d.length > 1) { if (p[d]?.hasTrustDialogAccepted) ok = true; d = require("path").dirname(d); }
console.log(ok ? "yes" : "no");`;
// Marks Herdr's worktrees folder trusted in Claude's own settings, as answering its question there once would.
export const TRUST = `node -e 'const f = require("os").homedir() + "/.claude.json"; const fs = require("fs");
const j = JSON.parse(fs.readFileSync(f, "utf8")); const d = require("os").homedir() + "/${WORKTREES}";
j.projects ??= {}; j.projects[d] = { ...(j.projects[d] ?? {}), hasTrustDialogAccepted: true };
fs.writeFileSync(f + ".coord", JSON.stringify(j, null, 2)); fs.renameSync(f + ".coord", f);'`;

// Homebrew's installer, then its shellenv so brew works in the same shell (it isn't on PATH yet on Apple silicon).
const BREW_INSTALL = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" && eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"';

// [{ id, level: "error" | "warn", say, fix, cmd? }] for the machine, empty when it's ready: what's wrong,
// what to do, and the exact command to run there when there is one.
export async function checkMachine(machine, development) {
  // Claude as Herdr sees it: installed when its + menu would start it there, asked of the same shell.
  const claude = knownAgents({ on: machine }).then((list) => list.find((a) => a.key === "claude")?.installed ?? null, () => null);
  const r = await sh(machine, CHECK, [development, TRUSTED]);
  if (r.code !== 0)
    return [{ id: "reach", level: "error", say: `Coordinator couldn't run a check there (${r.stderr.trim() || `exit ${r.code}`}).`, fix: "Make sure the machine is connected in Herdr's Settings, Machines, then check again." }];
  const v = Object.fromEntries(r.stdout.split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("\t")), l.slice(l.indexOf("\t") + 1)]));
  const mac = v.os === "Darwin";
  const where = mac ? "macOS" : v.wsl ? "WSL" : "Linux";
  // The way to install a package there: Homebrew on macOS, else the Linux (or WSL) package manager found.
  const PM = { "apt-get": ["apt", "sudo apt-get install -y"], dnf: ["dnf", "sudo dnf install -y"], pacman: ["pacman", "sudo pacman -S --noconfirm"], zypper: ["zypper", "sudo zypper install -y"], apk: ["apk", "sudo apk add"] };
  // Homebrew is offered once, with the first thing that needs it; later commands assume it's there.
  let brew = Boolean(v.brew);
  const pkg = (names) => {
    if (mac && brew) return { fix: "Install it with Homebrew, in a shell there:", cmd: `brew install ${names.brew}` };
    if (mac) {
      brew = true;
      return { fix: "Install Homebrew, then it, in a shell there:", cmd: `${BREW_INSTALL} && brew install ${names.brew}` };
    }
    const pm = PM[v.pm];
    const name = names[v.pm === "apt-get" ? "apt" : v.pm] ?? names.linux;
    return pm && name ? { fix: `Install it with ${pm[0]}, in a shell there:`, cmd: `${pm[1]} ${name}` } : { fix: `Install it with this ${where} machine's package manager.`, cmd: null };
  };
  // Distros' Node is often too old; nvm installs a current one on Linux and WSL alike.
  const NVM = 'curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash && export NVM_DIR="$HOME/.nvm" && . "$NVM_DIR/nvm.sh" && nvm install 22';
  const node = (newer) => (mac ? pkg({ brew: "node" }) : { fix: `Install ${newer ? "a newer one" : "it"} with nvm, in a shell there (${where} packages are often too old):`, cmd: NVM });
  const out = [];
  const major = Number((v.node ?? "").replace(/^v/, "").split(".")[0]);
  if (!v.node)
    out.push({ id: "node", level: "error", say: `Node isn't installed. Coordinator runs a small Node program there (coord), so this comes first; it needs Node ${NODE_MIN} or newer.`, ...node() });
  else if (!(major >= NODE_MIN))
    out.push({ id: "node", level: "error", say: `Node ${v.node} is too old: coord needs ${NODE_MIN} or newer.`, ...(mac && v.brew ? { fix: "Update it with Homebrew, in a shell there:", cmd: "brew upgrade node" } : mac ? { fix: `Update it to ${NODE_MIN} or newer however it was installed (mise, nvm, the installer).`, cmd: null } : node(true)) });
  if (!v.git)
    out.push({ id: "git", level: "error", say: "git isn't installed; every agent works in a git worktree.", ...(mac ? { fix: "Install Apple's command line tools, in a shell there (a window asks to confirm):", cmd: "xcode-select --install" } : pkg({ linux: "git" })) });
  const rc = v.shell === "zsh" ? "~/.zshrc" : v.shell === "bash" ? (mac ? "~/.bash_profile" : "~/.bashrc") : v.shell === "fish" ? null : "~/.profile";
  const herdr = await claude;
  if (herdr !== null) v.claude = herdr ? "yes" : "";
  if (!v.claude && v.claude_at) {
    const dir = v.claude_at.replace(/\/claude$/, "").replace(v.home, "$HOME");
    out.push({ id: "claude", level: "error", say: `Claude Code is installed (${v.claude_at.replace(v.home, "~")}), but your shell there doesn't have its folder on PATH, so agents couldn't start it.`,
      ...(rc ? { fix: `Put its folder on your PATH in ${rc}, in a shell there, then open a new shell:`, cmd: `echo 'export PATH="${dir}:$PATH"' >> ${rc}` } : { fix: `Put its folder on your PATH, in a shell there, then open a new shell:`, cmd: `fish_add_path ${dir}` }) });
  } else if (!v.claude)
    out.push({ id: "claude", level: "error", say: "Claude Code isn't installed; every agent runs it.", fix: "Install it in a shell there, then open a new shell and run claude once to log in:", cmd: "curl -fsSL https://claude.ai/install.sh | bash" });
  if (!v.hc)
    out.push({ id: "hc", level: "error", say: "herdr-core isn't set up there; agents' terminals run in it, and Herdr installs it when it connects to a machine.", fix: "In Herdr's Settings, Machines, remove the machine and add it again.", cmd: null });
  if (!v.gh)
    out.push({ id: "gh", level: "warn", say: "GitHub's gh isn't installed. Coordinator connects to GitHub through it, to clone private repos, push agents' branches and open pull requests.", ...(() => { const p = pkg({ brew: "gh", apt: "gh", dnf: "gh", pacman: "github-cli", zypper: "gh", apk: "github-cli" }); return { fix: p.cmd ? `${p.fix.replace(/:$/, "")}; Coordinator then gives it your GitHub accounts by itself:` : "Install it (cli.github.com); Coordinator then gives it your GitHub accounts by itself.", cmd: p.cmd }; })() });
  else if (v.gh === "nologin")
    out.push({ id: "gh", level: "warn", say: "GitHub isn't signed in on this hub yet. Agents need it to push their work and open pull requests, and private repos need it to clone.", fix: "Sign in once in Settings, GitHub: every hub gets your accounts from there, by itself.", cmd: null, action: "github" });
  if (v.claude && v.trust === "no")
    out.push({ id: "trust", level: "warn", say: "Claude asks whether to trust each new worktree before its agent starts, so an agent started for you waits on that question until you answer it in its tab.", fix: `Trust the folder Herdr makes worktrees in (~/${WORKTREES}) once; Claude then trusts every worktree in it.`, cmd: null, action: "trust" });
  out.github = v.gh === "ok" ? v.gh_user || "connected" : null;
  return out;
}

// The GitHub account a hub is connected as, from its latest check (null: not connected, or not checked).
export const githubOf = (machine) => checksOf(machine)?.github ?? null;

// A shell on the machine, in a space of its own, to run what a check says.
export function openShell(machine) {
  run("space.new", { machine: machine ?? "" });
}

// The latest check of each machine checked, by machine ("" is this computer), in shared state so every copy sees it.
const CHECKS = "coordinator.checks";

export function checksOf(machine) {
  return (shared(CHECKS) ?? {})[machineKey(machine)] ?? null;
}

export async function recheck(machine, development) {
  forgetPath(machine);
  let problems;
  try {
    problems = await checkMachine(machine, development);
  } catch (e) {
    problems = [{ id: "reach", level: "error", say: `Couldn't check it: ${e?.message ?? e}`, fix: "Check it's connected in Herdr's Settings, Machines." }];
  }
  setShared(CHECKS, { ...(shared(CHECKS) ?? {}), [machineKey(machine)]: { problems: [...problems], github: problems.github ?? null, at: Date.now() } });
  return problems;
}

// Refuses work on a hub that isn't ready, saying what it lacks; one never checked is checked first.
export async function ready(machine, development) {
  if (!checksOf(machine)) await recheck(machine, development);
  const errors = (checksOf(machine)?.problems ?? []).filter((p) => p.level === "error");
  if (errors.length) throw new Error(`${machine ?? "This computer"} isn't ready: ${errors.map((p) => p.say).join(" ")} Its heading in Coordinator says what to do.`);
}

// Herdr's worktrees folder trusted in Claude's settings on the machine (the user's click is the answer).
export const trustWorktrees = (machine) => sh(machine, TRUST);
