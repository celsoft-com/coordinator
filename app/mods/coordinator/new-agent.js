// New agent: pick a repo on a machine and name a track. Herdr's own worktree
// dialog makes the worktree (~/.herdr/worktrees/<repo>/<track>, branch
// <track>) and its space, nested under the repo's, with Claude in its first tab;
// one already there just gets a space. coord is installed on the machine first.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, machines, run, closeOverlay, openOverlay, props } from "herdr";
import { settings } from "./settings.js";
import { brief, TRACK } from "./shared.js";
import { installCoord, agentArgv } from "./install.js";

const EXPAND = `d="$1"; case "$d" in "~") d="$HOME";; "~/"*) d="$HOME/\${d#"~/"}";; esac`;

const REPOS = `${EXPAND}
cd "$d/repos" 2>/dev/null || { echo "no repos folder in $d" >&2; exit 3; }
pwd
for r in */*/; do [ -e "$r.git" ] && echo "\${r%/}"; done`;

// The worktree folder for $1@$2 when it is there already.
const EXISTING = `cd "$HOME/.herdr/worktrees/$1/$2" 2>/dev/null && pwd`;

const devFolder = () => settings().development;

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
      if (r.code === 0) [this.base, ...this.repos] = r.stdout.split("\n").filter(Boolean);
      else this.error = `${r.stderr.trim()} (the development folder is in Settings)`;
      cx.notify();
    });
  }

  start(cx) {
    const track = this.track.value().trim();
    this.error = !this.repo ? "Pick a repo." : !track ? "Name the track." : !TRACK.test(track) ? "A track takes letters, digits, dot, dash and underscore." : null;
    if (this.error || this.starting) return cx.notify();
    this.starting = true;
    cx.notify();
    const name = this.repo.split("/").pop();
    const argv = agentArgv(brief(name, track));
    cx.spawn(async (cx) => {
      try {
        await installCoord(this.machine);
        const there = (await exec("sh", ["-c", EXISTING, "sh", name, track], { on: this.machine })).stdout.trim();
        closeOverlay(props().overlay);
        if (there) run("space.new", { folder: there, machine: this.machine, argv });
        else openOverlay({ mod: "worktree", kind: "dialog", width: 520, props: { folder: `${this.base}/${this.repo}`, machine: this.machine, branch: track, argv } });
      } catch (e) {
        this.starting = false;
        this.error = String(e?.message ?? e);
        cx.notify();
      }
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
