// Coordinator: every space, by track (the worktree it is on), with its most
// urgent agent status; a click shows its agent, or the space. New agent and Settings open their dialogs.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, spaces, run, theme, props, openOverlay } from "herdr";
import { NewAgent } from "./new-agent.js";
import { SettingsDialog, applyPanels, adoptSync } from "./settings.js";

export const openSettings = () => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height: 600, props: { dialog: "settings" } });

function link(t, id, label, onClick) {
  return div().id(id).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(onClick).child(label);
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
      applyPanels();
      cx.spawn(async () => adoptSync().catch(() => {}));
    }
  }

  render(_cx) {
    const t = theme();
    if (this.dialog) return this.dialog.render(t);
    const all = agents();
    const several = new Set(spaces().map((s) => s.machine)).size > 1;
    const list = spaces()
      .map((s) => {
        const slot = s.folder.match(/\/worktrees\/([^/]+)\/([^/]+\/[^/]+)\/?$/);
        return { s, a: all.find((a) => a.space === s.id), track: slot?.[1] ?? "Other", repo: slot?.[2] ?? s.name };
      })
      .sort((x, y) => (x.track === "Other") - (y.track === "Other") || x.track.localeCompare(y.track) || x.repo.localeCompare(y.repo));
    const rows = [];
    let last = null;
    for (const { s, a, track, repo } of list) {
      if (track !== last) rows.push(div().px(8).pt(8).h(30).flex_none().flex().items_center().text_size(11).font_medium().text_color(t.dim).child(track));
      last = track;
      const pic = a ? icon(a.program, t.foreground) : null;
      rows.push(
        h_flex()
          .id(`s-${s.id}`)
          .px(8)
          .h(30)
          .flex_none()
          .rounded(8)
          .items_center()
          .gap(9)
          .cursor_pointer()
          .when(s.active, (el) => el.bg(t.selected))
          .hover((el) => el.bg(t.hover))
          .on_click(() => (a ? run("pane.focus", { pane: a.pane }) : run("space.select", { id: s.id })))
          .when(Boolean(pic), (el) => el.child(pic))
          .child(div().flex_1().min_w(0).truncate().text_color(s.active || (s.status && s.status !== "idle") ? t.foreground : t.muted).child(repo))
          .when(several, (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child(s.machine ?? "local")))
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
          .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Coordinator"))
          .child(
            h_flex().gap(10)
              .child(link(t, "co-new", "New agent", () => openOverlay({ mod: "coordinator", kind: "dialog", width: 440, height: 520, props: { dialog: "new" } })))
              .child(link(t, "co-settings", "Settings", () => openSettings())),
          ),
      )
      .when(rows.length === 0, (el) => el.child(div().px(16).text_size(12).text_color(t.dim).child("No spaces yet.")))
      .child(v_flex().id("co-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(rows));
  }
}
