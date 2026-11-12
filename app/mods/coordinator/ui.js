// Drawing pieces the views share, so the same thing looks the same everywhere. Only drawing: no data, no actions.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { machineLabel } from "./hub.js";

const key = (machine) => machine ?? "";

// A hub's header: a band in full color, setting its section apart from the next; `right` holds its status and controls.
export function hubHeader(t, machine, right = [], { first = false } = {}) {
  return h_flex().id(`hub-${key(machine)}`).mt(first ? 4 : 14).mb(4).px(10).h(32).flex_none().gap(8).items_center().rounded(7)
    .bg(t.raised).border_1().border_color(t.border)
    .child(svg(`mods/workspace-chrome/${machine ? "server" : "monitor"}.svg`).size(14).flex_none().text_color(t.foreground))
    .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(machineLabel(machine)))
    .children(right.filter(Boolean));
}
