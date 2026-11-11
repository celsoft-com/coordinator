// Coordinator: the agents working on other machines, by space, with their
// status; a click shows one.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, spaces, run, theme } from "herdr";

export default class Coordinator extends View {
  init(_props, _cx) {}

  render(_cx) {
    const t = theme();
    const remote = new Set(spaces().filter((s) => s.machine).map((s) => s.id));
    const list = agents().filter((a) => remote.has(a.space));
    return v_flex()
      .size_full()
      .bg(t.chrome)
      .p(12)
      .gap(6)
      .overflow_y_scrollbar()
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Coordinator"))
      .children(
        list.length
          ? list.map((a) =>
              h_flex()
                .id(`a-${a.address}`)
                .gap(8)
                .px(8)
                .py(4)
                .rounded(6)
                .items_center()
                .cursor_pointer()
                .bg(a.focused ? t.selected : t.chrome)
                .hover((s) => s.bg(t.hover))
                .on_click(() => run("agent.focus", { terminal: a.address }))
                .child(div().w(8).h(8).rounded(4).bg(t[a.status] ?? t.unknown))
                .child(
                  v_flex()
                    .flex_1()
                    .child(div().text_size(13).text_color(t.foreground).truncate().child(a.space_name))
                    .child(div().text_size(12).text_color(t.dim).truncate().child(a.title || a.program.name)),
                ))
          : [div().text_size(12).text_color(t.dim).child("No agents on other machines.")],
      );
  }
}
