// Coordinator: every space, by track (the worktree it is on), with its most
// urgent agent status; a click shows its agent, or the space. New agent and Settings open their dialogs.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, spaces, terminals, run, theme, props, openOverlay, notify } from "herdr";
import { NewAgent } from "./new-agent.js";
import { slotOf } from "./shared.js";
import { keepCurrent } from "./install.js";
import { resume, remove } from "./slots.js";
import { SettingsDialog, followSettings, settings } from "./settings.js";

export const openSettings = () => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height: 600, props: { dialog: "settings" } });

function link(t, id, label, onClick) {
  return div().id(id).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(onClick).child(label);
}

const KEEP_MS = 10 * 60_000;
const STAGES = { landing: ["Landing", "working"], pr: ["PR open", "working"], landed: ["Landed", "done"] };

function badge(t, stage) {
  const [label, tone] = STAGES[stage] ?? [];
  if (!label) return null;
  return div().flex_none().px(6).h(18).rounded(5).bg(t[tone] + "26").text_size(10.5).font_semibold().text_color(t[tone]).flex().items_center().child(label);
}

// Runs a slot action, telling the user when it fails.
function act(title, work) {
  work().catch((e) => notify({ title, body: String(e?.message ?? e), level: "error" }));
}

function icon(p, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(16).flex_none().text_color(color) : image(p.icon).w(16).h(16).flex_none();
}

function status(t, s) {
  if (s === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
  if (s === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
  if (s === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
  return div().size(7).mx(3).flex_none().rounded(4).bg(t.done);
}

export default class Coordinator extends View {
  init(_props, cx) {
    const dialog = props()?.dialog;
    if (dialog === "new") this.dialog = new NewAgent(this, cx);
    else if (dialog === "settings") this.dialog = new SettingsDialog(this, cx);
    else {
      followSettings(cx);
      this.hovered = null;
      cx.timer.every(KEEP_MS, (cx) => this.keep(cx));
      this.keep(cx);
    }
  }

  // A notification when a slot's stage moves on (not for what it was when the panel started); a click shows its agent.
  announce(a, slot, stage) {
    this.stages ??= new Map();
    const was = this.stages.get(a.address);
    this.stages.set(a.address, stage ?? null);
    if (was === undefined || was === (stage ?? null)) return;
    const said = { pr: [`${slot}: PR open`, "info"], landed: [`${slot} landed`, "success"] }[stage];
    if (said) notify({ title: said[0], level: said[1], action: { name: "pane.focus", args: { pane: a.pane } } });
  }

  // The hub gets coord brought current and its server started.
  keep(cx) {
    const hub = settings().hub;
    if (hub) cx.spawn(async () => keepCurrent(hub.machine).catch((e) => console.log(String(e?.message ?? e))));
  }

  render(_cx) {
    const t = theme();
    if (this.dialog) return this.dialog.render(t);
    const all = agents();
    const hub = settings().hub;
    // Everything here is the hub's: its spaces only.
    const list = (hub ? spaces().filter((s) => (s.machine ?? null) === hub.machine) : [])
      .map((s) => {
        const slot = slotOf(s.folder);
        return { s, slot, a: all.find((a) => a.space === s.id), track: slot?.track ?? "Other", repo: slot?.repo ?? s.name };
      })
      .sort((x, y) => (x.track === "Other") - (y.track === "Other") || x.track.localeCompare(y.track) || x.repo.localeCompare(y.repo));
    const rows = [];
    let last = null;
    const labels = new Map(terminals().map((x) => [x.address, x.labels ?? {}]));
    for (const { s, slot, a, track, repo } of list) {
      const stage = a ? labels.get(a.address)?.["coord.stage"] : null;
      const said = a ? labels.get(a.address)?.["coord.msg"] : null;
      if (a) this.announce(a, `${repo}@${track}`, stage);
      const hovered = this.hovered === s.id;
      // A track heads its slots like a space heads its worktrees in Herdr's list: its branch, in full color.
      if (track !== last)
        rows.push(
          slot
            ? h_flex().px(8).mt(6).h(30).flex_none().items_center().gap(9)
                .child(svg("mods/workspace-chrome/branch.svg").size(14).flex_none().text_color(t.foreground))
                .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(track))
            : div().px(8).mt(6).h(30).flex_none().flex().items_center().text_size(11).font_medium().text_color(t.dim).child(track),
        );
      last = track;
      const pic = a ? icon(a.program, t.foreground) : null;
      rows.push(
        h_flex()
          .id(`s-${s.id}`)
          .pl(slot ? 31 : 8)
          .pr(8)
          .h(said ? 44 : 30)
          .flex_none()
          .rounded(8)
          .items_center()
          .gap(9)
          .cursor_pointer()
          .when(s.active, (el) => el.bg(t.selected))
          .hover((el) => el.bg(t.hover))
          .on_click(() => (a ? run("pane.focus", { pane: a.pane }) : run("space.select", { id: s.id })))
          .when(Boolean(pic), (el) => el.child(pic))
          .child(
            v_flex().flex_1().min_w(0)
              .child(div().truncate().text_color(s.active || (s.status && s.status !== "idle") ? t.foreground : t.muted).child(repo))
              .when(Boolean(said), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(said))),
          )
          .on_hover((on, cx) => {
            if (on) this.hovered = s.id;
            else if (this.hovered === s.id) this.hovered = null;
            cx.notify();
          })
          .when(hovered && Boolean(slot) && !a, (el) => el.child(link(t, `resume-${s.id}`, "Resume", (_e, cx) => {
            cx.stop_propagation();
            act(`Couldn't resume ${repo}`, () => resume(s, slot));
          })))
          .when(hovered && Boolean(slot), (el) => el.child(link(t, `remove-${s.id}`, "Remove", (_e, cx) => {
            cx.stop_propagation();
            remove(s);
          })))
          .when(Boolean(badge(t, stage)), (el) => el.child(badge(t, stage)))
          .when(Boolean(s.status), (el) => el.child(status(t, s.status))),
      );
    }
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .child(
        h_flex().px(16).h(41).pt(14).pb(5).flex_none().items_center().justify_between()
          .child(
            h_flex().gap(6).min_w(0).items_center()
              .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Coordinator"))
              .when(Boolean(hub), (el) => el
                .child(svg(`mods/workspace-chrome/${hub?.machine ? "server" : "monitor"}.svg`).size(11).flex_none().text_color(t.dim))
                .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(hub?.machine ?? "this computer"))),
          )
          .child(
            h_flex().gap(10)
              .child(link(t, "co-new", "New agent", () => openOverlay({ mod: "coordinator", kind: "dialog", width: 440, height: 520, props: { dialog: "new" } })))
              .child(link(t, "co-settings", "Settings", () => openSettings())),
          ),
      )
      .when(!hub, (el) => el.child(div().px(16).text_size(12).text_color(t.dim).child("Choose the hub, the machine Coordinator works on, in Settings.")))
      .when(Boolean(hub) && rows.length === 0, (el) => el.child(div().px(16).text_size(12).text_color(t.dim).child("No spaces on the hub yet.")))
      .child(v_flex().id("co-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(rows));
  }
}
