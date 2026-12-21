// The setup check: what a machine needs, read there by one script (CHECK, one "name<TAB>value" line each, run in the
// user's own shell so tools are found as they'd find them), and what it lacks made into problems, each with what to
// do about it for that machine's OS. Nothing is installed but on the user's click (Node's Install). Pure: the hub,
// each machine and the mod's bootstrap.js share it.

const NODE_MIN = 18;

// One "name<TAB>value" line each, run in the user's shell (machine.js), so tools are found as they'd find them.
export const CHECK = `dev="$1"; case "$dev" in "~") dev="$HOME";; "~/"*) dev="$HOME/\${dev#"~/"}";; esac
found() { command -v "$1" 2>/dev/null; }
ver() { command -v "$1" >/dev/null 2>&1 && "$@" 2>/dev/null | head -n 1; }
printf 'os\\t%s\\n' "$(uname -s)"
printf 'shell\\t%s\\n' "$(basename "\${SHELL:-sh}")"
printf 'brew\\t%s\\n' "$(command -v brew >/dev/null 2>&1 || [ -x /opt/homebrew/bin/brew ] || [ -x /usr/local/bin/brew ]; [ $? = 0 ] && echo yes)"
pm=; for m in apt-get dnf pacman zypper apk; do command -v $m >/dev/null 2>&1 && { pm=$m; break; }; done
printf 'pm\\t%s\\n' "$pm"
printf 'wsl\\t%s\\n' "$(grep -qi microsoft /proc/version 2>/dev/null && echo yes)"
printf 'home\\t%s\\n' "$HOME"
# Only the uid once the macOS login herdr-core runs in has ended.
printf 'login\\t%s\\n' "$(id -un 2>/dev/null)"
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
export const WORKTREES = ".herdr/worktrees";
export const TRUSTED = `const h = require("os").homedir(); let p; try { p = require(h + "/.claude.json").projects || {}; } catch { p = {}; }
let d = h + "/${WORKTREES}"; let ok = false;
while (d.length > 1) { if (p[d]?.hasTrustDialogAccepted) ok = true; d = require("path").dirname(d); }
console.log(ok ? "yes" : "no");`;
// Homebrew's installer, then its shellenv so brew works in the same shell (it isn't on PATH yet on Apple silicon).
const BREW_INSTALL = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" && eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"';

// The values CHECK printed, by name.
export const valuesOf = (stdout) => Object.fromEntries(stdout.split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("\t")), l.slice(l.indexOf("\t") + 1)]));

// [{ id, level: "error" | "warn", say, fix, cmd?, action? }] from what CHECK found (`v`), empty when the machine is
// ready: what's wrong, what to do, and the exact command to run there when there is one. `.github`: the GitHub
// account it's signed in as, or null.
export function problemsOf(v) {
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
  // A Node fix with a command to run: the hub runs it there on the user's click (work.js installNode).
  if (out[0]?.cmd) out[0].action = "install";
  if (!v.git)
    out.push({ id: "git", level: "error", say: "git isn't installed; every agent works in a git worktree.", ...(mac ? { fix: "Install Apple's command line tools, in a shell there (a window asks to confirm):", cmd: "xcode-select --install" } : pkg({ linux: "git" })) });
  const rc = v.shell === "zsh" ? "~/.zshrc" : v.shell === "bash" ? (mac ? "~/.bash_profile" : "~/.bashrc") : v.shell === "fish" ? null : "~/.profile";
  if (!v.claude && v.claude_at) {
    const dir = v.claude_at.replace(/\/claude$/, "").replace(v.home, "$HOME");
    out.push({ id: "claude", level: "error", say: `Claude Code is installed (${v.claude_at.replace(v.home, "~")}), but your shell there doesn't have its folder on PATH, so agents couldn't start it.`,
      ...(rc ? { fix: `Put its folder on your PATH in ${rc}, in a shell there, then open a new shell:`, cmd: `echo 'export PATH="${dir}:$PATH"' >> ${rc}` } : { fix: `Put its folder on your PATH, in a shell there, then open a new shell:`, cmd: `fish_add_path ${dir}` }) });
  } else if (!v.claude)
    out.push({ id: "claude", level: "error", say: "Claude Code isn't installed; every agent runs it.", fix: "Install it in a shell there, then open a new shell and run claude once to log in:", cmd: "curl -fsSL https://claude.ai/install.sh | bash" });
  if (!v.hc)
    out.push({ id: "hc", level: "error", say: "herdr-core isn't set up there; agents' terminals run in it, and Herdr installs it when it connects to a machine.", fix: "In Herdr's Settings, Machines, remove the machine and add it again.", cmd: null });
  if (/^\d+$/.test(v.login ?? ""))
    out.push({ id: "login", level: "error", say: "herdr-core there runs in a macOS login that has ended, so what it starts can't look up your user or reach the keychain.", fix: "The hub restarts it from its SSH login by itself and carries its agents onto the new login; on the hub's own computer, log in there and open Herdr.", cmd: null });
  if (!v.gh)
    out.push({ id: "gh", level: "warn", say: "GitHub's gh isn't installed. Coordinator connects to GitHub through it, to clone private repos, push agents' branches and open pull requests.", ...(() => { const p = pkg({ brew: "gh", apt: "gh", dnf: "gh", pacman: "github-cli", zypper: "gh", apk: "github-cli" }); return { fix: p.cmd ? `${p.fix.replace(/:$/, "")}; Coordinator then gives it your GitHub accounts by itself:` : "Install it (cli.github.com); Coordinator then gives it your GitHub accounts by itself.", cmd: p.cmd }; })() });
  else if (v.gh === "nologin")
    out.push({ id: "gh", level: "warn", say: "GitHub isn't signed in on this hub yet. Agents need it to push their work and open pull requests, and private repos need it to clone.", fix: "Sign in once in Settings, GitHub: every hub gets your accounts from there, by itself.", cmd: null, action: "github" });
  if (v.claude && v.trust === "no")
    out.push({ id: "trust", level: "warn", say: "Claude asks whether to trust each new worktree before its agent starts, so an agent started for you waits on that question until you answer it in its tab.", fix: `Trust the folder Herdr makes worktrees in (~/${WORKTREES}) once; Claude then trusts every worktree in it.`, cmd: null, action: "trust" });
  out.github = v.gh === "ok" ? v.gh_user || "connected" : null;
  return out;
}

// Problems as kept: a plain list, and the GitHub account beside it.
export const checkOf = (problems, at) => ({ problems: [...problems], github: problems.github ?? null, at });
