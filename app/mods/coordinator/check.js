// What a hub needs, checked on the machine: Node for coord, git for worktrees,
// Claude Code for agents, herdr-core's hc, gh (logged in) for landing by PR,
// and repos in its development folder. Each problem comes with what to do about
// it, for that machine's OS. Nothing is installed for the user.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, run, shared, setShared, openOverlay, props } from "herdr";
import { hubOf } from "./settings.js";

const NODE_MIN = 18;

// One "name<TAB>value" line each. PATH as coord gets it: the login shell's when node isn't on it.
const CHECK = `dev="$1"; case "$dev" in "~") dev="$HOME";; "~/"*) dev="$HOME/\${dev#"~/"}";; esac
if ! command -v node >/dev/null 2>&1; then
  p=$("\${SHELL:-/bin/sh}" -lic 'printf "\\n%s" "$PATH"' 2>/dev/null </dev/null | tail -n 1)
  [ -n "$p" ] && PATH="$p:$PATH"
fi
PATH="$PATH:$HOME/.local/bin"
first() { command -v "$1" >/dev/null 2>&1 && "$@" 2>/dev/null | head -n 1; }
printf 'os\\t%s\\n' "$(uname -s)"
printf 'home\\t%s\\n' "$HOME"
printf 'node\\t%s\\n' "$(first node --version)"
printf 'git\\t%s\\n' "$(first git --version)"
printf 'claude\\t%s\\n' "$(first claude --version)"
printf 'hc\\t%s\\n' "$(command -v hc >/dev/null 2>&1 && echo yes)"
if command -v gh >/dev/null 2>&1; then
  if gh auth status >/dev/null 2>&1; then printf 'gh\\tok\\n'; else printf 'gh\\tnologin\\n'; fi
else printf 'gh\\t\\n'; fi
printf 'dev\\t%s\\n' "$dev"
if [ -d "$dev/repos" ]; then printf 'repos\\t%s\\n' "$(ls -d "$dev"/repos/*/*/.git 2>/dev/null | wc -l | tr -d ' ')"; else printf 'repos\\tnone\\n'; fi`;

function install(os, mac, linux) {
  return os === "Darwin" ? mac : linux;
}

// [{ id, level: "error" | "warn", say, fix }] for the machine; empty when it's ready.
export async function checkMachine(machine, development) {
  const r = await exec("sh", ["-c", CHECK, "sh", development], { on: machine, timeout: 30000 });
  if (r.code !== 0) return [{ id: "reach", level: "error", say: `Couldn't check it: ${r.stderr.trim() || `exit ${r.code}`}`, fix: "Check it's connected in Herdr's Settings, Machines." }];
  const v = Object.fromEntries(r.stdout.split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("\t")), l.slice(l.indexOf("\t") + 1)]));
  const os = v.os;
  const out = [];
  const major = Number((v.node ?? "").replace(/^v/, "").split(".")[0]);
  if (!v.node)
    out.push({ id: "node", level: "error", say: "No Node: coord and its server run on Node.", fix: install(os, `Install Node ${NODE_MIN} or newer: brew install node (or mise, nvm).`, `Install Node ${NODE_MIN} or newer with your package manager, mise or nvm (nodejs.org).`) });
  else if (!(major >= NODE_MIN))
    out.push({ id: "node", level: "error", say: `Node ${v.node} is too old: coord needs ${NODE_MIN} or newer.`, fix: install(os, "Update it: brew upgrade node (or mise, nvm).", "Update it with your package manager, mise or nvm.") });
  if (!v.git) out.push({ id: "git", level: "error", say: "No git: slots are git worktrees.", fix: install(os, "Install the command line tools: xcode-select --install", "Install git with your package manager, such as sudo apt install git.") });
  if (!v.claude)
    out.push({ id: "claude", level: "error", say: "No Claude Code: every agent runs claude.", fix: "Install it (see docs.anthropic.com/claude-code), then run claude once there to log in." });
  if (!v.hc) out.push({ id: "hc", level: "error", say: "No herdr-core (hc): agents' terminals run in it.", fix: "Reconnect the machine in Herdr's Settings, Machines, which sets it up." });
  if (!v.gh) out.push({ id: "gh", level: "warn", say: "No gh: needed only for repos that land by PR.", fix: install(os, "brew install gh, then gh auth login", "Install gh (cli.github.com), then gh auth login") });
  else if (v.gh === "nologin") out.push({ id: "gh", level: "warn", say: "gh isn't logged in: needed only for repos that land by PR.", fix: "gh auth login" });
  if (v.repos === "none") out.push({ id: "repos", level: "error", say: `No repos folder in ${v.dev}: issues' repos are found in ${v.dev}/repos/<org>/<repo>.`, fix: `Make it and clone repos there (mkdir -p ${v.dev}/repos), or set this hub's development folder in Settings.` });
  else if (v.repos === "0") out.push({ id: "repos", level: "error", say: `No repos in ${v.dev}/repos yet.`, fix: `Clone them as ${v.dev}/repos/<org>/<repo>, such as gh repo clone <org>/<repo> ${v.dev}/repos/<org>/<repo>` });
  return out.map((p) => ({ ...p, home: v.home }));
}

// A shell on the machine, in a space of its own, to run what a check says.
export function openShell(machine, home) {
  run("space.new", { folder: home ?? "~", machine: machine ?? "" });
}

// The latest check of each hub, by machine ("" is this computer), in shared state so every copy sees it.
const CHECKS = "coordinator.checks";
const key = (machine) => machine ?? "";

export function checksOf(machine) {
  return (shared(CHECKS) ?? {})[key(machine)] ?? null;
}

export async function recheck(machine, development) {
  let problems;
  try {
    problems = await checkMachine(machine, development);
  } catch (e) {
    problems = [{ id: "reach", level: "error", say: `Couldn't check it: ${e?.message ?? e}`, fix: "Check it's connected in Herdr's Settings, Machines." }];
  }
  setShared(CHECKS, { ...(shared(CHECKS) ?? {}), [key(machine)]: { problems, at: Date.now() } });
  return problems;
}

// Refuses work on a hub that isn't ready, saying what it lacks.
export function ready(machine) {
  const errors = (checksOf(machine)?.problems ?? []).filter((p) => p.level === "error");
  if (errors.length) throw new Error(`${machine ?? "This computer"} isn't ready: ${errors.map((p) => p.say).join(" ")} Its heading in Coordinator says what to do.`);
}

export const openCheck = (machine) => openOverlay({ mod: "coordinator", kind: "dialog", width: 520, height: 460, props: { dialog: "check", hub: key(machine) } });

// What a hub lacks and how to fix each, with a shell there and Check again.
export class CheckDialog {
  constructor(_view, cx) {
    this.machine = props()?.hub || null;
    this.busy = false;
    this.again(cx);
  }

  again(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      await recheck(this.machine, hubOf(this.machine)?.development ?? "~/Development");
      this.busy = false;
      cx.notify();
    });
  }

  render(t) {
    const c = checksOf(this.machine);
    const problems = c?.problems ?? [];
    const name = this.machine ?? "This computer";
    return v_flex().size_full().p(18).gap(8).bg(t.popover).text_size(13)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child(`Setting up ${name}`))
      .child(div().text_size(12).line_height("17px").text_color(t.dim).child(
        !c ? "Checking…" : problems.length === 0 ? "Everything a hub needs is there." : "Run these there, in a shell on it, then check again. Coordinator installs its own coord; these are yours."))
      .child(v_flex().id("ck-list").flex_1().min_h(0).overflow_y_scrollbar().gap(6)
        .children(problems.map((p, i) => v_flex().id(`ck-${i}`).p(10).gap(4).rounded(8).bg(t.surface).border_1().border_color(t.border)
          .child(h_flex().gap(8).items_center()
            .child(div().size(7).flex_none().rounded(4).bg(p.level === "error" ? t.blocked : t.idle ?? t.dim))
            .child(div().flex_1().text_size(12.5).text_color(t.foreground).child(p.say)))
          .child(div().pl(15).text_size(12).line_height("17px").text_color(t.muted).child(p.fix)))))
      .child(h_flex().pt(6).gap(8).items_center()
        .child(div().id("ck-shell").h(28).px(12).flex().items_center().rounded(7).cursor_pointer().text_size(12.5).font_medium().bg(t.raised).text_color(t.foreground)
          .hover((s) => s.opacity(0.88)).on_click(() => openShell(this.machine, problems[0]?.home)).child("Open a shell there"))
        .child(div().id("ck-again").h(28).px(12).flex().items_center().rounded(7).cursor_pointer().text_size(12.5).font_medium().bg(t.solid).text_color(t.solid_foreground)
          .hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.again(cx)).child(this.busy ? "Checking…" : "Check again"))
        .child(div().flex_1())
        .when(Boolean(c), (el) => el.child(div().text_size(11).text_color(t.dim).child(`Checked ${new Date(c.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`))));
  }
}
