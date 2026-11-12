// Drawing pieces the views share, so the same thing looks the same everywhere. Only drawing: no data, no actions.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { machineLabel, machineKey } from "./machine.js";


// A hub's header: a band in full color, setting its section apart from the next; `right` holds its status and controls.
export function hubHeader(t, machine, right = [], { first = false } = {}) {
  return h_flex().id(`hub-${machineKey(machine)}`).mt(first ? 4 : 14).mb(4).px(10).h(32).flex_none().gap(8).items_center().rounded(7)
    .bg(t.raised).border_1().border_color(t.border)
    .child(svg(`mods/workspace-chrome/${machine ? "server" : "monitor"}.svg`).size(14).flex_none().text_color(t.foreground))
    .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(machineLabel(machine)))
    .children(right.filter(Boolean));
}

// Herdr's own dialog pieces, as its mods draw them (machine-add, confirm, worktree, settings), so Coordinator's
// dialogs look and behave like Herdr's. Every dialog is built from these; none styles its own.

// The dialog's header: its title, and Esc (which closes it) on the right.
export function dialogHeader(t, title, onClose, right = null) {
  return h_flex().items_center().gap(8)
    .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child(title))
    .when(Boolean(right), (el) => el.child(right))
    .child(div().id("dlg-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => onClose()).child("Esc"));
}

// What the dialog is for, under its header.
export const intro = (t, text) => div().pt(6).text_size(12.8).line_height("19px").text_color(t.muted).child(text);

// A section's label, above its field or list.
export const label = (t, text, { first = false } = {}) => div().pt(first ? 10 : 16).pb(6).text_size(11.5).font_medium().text_color(t.dim).child(text);

// A text field: the accent border while it has focus.
export const field = (t, input, focused) =>
  input.h(34).px(10).gap(6).items_center().rounded(8).border_1().border_color(focused ? t.accent : t.input ?? t.border).bg(t.background).text_size(13).text_color(t.foreground);

// A box around an editor (a description), as a field.
export const box = (t, editor, focused = false) => div().rounded(8).border_1().border_color(focused ? t.accent : t.input ?? t.border).bg(t.background).overflow_hidden().child(editor);

// The dialog's main action, and the others beside it.
export const primary = (t, id, text, onClick, { disabled = false } = {}) =>
  h_flex().id(id).h(34).px(14).items_center().rounded(8).bg(t.solid).text_color(t.solid_foreground).text_size(12.5).font_medium()
    .when(disabled, (el) => el.opacity(0.4))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)))
    .child(text);

export const secondary = (t, id, text, onClick) =>
  h_flex().id(id).h(34).px(14).items_center().rounded(8).border_1().border_color(t.input ?? t.border).bg(t.raised).text_color(t.foreground).text_size(12.5)
    .cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)).child(text);

// One of a few choices, as Settings' Appearance: [[value, label], ...].
export function segmented(t, id, choices, current, onPick) {
  return h_flex().p(2).gap(2).rounded(8).border_1().border_color(t.border).bg(t.background)
    .children(choices.map(([value, text]) =>
      div().id(`${id}-${value}`).px(12).py(4).rounded(6).text_size(13).cursor_pointer()
        .when(current === value, (el) => el.bg(t.raised).text_color(t.foreground).border_1().border_color(t.border))
        .when(current !== value, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
        .on_click((_e, cx) => onPick(value, cx))
        .child(text)));
}

// A row of a list, as machine-add's: an icon, its name, a dim detail, and what's on its right.
export function listRow(t, id, { icon, name, detail, right, selected = false, onClick }) {
  return h_flex().id(id).h(40).px(10).gap(10).flex_none().items_center().rounded(8)
    .when(selected, (el) => el.bg(t.selected))
    .hover((s) => s.bg(t.hover))
    .when(Boolean(onClick), (el) => el.cursor_pointer().on_click((_e, cx) => onClick(cx)))
    .when(Boolean(icon), (el) => el.child(svg(icon).size(15).flex_none().text_color(selected ? t.foreground : t.muted)))
    .child(div().flex_none().text_size(13).text_color(t.foreground).child(name))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(detail ?? ""))
    .when(Boolean(right), (el) => el.child(right));
}

// What's wrong, under the field it's about.
export const warning = (t, text) => div().pt(6).text_size(12).text_color(t.blocked).child(text);

// A path in a home folder, as people write it: ~/...
export const tilde = (path) => path.replace(/^\/(Users|home)\/[^/]+/, "~");
