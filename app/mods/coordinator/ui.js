// Drawing pieces the views share, so the same thing looks the same everywhere. Only drawing: no data, no actions.

import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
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
// Only as wide as its choices, wherever it's put: a row holds it, so a column's stretch never reaches it.
export function segmented(t, id, choices, current, onPick) {
  return h_flex().child(h_flex().flex_none().p(2).gap(2).rounded(8).border_1().border_color(t.border).bg(t.background)
    .children(choices.map(([value, text]) =>
      div().id(`${id}-${value}`).px(12).py(4).rounded(6).text_size(13).cursor_pointer()
        .when(current === value, (el) => el.bg(t.raised).text_color(t.foreground).border_1().border_color(t.border))
        .when(current !== value, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
        .on_click((_e, cx) => onPick(value, cx))
        .child(text))));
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

// Settings' pieces, as Herdr's own Settings draws them.

// A section's heading, in capitals.
export const sectionHeading = (t, text, { sample = false } = {}) =>
  h_flex().pt(6).pb(8).gap(8).items_center()
    .child(div().text_size(12).font_semibold().text_color(t.dim).child(text.toUpperCase()))
    .when(sample, (el) => el.child(div().px(5).rounded(4).bg(t.dim + "26").text_size(10).text_color(t.dim).child("Sample")));

// Tabs across the top of a settings section that holds more than one list: [[id, label, count?]], the chosen one
// underlined in the accent.
export const tabs = (t, id, items, current, onPick) =>
  h_flex().w_full().gap(18).mb(12).border_b(1).border_color(t.border)
    .children(items.map(([value, label, count]) => {
      const on = value === current;
      return h_flex().id(`${id}-${value}`).gap(6).pb(8).items_center().cursor_pointer().border_b(2).border_color(on ? t.accent : "#00000000")
        .on_click((_e, cx) => onPick(value, cx))
        .child(div().text_size(13).text_color(on ? t.foreground : t.muted).child(label))
        .when(count !== undefined, (el) => el.child(div().text_size(11.5).text_color(t.dim).child(String(count))));
    }));

// What a section or setting is for.
export const about = (t, text) => div().pb(8).text_size(12.5).line_height("18px").text_color(t.dim).child(text);

// One setting: what it is on the left, its control on the right.
export const settingRow = (t, title, text, control) =>
  h_flex().w_full().gap(16).py(12).items_center().border_b(1).border_color(t.border)
    .child(v_flex().flex_1().min_w(0).gap(3)
      .child(div().text_size(14).text_color(t.foreground).child(title))
      .when(Boolean(text), (el) => el.child(div().text_size(12.5).line_height("18px").text_color(t.dim).child(text))))
    .when(Boolean(control), (el) => el.child(div().flex_none().child(control)));

// An on/off switch.
export const toggle = (t, id, on, onClick, enabled = true) =>
  div().id(id).w(36).h(20).rounded(10).p(2).flex().bg(on ? t.accent : t.hover)
    .when(enabled, (el) => el.cursor_pointer().on_click(onClick))
    .when(!enabled, (el) => el.opacity(0.5))
    .when(on, (el) => el.justify_end())
    .child(div().w(16).h(16).rounded(8).bg(on ? t.accent_foreground : t.muted));

// Settings' and panels' smaller button; `strong` is its one main action, in the accent.
export const smallButton = (t, id, text, onClick, { strong = false } = {}) =>
  div().id(id).px(12).py(5).rounded(7).cursor_pointer().text_size(13).flex_none()
    .when(strong, (el) => el.bg(t.accent).text_color(t.accent_foreground).font_semibold().hover((s) => s.opacity(0.9)))
    .when(!strong, (el) => el.border_1().border_color(t.border).bg(t.raised).text_color(t.foreground).hover((s) => s.bg(t.hover)))
    .on_click((_e, cx) => onClick(cx))
    .child(text);

// What an action is doing (a spinner) or how it ended (in green or red), under its row.
export function progress(t, busy, done) {
  if (busy)
    return h_flex().gap(8).items_center()
      .child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900))
      .child(div().text_size(12.5).text_color(t.muted).child(busy));
  if (done) return div().text_size(12.5).line_height("18px").text_color(done.ok ? t.ansi2 : t.blocked).child(done.message);
  return null;
}

// Panels' pieces, as Herdr's Files and Changes draw them.

// A view in the side panel: its frame, its header (a back arrow when it shows one item; on the right, what
// it offers), and its body.
export function panelFrame(t, id, title, body, { back, right } = {}) {
  return v_flex().id(id).size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
    .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .when(Boolean(back), (el) => el.child(div().id(`${id}-back`).w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => back(cx)).child("←")))
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(title))
      .when(Boolean(right), (el) => el.child(right)))
    .child(body);
}

// A quiet link: a header's action, or a choice beside a list.
export const link = (t, id, text, onClick, { size = 12 } = {}) =>
  div().id(id).text_size(size).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((e, cx) => onClick(e, cx)).child(text);

// A line in a list when there's nothing to list, or why.
export const note = (t, text, tone = t.dim) => div().w_full().min_w(0).px(8).py(6).text_size(12).line_height("17px").text_color(tone).child(text);

// One fact: its name on the left, its value on the right, as Files lists a file's details.
export const fact = (t, name, value, extra) =>
  h_flex().w_full().py(5).gap(12).items_start()
    .child(div().w(90).flex_none().text_size(12).text_color(t.dim).child(name))
    .child(v_flex().flex_1().min_w(0).gap(2).child(value).when(Boolean(extra), (el) => el.child(extra)));

export const text = (t, s, color = t.foreground) => div().min_w(0).text_size(12.5).line_height("18px").text_color(color).child(s);

// Badge tones, as agents name them (coord slot badge), in the theme's colors; none is neutral.
const TONE = { neutral: null, info: "working", success: "done", warning: "ansi3", danger: "blocked" };

// A badge: a short label in a tone.
export function badge(t, label, tone, { id, tooltip } = {}) {
  const color = TONE[tone ?? "neutral"] ?? null;
  return div().when(Boolean(id), (el) => el.id(id)).flex_none().px(6).h(18).rounded(5).bg((color ? t[color] : t.dim) + "26").text_size(10.5).font_semibold().text_color(color ? t[color] : t.muted).flex().items_center()
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .child(label);
}

// A slot's stage as a badge: landing's own (landing, pr, landed) in their tones, an agent's own word neutral.
const STAGES = { landing: ["Landing", "info"], pr: ["PR open", "info"], landed: ["Landed", "success"] };
export function stageBadge(t, stage, { id, tooltip } = {}) {
  const [label, tone] = STAGES[stage] ?? [stage.charAt(0).toUpperCase() + stage.slice(1).replace(/_/g, " "), "neutral"];
  return badge(t, label, tone, { id, tooltip });
}

// An agent's status as Herdr's lists show it: a spinner while it works, Needs you when blocked, a ring idle, a dot done.
export function agentStatus(t, status) {
  if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
  if (status === "blocked") return badge(t, "Needs you", "danger");
  if (status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
  return div().size(7).mx(3).flex_none().rounded(4).bg(t.done);
}

// A program's icon as Herdr draws it (a tinted glyph or an image); a plain terminal gets Herdr's terminal icon, dimmed.
export function programIcon(t, program) {
  if (program?.icon) return program.tint ? svg(program.icon).size(16).flex_none().text_color(t.foreground) : image(program.icon).w(16).h(16).flex_none();
  return svg("icons/shell.svg").size(16).flex_none().text_color(t.dim);
}

// A track heading its slots, as a space heads its worktrees in Herdr's list: its branch in full color, its
// issue's title under it; clickable when it has one.
export function trackHeader(t, id, track, title, onClick, right = []) {
  return h_flex().id(id).px(8).mt(4).py(5).flex_none().items_center().gap(9).rounded(8)
    .when(Boolean(onClick), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => onClick()))
    .child(svg("mods/workspace-chrome/branch.svg").size(14).flex_none().text_color(t.foreground))
    .child(v_flex().flex_1().min_w(0)
      .child(div().truncate().font_semibold().text_color(t.foreground).child(track))
      .when(Boolean(title), (el) => el.child(div().truncate().text_size(11.5).text_color(t.muted).child(title))))
    .children(right.filter(Boolean));
}

// A small, dim group label in a list (spaces that aren't slots).
export const groupLabel = (t, text) => div().px(8).mt(6).h(30).flex_none().flex().items_center().text_size(11).font_medium().text_color(t.dim).child(text);

// A button after Herdr's tab bar, as its Files and Changes: highlighted while its view shows.
export const tabBarButton = (t, id, icon, title, on, onClick) =>
  h_flex().id(id).h(26).px(8).gap(5).flex_none().items_center().rounded(6).cursor_pointer()
    .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
    .hover((s) => s.bg(t.hover))
    .on_click(() => onClick())
    .child(svg(icon).size(14)).child(title);

// The tab bar's button at the size of a slot row's links (11), for a list row, drawn over the row's right end so the row keeps its size.
export const rowButton = (t, id, icon, title, onClick) =>
  h_flex().id(id).absolute().right(4).top(5).h(18).px(5).gap(4).items_center().rounded(4).cursor_pointer()
    .text_size(11).bg(t.chrome).text_color(t.muted)
    .hover((s) => s.bg(t.selected).text_color(t.foreground))
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg(icon).size(11)).child(title);

// A small icon button, as Herdr's + on a machine's heading.
export const iconButton = (t, id, icon, tooltip, onClick) =>
  div().id(id).flex_none().p(4).rounded(5).cursor_pointer().text_color(t.muted).tooltip(tooltip)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg(icon).size(11));

// A sidebar section's header, as Herdr's own: its name, dim, and links on the right.
export const sidebarHeader = (t, title, right) =>
  h_flex().px(16).h(41).pt(14).pb(5).flex_none().items_center().justify_between()
    .child(div().text_size(11.5).font_medium().text_color(t.dim).child(title))
    .child(h_flex().gap(10).children(right.filter(Boolean)));

// Copy, beside a command, as Herdr's Spaces list copies a machine's login command; Copied once it has.
export const copyButton = (t, id, value, copied, onCopied) =>
  div().id(id).flex_none().px(5).py(2).rounded(4).text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(value); onCopied(value); cx.notify(); })
    .child(copied ? "Copied" : "Copy");

// A section in a side panel, as Files and Changes title theirs: a small dim name, and an action on its right.
export const panelSection = (t, title, right = null) =>
  h_flex().w_full().pt(14).pb(4).px(2).gap(8).items_center()
    .child(div().flex_1().min_w(0).text_size(11.5).font_medium().text_color(t.dim).child(title))
    .when(Boolean(right), (el) => el.child(right));

// A row in a side panel's list, as Changes lists a file: 28px, rounded, its glyph, its name, a dim detail, then
// what's on its right (shown on hover when `hoverRight`).
export function panelRow(t, id, { glyph, name, detail, right, onClick, selected = false }) {
  return h_flex().id(id).min_h(28).py(3).flex_none().px(8).gap(8).items_center().rounded(7)
    .when(selected, (el) => el.bg(t.selected))
    .when(Boolean(onClick), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
    .when(Boolean(glyph), (el) => el.child(div().w(14).flex_none().flex().items_center().justify_center().child(glyph)))
    .child(div().flex_none().max_w(200).min_w(0).truncate().text_color(t.foreground).child(name))
    .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(detail ?? ""))
    .children((Array.isArray(right) ? right : [right]).filter(Boolean));
}

// A slot's status as a glyph: working spins, landed is a check, one not started a dim ring.
export function slotGlyph(t, status) {
  if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900);
  if (status === "landed") return svg("mods/workspace-chrome/check.svg").size(12).text_color(t.done);
  return div().size(7).rounded(4).border(1.5).border_color(t.dim);
}

// Something waiting on the user, at the top of a view: what it is, and what they can do.
export const callout = (t, id, words, actions = []) =>
  h_flex().id(id).w_full().min_w(0).mt(8).px(10).py(8).gap(10).items_center().rounded(8).bg(t.ansi3 + "1f").border_1().border_color(t.ansi3 + "55")
    .child(div().flex_1().min_w(0).text_size(12.5).line_height("18px").text_color(t.foreground).child(words))
    .children(actions.filter(Boolean));

// A composer pinned to a panel's foot, as Changes' commit bar: a field and its button.
export const composer = (t, id, input, focused, button, onClick, { enabled = true } = {}) =>
  h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
    .child(div().id(`${id}-field`).flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8).border_1().border_color(focused ? t.accent : t.border).cursor_text()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(input).h_full().text_size(12).text_color(t.foreground)))
    .child(div().id(id).h(32).px(14).flex().items_center().rounded(8).bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12)
      .when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => onClick(cx)).child(button));

// A choice that's on or off among several, as a pill (a profile's skills).
export const chip = (t, id, text, on, onClick) =>
  div().id(id).flex_none().px(9).h(24).flex().items_center().rounded(12).text_size(12).cursor_pointer()
    .when(on, (el) => el.bg(t.accent + "26").border_1().border_color(t.accent).text_color(t.foreground))
    .when(!on, (el) => el.border_1().border_color(t.border).text_color(t.muted).hover((s) => s.text_color(t.foreground)))
    .on_click((_e, cx) => onClick(cx))
    .child(text);
