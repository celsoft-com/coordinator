// What a hub needs, checked on the machine: Node for coord, git for worktrees,
// Claude Code for agents (as Herdr's knownAgents sees it, so the two agree), herdr-core's hc, gh (logged in) for landing by PR,
// (Folders, and repos, are made when they're needed.) Each problem comes with what to do about
// it, for that machine's OS. Nothing is installed for the user.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, shared, setShared, openOverlay, props, knownAgents, notify, settings as appSettings } from "herdr";
import { connectGitHub } from "./github.js";
import { sh, forgetPath } from "./machine.js";
import { hubOf } from "./settings.js";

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
if command -v gh >/dev/null 2>&1; then
  if gh auth status --hostname github.com >/dev/null 2>&1; then printf 'gh\\tok\\n'; printf 'gh_user\\t%s\\n' "$(gh auth status --hostname github.com 2>&1 | sed -n 's/.*account \\([^ ]*\\).*/\\1/p' | head -n 1)"; else printf 'gh\\tnologin\\n'; fi
else printf 'gh\\t\\n'; fi`;

// Homebrew's installer, then its shellenv so brew works in the same shell (it isn't on PATH yet on Apple silicon).
const BREW_INSTALL = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" && eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"';

// [{ id, level: "error" | "warn", say, fix, cmd? }] for the machine, empty when it's ready: what's wrong,
// what to do, and the exact command to run there when there is one.
export async function checkMachine(machine, development) {
  // Claude as Herdr sees it: installed when its + menu would start it there, asked of the same shell.
  const claude = knownAgents({ on: machine }).then((list) => list.find((a) => a.key === "claude")?.installed ?? null, () => null);
  const r = await sh(machine, CHECK, [development]);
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
    out.push({ id: "gh", level: "warn", say: "GitHub's gh isn't installed. Coordinator connects to GitHub through it, to clone private repos, push agents' branches and open pull requests.", ...(() => { const p = pkg({ brew: "gh", apt: "gh", dnf: "gh", pacman: "github-cli", zypper: "gh", apk: "github-cli" }); return { fix: p.cmd ? `${p.fix.replace(/:$/, "")}, then connect GitHub here:` : "Install it (cli.github.com), then connect GitHub here.", cmd: p.cmd, action: "github" }; })() });
  else if (v.gh === "nologin")
    out.push({ id: "gh", level: "warn", say: "GitHub isn't connected on this hub yet. Agents need it to push their work and open pull requests, and private repos need it to clone.", fix: "Connect it: you enter a code on GitHub's site from any device; the sign-in stays in gh on that machine.", cmd: null, action: "github" });
  out.github = v.gh === "ok" ? v.gh_user || "connected" : null;
  return out;
}

// The GitHub account a hub is connected as, from its latest check (null: not connected, or not checked).
export const githubOf = (machine) => checksOf(machine)?.github ?? null;

// A shell on the machine, in a space of its own, to run what a check says.
export function openShell(machine) {
  run("space.new", { machine: machine ?? "" });
}

// The latest check of each hub, by machine ("" is this computer), in shared state so every copy sees it.
const CHECKS = "coordinator.checks";
const key = (machine) => machine ?? "";

export function checksOf(machine) {
  return (shared(CHECKS) ?? {})[key(machine)] ?? null;
}

export async function recheck(machine, development) {
  forgetPath(machine);
  let problems;
  try {
    problems = await checkMachine(machine, development);
  } catch (e) {
    problems = [{ id: "reach", level: "error", say: `Couldn't check it: ${e?.message ?? e}`, fix: "Check it's connected in Herdr's Settings, Machines." }];
  }
  setShared(CHECKS, { ...(shared(CHECKS) ?? {}), [key(machine)]: { problems: [...problems], github: problems.github ?? null, at: Date.now() } });
  return problems;
}

// Refuses work on a hub that isn't ready, saying what it lacks.
export function ready(machine) {
  const errors = (checksOf(machine)?.problems ?? []).filter((p) => p.level === "error");
  if (errors.length) throw new Error(`${machine ?? "This computer"} isn't ready: ${errors.map((p) => p.say).join(" ")} Its heading in Coordinator says what to do.`);
}

export const openCheck = (machine) => openOverlay({ mod: "coordinator", kind: "dialog", width: 600, height: 0.8, props: { dialog: "check", hub: key(machine) } });

const busy = new Set();
// The command last copied, shown as Copied.
let copied = null;

// Checks a hub again from a click, redrawing the copy that asked.
export function checkAgain(machine, cx) {
  if (busy.has(key(machine))) return;
  busy.add(key(machine));
  cx.notify();
  cx.spawn(async (cx) => {
    await recheck(machine, hubOf(machine)?.development ?? "~/Development");
    busy.delete(key(machine));
    cx.notify();
  });
}

// What a hub lacks, each with what to do and the command to run there, then Open a shell there and Check again.
export function setupGuide(t, machine, { only } = {}) {
  const c = checksOf(machine);
  const problems = (c?.problems ?? []).filter((p) => !only || only(p));
  const id = key(machine) || "local";
  return v_flex().w_full().min_w(0).gap(6)
    .children(problems.map((p, i) => v_flex().id(`ck-${id}-${i}`).w_full().min_w(0).p(10).gap(5).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().w_full().min_w(0).gap(8).items_start()
        .child(div().mt(5).size(7).flex_none().rounded(4).bg(p.level === "error" ? t.blocked : t.idle ?? t.dim))
        .child(div().flex_1().min_w(0).text_size(12.5).line_height("18px").text_color(t.foreground).child(p.say)))
      .child(div().w_full().min_w(0).pl(15).text_size(12).line_height("17px").text_color(t.muted).child(p.fix))
      .when(Boolean(p.cmd), (el) => el.child(h_flex().ml(15).min_w(0).px(8).py(5).gap(8).items_start().rounded(6).bg(t.background).border_1().border_color(t.border)
        .child(div().flex_1().min_w(0).font_family(appSettings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.foreground).child(p.cmd ?? ""))
        // Copy, as Herdr's Spaces list copies a machine's login command.
        .child(div().id(`ck-copy-${id}-${i}`).flex_none().px(5).py(2).rounded(4).text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(p.cmd); copied = p.cmd; cx.notify(); })
          .child(copied === p.cmd ? "Copied" : "Copy"))))
      .when(p.action === "github", (el) => el.child(h_flex().pl(15).child(div().id(`ck-gh-${id}-${i}`).h(26).px(10).flex().items_center().rounded(7).cursor_pointer().text_size(12).font_medium()
        .bg(t.solid).text_color(t.solid_foreground).hover((s) => s.opacity(0.88))
        .on_click((_e, cx) => { connectGitHub(machine).catch((e) => notify({ title: "Couldn't connect GitHub", body: String(e?.message ?? e), level: "error" })); cx.notify(); })
        .child("Connect GitHub"))))))
    .child(h_flex().pt(2).gap(8).items_center()
      .child(div().id(`ck-shell-${id}`).h(26).px(10).flex().items_center().rounded(7).cursor_pointer().text_size(12).font_medium().bg(t.raised).text_color(t.foreground)
        .hover((s) => s.opacity(0.88)).on_click(() => openShell(machine)).child("Open a shell there"))
      .child(div().id(`ck-again-${id}`).h(26).px(10).flex().items_center().rounded(7).cursor_pointer().text_size(12).font_medium().bg(t.solid).text_color(t.solid_foreground)
        .hover((s) => s.opacity(0.88)).on_click((_e, cx) => checkAgain(machine, cx)).child(busy.has(key(machine)) ? "Checking…" : "Check again"))
      .child(div().flex_1())
      .when(Boolean(c), (el) => el.child(div().text_size(11).text_color(t.dim).child(`Checked ${new Date(c.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`))));
}

// What a hub lacks and how to fix each, as a dialog.
export class CheckDialog {
  constructor(_view, cx) {
    this.machine = props()?.hub || null;
    checkAgain(this.machine, cx);
  }

  render(t) {
    const c = checksOf(this.machine);
    const problems = c?.problems ?? [];
    return v_flex().size_full().min_w(0).p(18).gap(8).bg(t.popover).text_size(13)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child(`Setting up ${this.machine ?? "this computer"}`))
      .child(div().text_size(12).line_height("17px").text_color(t.dim).child(
        !c ? "Checking…" : problems.length === 0 ? "Everything a hub needs is there." : "Run each command in a shell there, then check again. Coordinator puts its own coord on the machine; these are the tools it needs."))
      .child(v_flex().id("ck-list").w_full().flex_1().min_h(0).overflow_y_scrollbar().child(setupGuide(t, this.machine)));
  }
}
