// New agent: pick a repo on a machine and name a track; its worktree is made
// (or reused) at <development>/worktrees/<track>/<org>/<repo> on branch
// <track>, and Claude starts there in a space of its own, told how to reach
// the other agents on its track.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, machines, run, closeOverlay, props } from "herdr";
import { settings } from "./settings.js";

const EXPAND = `d="$1"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/\${d#"~/"}";; esac`;

const REPOS = `${EXPAND}
cd "$d/repos" 2>/dev/null || { echo "no repos folder in $d" >&2; exit 3; }
for r in */*/; do [ -e "$r.git" ] && echo "\${r%/}"; done`;

// Prints the worktree's path, made from the default branch when it isn't there yet.
const WORKTREE = `set -e
${EXPAND}
repo="$d/repos/$2"; wt="$d/worktrees/$3/$2"
if [ -e "$wt/.git" ]; then echo "$wt"; exit 0; fi
git check-ref-format --branch "$3" >/dev/null 2>&1 || { echo "$3 isn't a valid branch name" >&2; exit 4; }
git -C "$repo" fetch -q origin 2>/dev/null || true
base=$(git -C "$repo" symbolic-ref -q --short refs/remotes/origin/HEAD || git -C "$repo" branch --show-current)
mkdir -p "$(dirname "$wt")"
if git -C "$repo" show-ref -q --verify "refs/heads/$3"; then git -C "$repo" worktree add -q "$wt" "$3"
else git -C "$repo" worktree add -q --no-track -b "$3" "$wt" "$base"; fi
echo "$wt"`;

const devFolder = () => settings().development;

// What every agent is told at start: its slot, and how to reach the others,
// all through herdr-core (hc), which delivers, tags, and lists terminals.
const brief = (repo, track) => `You are the agent for ${repo} on track ${track}, in its worktree on branch ${track}.
Agents for other repos on the same track work in worktrees/${track}/<org>/<repo> beside yours, under the same development folder.
To find another agent: \`hc ls --json\` lists every terminal with its cwd; the one whose cwd is that repo's worktree is its agent.
To message it: \`hc send <address> "<message>"\`, starting the message with who you are: "From ${repo}@${track} ($HC_TERMINAL_ID):". Messages from other agents arrive the same way; reply with hc send to the address they give.
\`hc --skill\` has the rest.`;

export class NewAgent {
  constructor(view, cx) {
    this.view = view;
    const others = machines().filter((m) => m.name);
    this.machine = others.length === 1 ? others[0].name : null;
    this.repos = null;
    this.repo = null;
    this.error = null;
    this.starting = false;
    this.filter = InputState.new({ placeholder: "Filter repos" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.track = InputState.new({ placeholder: "track-name" });
    this.track.on("submit", (_e, cx) => this.start(cx));
    this.filter.focus();
    this.load(cx);
  }

  load(cx) {
    if (!this.machine) return;
    this.repos = null;
    this.error = null;
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", REPOS, "sh", devFolder()], { on: this.machine }).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code === 0) this.repos = r.stdout.split("\n").filter(Boolean);
      else this.error = `${r.stderr.trim()} (the development folder is in Settings)`;
      cx.notify();
    });
  }

  start(cx) {
    const track = this.track.value().trim();
    this.error = !this.repo ? "Pick a repo." : !track ? "Name the track." : null;
    if (this.error || this.starting) return cx.notify();
    this.starting = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", WORKTREE, "sh", devFolder(), this.repo, track], { on: this.machine, timeout: 60000 })
        .catch((e) => ({ code: 1, stderr: String(e) }));
      this.starting = false;
      if (r.code !== 0) {
        this.error = r.stderr.trim() || "Couldn't make the worktree.";
        return cx.notify();
      }
      run("space.new", { name: track, folder: r.stdout.trim(), machine: this.machine, argv: ["claude", "--append-system-prompt", brief(this.repo, track)] });
      closeOverlay(props().overlay);
    });
  }

  field(t, state) {
    return div().h(30).px(8).flex().items_center().rounded(8).bg(t.surface).border_1().border_color(t.border).text_size(12.5).child(Input.new(state));
  }

  label(t, text) {
    return div().pt(6).text_size(11).font_medium().text_color(t.dim).child(text);
  }

  render(t) {
    const others = machines().filter((m) => m.name);
    const q = this.filter.value().trim().toLowerCase();
    const shown = (this.repos ?? []).filter((r) => !q || r.toLowerCase().includes(q));
    return v_flex()
      .size_full()
      .p(16)
      .gap(6)
      .bg(t.popover)
      .text_size(13)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child("New agent"))
      .when(others.length > 1, (el) =>
        el.child(this.label(t, "Machine")).child(
          h_flex().gap(6).children(others.map((m) =>
            div().id(`na-m-${m.name}`).px(8).h(26).flex().items_center().rounded(7).cursor_pointer()
              .bg(this.machine === m.name ? t.selected : t.surface).hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => { this.machine = m.name; this.load(cx); cx.notify(); })
              .child(m.name))),
        ))
      .child(this.label(t, "Repo"))
      .child(this.field(t, this.filter))
      .child(
        v_flex().id("na-repos").h(180).flex_none().overflow_y_scrollbar().rounded(8).border_1().border_color(t.border).p(4)
          .when(!this.machine, (el) => el.child(div().p(6).text_color(t.dim).child("No other machine to start on.")))
          .when(Boolean(this.machine) && this.repos === null && !this.error, (el) => el.child(div().p(6).text_color(t.dim).child("Reading repos…")))
          .children(shown.map((r) =>
            div().id(`na-r-${r}`).px(8).h(26).flex_none().flex().items_center().rounded(6).cursor_pointer()
              .text_color(this.repo === r ? t.foreground : t.muted)
              .when(this.repo === r, (el) => el.bg(t.selected))
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => { this.repo = r; this.error = null; this.track.focus(); cx.notify(); })
              .child(r))),
      )
      .child(this.label(t, "Track"))
      .child(this.field(t, this.track))
      .child(
        h_flex().pt(8).gap(8).items_center()
          .child(
            div().id("na-start").h(28).px(12).flex().items_center().rounded(7).bg(t.solid).text_color(t.solid_foreground)
              .text_size(12.5).font_medium().cursor_pointer().hover((s) => s.opacity(0.88))
              .on_click((_e, cx) => this.start(cx))
              .child(this.starting ? "Starting…" : "Start agent"))
          .when(Boolean(this.error), (el) => el.child(div().flex_1().text_size(11.5).text_color(t.blocked).child(this.error))),
      );
  }
}
