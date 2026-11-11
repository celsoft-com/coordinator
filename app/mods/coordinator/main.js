// Coordinator: the agents working on other machines, by track, with their
// status; a click shows one. New opens the New agent dialog.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, spaces, run, theme, props, openOverlay } from "herdr";
import { NewAgent } from "./new-agent.js";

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
    if (props()?.dialog === "new") this.dialog = new NewAgent(this, cx);
  }

  render(_cx) {
    const t = theme();
    if (this.dialog) return this.dialog.render(t);
    const spaceOf = new Map(spaces().filter((s) => s.machine).map((s) => [s.id, s]));
    const several = new Set([...spaceOf.values()].map((s) => s.machine)).size > 1;
    const list = agents()
      .filter((a) => spaceOf.has(a.space))
      .map((a) => {
        const s = spaceOf.get(a.space);
        const slot = s.folder.match(/\/worktrees\/([^/]+)\/([^/]+\/[^/]+)\/?$/);
        return { a, machine: s.machine, track: slot?.[1] ?? s.branch ?? "Other", repo: slot?.[2] ?? a.space_name };
      })
      .sort((x, y) => (x.track === "Other") - (y.track === "Other") || x.track.localeCompare(y.track) || x.repo.localeCompare(y.repo));
    const rows = [];
    let last = null;
    for (const { a, machine, track, repo } of list) {
      if (track !== last) rows.push(div().px(8).pt(8).h(30).flex_none().flex().items_center().text_size(11).font_medium().text_color(t.dim).child(track));
      last = track;
      const pic = icon(a.program, t.foreground);
      rows.push(
        h_flex()
          .id(`a-${a.address}`)
          .px(8)
          .h(30)
          .flex_none()
          .rounded(8)
          .items_center()
          .gap(9)
          .cursor_pointer()
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .when(Boolean(pic), (el) => el.child(pic))
          .child(div().flex_1().min_w(0).truncate().text_color(a.status === "idle" && !a.focused ? t.muted : t.foreground).child(repo))
          .when(several, (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child(machine)))
          .child(status(t, a.status)),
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
            div().id("co-new").text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
              .on_click(() => openOverlay({ mod: "coordinator", kind: "dialog", width: 440, height: 520, props: { dialog: "new" } }))
              .child("New agent"),
          ),
      )
      .when(rows.length === 0, (el) => el.child(div().px(16).text_size(12).text_color(t.dim).child("No agents on other machines.")))
      .child(v_flex().id("co-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(rows));
  }
}
