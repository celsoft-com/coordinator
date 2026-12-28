// The UI's second layer: the controls every view and piece is made of, each drawn from ui-scale.js's measures
// alone, so one kind of thing looks and behaves the same everywhere. Only drawing: no data, no actions.

import { div, svg, image, uniform_list } from "gpui-kit";
import { h_flex, v_flex, Input, Textarea, Popup, Editor, Scrollbar, v_virtual_list } from "gpui-base";
import { settings as appSettings } from "herdr";
import { TYPE, LINE, BUTTON, RADIUS, FIELD, ICON, FADE, LIFTED, DROP_LINE, METER, CHECK, DOT, SWATCH, ICON_GRID, AREA, SHOT, DIFF, PICKER, PILL, CODE } from "./ui-scale.js";
import { guarded } from "./errors.js";

const MONO = () => appSettings().font_family ?? "JetBrains Mono";

// Text: `size` a TYPE name, `tone` a theme color's name; wraps unless `truncate`, at its line height when it does.
export function words(t, s, { size = "text", tone = "foreground", weight, truncate = false, mono = false, grow = false, fixed = false, width } = {}) {
  return div().min_w(0).text_size(TYPE[size]).text_color(t[tone] ?? t.foreground)
    .when(Boolean(LINE[size]) && !truncate, (el) => el.line_height(LINE[size]))
    .when(weight === "medium", (el) => el.font_medium())
    .when(weight === "bold", (el) => el.font_semibold())
    .when(mono, (el) => el.font_family(MONO()))
    .when(truncate, (el) => el.truncate())
    .when(grow, (el) => el.flex_1())
    .when(fixed, (el) => el.flex_none())
    .when(width !== undefined, (el) => el.w(width).flex_none())
    .child(s);
}

// An icon: `size` an ICON name, in a tone.
export const icon = (t, path, { size = "small", tone = "muted" } = {}) => svg(path).size(ICON[size]).flex_none().text_color(t[tone] ?? t.muted);

// A button: `size` dialog, panel or icon (a square, its icon centered); `kind` primary (the one main action, filled), secondary (outlined) or quiet
// (no frame or fill until hovered, as Herdr's icon buttons); `selected` holds a quiet one highlighted.
export function button(t, id, label, onClick, { size = "panel", kind = "secondary", icon: path, disabled = false, selected = false, stop = false, tooltip = null } = {}) {
  const m = BUTTON[size];
  return h_flex().id(id).h(m.h).px(m.px).gap(m.gap).flex_none().items_center().rounded(m.radius).text_size(TYPE[m.type])
    .when(Boolean(m.w), (el) => el.w(m.w).justify_center())
    .when(kind === "primary", (el) => el.bg(t.solid).text_color(t.solid_foreground).font_medium())
    .when(kind === "secondary", (el) => el.border_1().border_color(t.input ?? t.border).bg(t.raised).text_color(t.foreground))
    .when(kind === "quiet", (el) => el.when(selected, (e) => e.bg(t.selected)).text_color(selected ? t.foreground : t.muted))
    .when(disabled, (el) => el.opacity(0.4))
    .when(!disabled, (el) => el.cursor_pointer()
      .hover((s) => (kind === "primary" ? s.opacity(FADE) : kind === "quiet" ? s.bg(t.hover).text_color(t.foreground) : s.bg(t.hover)))
      .on_click(guarded(`click ${id}`, (_e, cx) => {
        if (stop) cx.stop_propagation();
        onClick(cx);
      })))
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .when(Boolean(path), (el) => el.child(svg(path).size(m.icon).flex_none()))
    .when(label !== "", (el) => el.child(label));
}

// A quiet link in text: a header's action, a choice beside a list.
export const link = (t, id, label, onClick, { size = "meta", tone = "muted", truncate = false, tooltip = null } = {}) =>
  div().id(id).text_size(TYPE[size]).text_color(t[tone] ?? t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
    .when(truncate, (el) => el.min_w(0).truncate())
    .when(!truncate, (el) => el.flex_none())
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .on_click(guarded(`click ${id}`, (e, cx) => {
      cx?.stop_propagation?.();
      onClick(e, cx);
    }))
    .child(label);

// A small icon alone, as Herdr's + on a machine's heading.
export const iconButton = (t, id, path, tooltip, onClick) =>
  div().id(id).flex_none().p(4).rounded(RADIUS.badge).cursor_pointer().text_color(t.muted).tooltip(tooltip)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click(guarded(`click ${id}`, (_e, cx) => {
      cx.stop_propagation();
      onClick(cx);
    }))
    .child(svg(path).size(ICON.tiny));

// A handle a row is dragged by (Lucide's grip-vertical), with the grab cursor: pressed, `onPress` starts the drag, the
// press kept from what's under it.
export const grip = (t, id, onPress, tooltip = "Drag to reorder") =>
  div().id(id).flex_none().py(2).cursor_grab().text_color(t.dim).tooltip(tooltip)
    .hover((s) => s.text_color(t.foreground))
    .on_mouse_down("left", guarded(`press ${id}`, (_e, cx) => {
      cx.stop_propagation();
      onPress(cx);
    }))
    .child(svg("mods/coordinator/grip-vertical.svg").size(ICON.tiny));

// Where a dragged row will land: an accent line between two rows, in a holder of no height so the rows never move
// under the pointer as it shows.
export const dropLine = (t, id) =>
  div().id(id).relative().w_full().h(0).flex_none()
    .child(div().absolute().left(0).right(0).top(-DROP_LINE / 2).h(DROP_LINE).rounded(DROP_LINE / 2).bg(t.accent));

// Esc, which closes a dialog.
export const escKey = (t, onClose) =>
  div().id("dlg-esc").px(6).py(2).rounded(RADIUS.key).text_size(TYPE.tiny).text_color(t.dim).cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(guarded("click Esc", () => onClose())).child("Esc");

// Copy beside a command; Copied once it has.
export const copyButton = (t, id, value, copied, onCopied) =>
  button(t, id, copied ? "Copied" : "Copy", (cx) => {
    cx.write_to_clipboard(value);
    onCopied(value);
    cx.notify();
  }, { stop: true });

// A text field, `size` dialog or panel: the accent border while it has focus.
export const field = (t, input, focused, { size = "dialog" } = {}) => {
  const m = FIELD[size];
  return input.h(m.h).px(m.px).gap(6).items_center().rounded(m.radius).border_1().border_color(focused ? t.accent : t.input ?? t.border).bg(t.background).text_size(TYPE[m.type]).text_color(t.foreground);
};

// A field from an input state, drawn here (the filter above a list, a form's line).
export const inputField = (t, id, state, { size = "panel", focused = false, pills = false } = {}) => {
  const m = FIELD[size];
  return div().id(id).flex_1().min_w(0).h(m.h).px(m.px).flex().items_center().rounded(m.radius).border_1().border_color(focused ? t.accent : t.input ?? t.border).bg(t.background).text_size(TYPE[m.type]).text_color(t.foreground)
    .cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(Input.new(state).h_full().when(Boolean(pills), (el) => el.token((tok) => inlineToken(t, tok, pills))));
};

// What's chosen, in a box a click opens a picker from (Herdr's font button): its name, or dim words saying what to
// choose.
export const chooser = (t, id, text, placeholder, open, onClick) =>
  div().id(id).min_w(200).max_w_full().px(12).h(FIELD.panel.h).flex().items_center().rounded(FIELD.panel.radius).border_1().border_color(open ? t.accent : t.border)
    .bg(t.background).text_size(TYPE[FIELD.panel.type]).text_color(text ? t.foreground : t.dim).cursor_pointer().hover((s) => s.border_color(t.accent))
    .on_click(guarded(`click ${id}`, (_e, cx) => onClick(cx)))
    .child(div().truncate().child(text || placeholder));

// A box around an editor (a description), as a field.
// Code's colors by what each token is, from the theme, as Herdr's Files colors a file.
export const codeColors = (t) => ({ keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 });

// What an EditorState showing code read-only takes, as Herdr's Files shows a file: colored for its `language` (a name
// or file extension), with line numbers.
export const codeOptions = (t, language, value) => ({ language, value, readonly: true, font_size: CODE.font, syntax: codeColors(t) });

// Code shown read-only (an EditorState made with codeOptions) drawn framed, as tall as its lines up to CODE.max,
// scrolling past that.
export const code = (t, id, state) => {
  const rows = state.value().split("\n").length;
  return box(t, Editor.new(state).size_full()).id(id).h(Math.min(CODE.max, rows * CODE.row + CODE.pad)).flex_none();
};

export const box = (t, editor, focused = false) => div().rounded(FIELD.dialog.radius).border_1().border_color(focused ? t.accent : t.input ?? t.border).bg(t.background).overflow_hidden().child(editor);

// A multi-line text field, as Herdr's feedback form draws its message.
// `pills`: its inline tokens drawn (inlineToken), true or a function giving each token's tooltip.
export const textArea = (t, state, focused = false, id = null, { pills = false } = {}) =>
  div().when(Boolean(id), (el) => el.id(id)).w_full().h(AREA.h).flex_none().p(AREA.p).rounded(FIELD.dialog.radius).border_1().border_color(focused ? t.accent : t.input ?? t.border).bg(t.background).text_color(t.foreground).text_size(TYPE[FIELD.dialog.type])
    .child(Textarea.new(state).size_full().when(Boolean(pills), (el) => el.token((tok) => inlineToken(t, tok, pills))));

// A reference in a field, as one pill: its label, in the accent.
export const pill = (t, text, selected = false, { size = null } = {}) =>
  div().flex_none().px(PILL.px).rounded(PILL.radius).when(Boolean(size), (el) => el.text_size(TYPE[size])).bg(selected ? t.accent : t.hover).text_color(selected ? t.accent_foreground : t.accent).child(text);

// A word the agent sends, such as a bus type, as code: its name in mono, in the foreground, never the accent a
// reference's pill has.
export const codeWord = (t, text, selected = false, { size = null } = {}) =>
  div().flex_none().px(PILL.px).rounded(PILL.radius).font_family(MONO()).when(Boolean(size), (el) => el.text_size(TYPE[size])).bg(selected ? t.accent : t.hover).text_color(selected ? t.accent_foreground : t.foreground).child(text);

// An inline token of a field: a bus type (an id `bus:<type>`) as code, anything else (a reference, a skill) as a pill,
// by its label; with its tooltip when `tips` is a function giving it.
export const inlineToken = (t, tok, tips) => {
  const label = tok.token.label ?? tok.token.text;
  const el = tok.token.id.startsWith("bus:") ? codeWord(t, label, tok.selected) : pill(t, label, tok.selected);
  const tip = typeof tips === "function" ? tips(tok.token) : null;
  return tip ? el.id(`token-${tok.range.start}`).tooltip(tip) : el;
};

// A surface anchored below its trigger (Herdr's Popup), drawn while it has content.
export const anchored = (id, trigger, content) => Popup.new(id, trigger).when(Boolean(content), (el) => el.content(content));

// A picker's frame, as Herdr's font picker draws one: what's typed to search on top, its list scrolling under it. It
// holds the keyboard itself (`handle`), so every key reaches `onKey`: no field of its own takes arrows or Enter first.
export const pickerFrame = (t, id, handle, query, list, { onKey, onDismiss }) =>
  v_flex().id(id).w(PICKER.w).rounded(PICKER.radius).border_1().border_color(t.border).bg(t.popover).text_color(t.foreground).text_size(TYPE.body)
    .track_focus(handle)
    .on_key_down(guarded(`key ${id}`, (e, cx) => onKey(e, cx)))
    .on_mouse_down_out(guarded(`dismiss ${id}`, (_e, cx) => onDismiss(cx)))
    .on_scroll_wheel((_e, cx) => cx.stop_propagation())
    .child(h_flex().px(PICKER.searchPx).py(PICKER.searchPy).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_color(query ? t.foreground : t.dim).child(query || "Type to search"))
      .child(div().flex_none().text_size(TYPE.tiny).text_color(t.dim).child("↑↓ Enter Esc")))
    // Capped by its holder, its list scrolling with min_h(0), as the notices and repo issues lists do: a list with the cap
    // on itself never scrolls.
    .child(v_flex().max_h(PICKER.h).child(v_flex().id(`${id}-list`).min_h(0).p(PICKER.pad).overflow_y_scrollbar().children(list)));

// A group's title in a picker, with its icon.
export const pickerHeading = (t, path, title) =>
  h_flex().px(PICKER.rowPx).pt(6).pb(2).gap(6).items_center().text_size(TYPE.meta).text_color(t.dim)
    .child(svg(path).size(ICON.small).flex_none().text_color(t.dim)).child(div().truncate().child(title));

// One option of a picker: its name, and what it is dim beside it; the one Enter picks highlighted.
export const pickerOption = (t, id, name, detail, onClick, highlighted = false) =>
  h_flex().id(id).px(PICKER.rowPx).py(PICKER.rowPy).gap(8).rounded(PICKER.rowRadius).cursor_pointer().when(highlighted, (el) => el.bg(t.hover)).hover((s) => s.bg(t.hover))
    .on_click(guarded(`click ${id}`, (_e, cx) => onClick(cx)))
    .child(div().flex_none().text_color(t.foreground).child(name))
    .when(Boolean(detail), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(TYPE.small).text_color(t.dim ?? t.muted).child(detail)));

// A screenshot in a form, with × taking it out, as Herdr's feedback form shows one: scaled, its shape kept, to fit
// `room` (the width it's given, in px) and SHOT.h, whichever is smaller, drawn whole inside its box (an image is drawn
// contained), so its × at the image's top right always shows. `size` is the image's, in pixels.
export function screenshot(t, id, path, size, room, onRemove) {
  const fit = Math.min(room / size.width, SHOT.h / size.height);
  return div().id(id).relative().flex_none().w(Math.floor(size.width * fit)).h(Math.floor(size.height * fit)).min_w(SHOT.close + 2 * SHOT.closeAt).min_h(SHOT.close + 2 * SHOT.closeAt)
    .rounded(SHOT.radius).overflow_hidden().border_1().border_color(t.border)
    .child(image(path).size_full())
    .child(div().id(`${id}-remove`).absolute().top(SHOT.closeAt).right(SHOT.closeAt).size(SHOT.close).rounded(SHOT.closeRadius).bg(t.raised).text_color(t.foreground)
      .flex().items_center().justify_center().cursor_pointer().tooltip("Remove")
      .on_click(guarded(`click ${id}-remove`, (_e, cx) => {
        cx.stop_propagation();
        onRemove(cx);
      }))
      .child(svg("mods/workspace-chrome/x.svg").size(ICON.tiny)));
}

// An on/off switch.
export const toggle = (t, id, on, onClick, enabled = true) =>
  div().id(id).w(36).h(20).rounded(10).p(2).flex().bg(on ? t.accent : t.hover)
    .when(enabled, (el) => el.cursor_pointer().on_click(guarded(`click ${id}`, onClick)))
    .when(!enabled, (el) => el.opacity(0.5))
    .when(on, (el) => el.justify_end())
    .child(div().w(16).h(16).rounded(8).bg(on ? t.accent_foreground : t.muted));

// A box ticked or not: filled with the accent and Herdr's settings check when ticked, outlined when not; given
// `onClick`, clicking it alone ticks it.
export const checkbox = (t, id, on, onClick = null) =>
  div().id(id).w(CHECK.box).h(CHECK.box).flex_none().flex().items_center().justify_center().rounded(RADIUS.check).border_1()
    .border_color(on ? t.accent : t.border).bg(on ? t.accent : t.background)
    .when(Boolean(onClick), (el) => el.cursor_pointer().on_click(guarded(`click ${id}`, (_e, cx) => {
      cx.stop_propagation();
      onClick(cx);
    })))
    .when(on, (el) => el.child(svg("frame/settings/check.svg").size(CHECK.icon).text_color(t.accent_foreground)));

// One of a few choices, as Settings' Appearance: [[value, label], ...]. Only as wide as its choices.
export function segmented(t, id, choices, current, onPick) {
  return h_flex().child(h_flex().flex_none().p(2).gap(2).rounded(RADIUS.card).border_1().border_color(t.border).bg(t.background)
    .children(choices.map(([value, label]) =>
      div().id(`${id}-${value}`).px(12).py(4).rounded(RADIUS.row - 1).text_size(TYPE.body).cursor_pointer()
        .when(current === value, (el) => el.bg(t.raised).text_color(t.foreground).border_1().border_color(t.border))
        .when(current !== value, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
        .on_click(guarded(`click ${id}-${value}`, (_e, cx) => onPick(value, cx)))
        .child(label))));
}

// A color picked from the theme's own, as Herdr's space menu offers them: [[key, name], ...], each a square of the
// theme's color by that key (null: the plain foreground), the one picked checked.
export const swatches = (t, id, choices, current, onPick) =>
  h_flex().gap(3).items_center().children(choices.map(([key, name]) =>
    h_flex().id(`${id}-${key ?? "none"}`).size(SWATCH.cell).flex_none().items_center().justify_center().rounded(SWATCH.cellRadius)
      .tooltip(name).cursor_pointer().hover((s) => s.bg(t.hover))
      .when(current === key, (el) => el.bg(t.selected))
      .on_click(guarded(`click ${id}-${key ?? "none"}`, (_e, cx) => onPick(key, cx)))
      .child(h_flex().size(SWATCH.mark).items_center().justify_center().rounded(SWATCH.markRadius).bg(t[key ?? "foreground"])
        .when(current === key, (el) => el.child(svg("frame/settings/check.svg").size(SWATCH.icon).text_color(t.chrome))))));

// An icon picked from many, as swatches pick a color: [[key, name, path], ...] in rows across, drawn only as they
// scroll into sight (Herdr's uniform_list), each in the theme's color by `color` (null: the plain foreground), the one
// picked on a selected square. Herdr refuses a handler inside a lazy list's rows (the list then draws none), so the
// list's own on_item_click names the row and the press on the grid, a width of whole cells, says which cell in it.
const pressedCell = new Map();
export function iconGrid(t, id, choices, current, color, onPick) {
  const { columns, rows, gap } = ICON_GRID;
  const step = SWATCH.cell + gap;
  const cell = ([key, name, path]) =>
    h_flex().id(`${id}-${key ?? "none"}`).size(SWATCH.cell).flex_none().items_center().justify_center().rounded(SWATCH.cellRadius)
      .tooltip(name).cursor_pointer().hover((s) => s.bg(t.hover))
      .when(current === key, (el) => el.bg(t.selected))
      .child(svg(path).size(ICON.row).flex_none().text_color(t[color ?? "foreground"] ?? t.foreground));
  const row = (i) => choices.slice(i * columns, (i + 1) * columns);
  return div().id(`${id}-grid`).w(columns * step).h(rows * step).flex_none()
    .on_mouse_down("left", (e) => {
      const at = e.local_position && e.bounds ? (e.local_position.x / e.bounds.width) * columns : -1;
      pressedCell.set(id, at >= 0 && at % 1 < SWATCH.cell / step ? Math.floor(at) : null);
    })
    .child(uniform_list(id, Math.ceil(choices.length / columns), (i) => row(i).map(([key]) => key ?? "none").join(","), ({ start, end }) =>
      Array.from({ length: end - start }, (_, n) => h_flex().gap(gap).pb(gap).children(row(start + n).map(cell))))
      .on_item_click(guarded(`click ${id}`, (rowKey, cx) => {
        const key = rowKey.split(",")[pressedCell.get(id)];
        pressedCell.delete(id);
        if (key !== undefined) onPick(key === "none" ? null : key, cx);
      }))
      .h_full());
}

// What a chip looks like: on (in the accent) or off.
const chipped = (t, el, on) =>
  el.flex_none().px(9).h(24).flex().items_center().rounded(RADIUS.chip).text_size(TYPE.small).cursor_pointer()
    .when(on, (el) => el.bg(t.accent + "26").border_1().border_color(t.accent).text_color(t.foreground))
    .when(!on, (el) => el.border_1().border_color(t.border).text_color(t.muted).hover((s) => s.text_color(t.foreground)));

// A choice that's on or off among several, as a pill.
export const chip = (t, id, label, on, onClick) =>
  chipped(t, div().id(id), on)
    .on_click(guarded(`click ${id}`, (_e, cx) => onClick(cx)))
    .child(label);

// Something to open (a document, a link) as a chip: its glyph and name; `on` while it waits on the user. A click opens
// it and goes no further, so a row it sits in isn't clicked too.
export const linkChip = (t, id, label, onClick, { glyph = null, on = false, tooltip = null } = {}) =>
  chipped(t, h_flex().id(id).gap(5), on)
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .on_click(guarded(`click ${id}`, (_e, cx) => {
      cx?.stop_propagation?.();
      onClick(cx);
    }))
    .when(Boolean(glyph), (el) => el.child(glyph))
    .child(label);

// Tabs across the top of a section: [[id, label, count?]], the chosen one underlined in the accent.
export const tabs = (t, id, items, current, onPick) =>
  h_flex().w_full().gap(18).mb(12).border_b(1).border_color(t.border)
    .children(items.map(([value, label, count]) => {
      const on = value === current;
      return h_flex().id(`${id}-${value}`).gap(6).pb(8).items_center().cursor_pointer().border_b(2).border_color(on ? t.accent : "#00000000")
        .on_click(guarded(`click ${id}-${value}`, (_e, cx) => onPick(value, cx)))
        .child(div().text_size(TYPE.body).text_color(on ? t.foreground : t.muted).child(label))
        .when(count !== undefined, (el) => el.child(div().text_size(TYPE.meta).text_color(t.dim).child(String(count))));
    }));

// Badge tones, as agents name them, in the theme's colors; none is neutral.
const TONE = { neutral: null, info: "working", success: "done", warning: "ansi3", danger: "blocked" };

// A badge: a short label in a tone, or in a theme color by name (`color`) where it names a kind, not a state.
export function badge(t, label, tone, { id, tooltip, color: named } = {}) {
  const color = named ?? TONE[tone ?? "neutral"] ?? null;
  return div().when(Boolean(id), (el) => el.id(id)).flex_none().px(6).h(18).rounded(RADIUS.badge).bg((color ? t[color] : t.dim) + "26").text_size(TYPE.badge).font_semibold().text_color(color ? t[color] : t.muted).flex().items_center()
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .child(label);
}

// An issue's type as a chip, each type its own color, apart from the state badges' tones beside it.
const TYPE_COLOR = { bug: "ansi1", feature: "ansi5", task: "ansi4", chore: null };
export const typeChip = (t, type) => badge(t, type.charAt(0).toUpperCase() + type.slice(1), "neutral", { color: TYPE_COLOR[type] ?? null });

// An issue's priority as its word: Urgent red and High yellow, both bold; Medium and Low dim.
export const priorityWords = (t, n, word) => words(t, word, { size: "tiny", tone: n === 1 ? "blocked" : n === 2 ? "ansi3" : "dim", weight: n <= 2 ? "bold" : undefined, fixed: true });

// A meter: how much of something is used (0 to 1) as a thin bar in a tone, with a mark at each limit (0 to 1).
const percent = (x) => `${Math.round(Math.min(1, Math.max(0, x)) * 1000) / 10}%`;
export const meter = (t, used, { marks = [], tone = "accent" } = {}) =>
  div().relative().flex_1().min_w(0).h(METER.h).rounded(METER.h / 2).bg(t.border)
    .child(div().h_full().rounded(METER.h / 2).w(percent(used)).bg(t[tone] ?? t.accent))
    .children(marks.map((m, n) => div().absolute().top(-METER.mark).h(METER.h + 2 * METER.mark).w(n === 0 ? 1 : 2).left(percent(m)).bg(n === 0 ? t.ansi3 : t.blocked)));

// A dot: a status as a small circle, filled or a ring.
export const dot = (t, tone, { ring = false } = {}) =>
  div().size(DOT).flex_none().rounded(4).when(ring, (el) => el.border(1.5).border_color(t[tone] ?? t.dim)).when(!ring, (el) => el.bg(t[tone] ?? t.dim));

// A spinner, in the working color.
export const spinner = (t, size = "small") => svg("mods/workspace-chrome/spinner.svg").size(ICON[size]).flex_none().text_color(t.working).spin(900);

// A surface: what a container looks like, given to an element the caller lays out. `frame` a panel or view,
// `dialog` a dialog's body, `chrome` the sidebar, `card` a raised box, `inset` a box sunk into the background (a
// command), `warn` and `info` something waiting on the user, `row` a list's row (hover
// when it has `onClick`, highlighted when `selected`, faded while `dragged`), `line` a row that's a list's divided line.
export function surface(el, t, kind, { selected = false, dragged = false, onClick, hover = Boolean(onClick) } = {}) {
  switch (kind) {
    case "frame":
      return el.rounded(RADIUS.frame).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(TYPE.body);
    case "dialog":
      return el.bg(t.popover).text_color(t.foreground).text_size(TYPE.body);
    case "chrome":
      return el.bg(t.chrome).border_t(1).border_color(t.border).text_size(TYPE.body);
    case "tabbar":
      return el.bg(t.chrome).border_b(1).border_color(t.border);
    case "card":
      return el.rounded(RADIUS.card).bg(t.raised).border_1().border_color(t.border);
    case "inset":
      return el.rounded(RADIUS.row - 1).bg(t.background).border_1().border_color(t.border);
    case "warn":
      return el.rounded(RADIUS.card).bg(t.ansi3 + "1f").border_1().border_color(t.ansi3 + "55");
    case "info":
      return el.rounded(RADIUS.card).bg(t.accent + "1a").border_1().border_color(t.accent + "55");
    case "line":
      return el.border_b(1).border_color(t.border);
    case "divider":
      return el.border_r(1).border_color(t.border);
    case "bar":
      return el.border_b(1).border_color(t.border);
    case "foot":
      return el.border_t(1).border_color(t.border);
    case "row":
      return el.rounded(RADIUS.row)
        .when(selected, (e) => e.bg(t.selected))
        .when(dragged, (e) => e.opacity(LIFTED))
        .when(hover, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)))
        .when(Boolean(onClick), (e) => e.on_click(guarded(`click a ${kind} row`, (ev, cx) => onClick(cx, ev))));
    default:
      throw new Error(`No surface ${kind}.`);
  }
}

// A diff's line, as Herdr's Changes draws one: `removed` on a red tint with a red −, `added` on a green tint with a
// green +, `same` plain; its line numbers in the old and the new (none where it has none), then its text in mono, one
// row high whatever its length (diffLines makes room across for the longest).
const DIFF_COLOR = { removed: "ansi1", added: "ansi2" };
const DIFF_SIGN = { removed: "−", added: "+", same: "" };
// Text draws a tab as nothing: each padded to the next 4-column stop, as Changes does.
const untab = (text) => (text.includes("\t") ? text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd(s.length - 1 - ((s.length - 1) % 4) + 4)) : text);
function diffLine(t, { kind, text, old, new: now }) {
  const color = DIFF_COLOR[kind];
  const number = (n) => div().w(DIFF.number).flex_none().text_color(t.dim).child(n == null ? "" : String(n));
  return h_flex().w_full().h(DIFF.row).flex_none().px(DIFF.px).gap(DIFF.gap).items_center()
    .when(Boolean(color), (el) => el.bg(t[color] + "26"))
    .child(number(old))
    .child(number(now))
    .child(div().w(DIFF.sign).flex_none().text_color(color ? t[color] : t.dim).child(DIFF_SIGN[kind]))
    .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(text === "" ? " " : untab(text)));
}

// A diff's lines (`diff.js` `lineDiff`'s), as Herdr's Changes draws them: rows of one height, as wide as the longest
// line and scrolled across to read it, in a virtual list that draws only the rows in sight, since a draw laying out
// every line of a long diff runs past Herdr's 50ms. Up to DIFF.max high, then scrolled.
export function diffLines(t, id, lines) {
  const longest = lines.reduce((n, l) => Math.max(n, untab(l.text).length), 0);
  const width = 2 * DIFF.px + 2 * DIFF.number + DIFF.sign + 3 * DIFF.gap + Math.ceil(longest * DIFF.char);
  return div().relative().w_full().h(Math.min(DIFF.max, lines.length * DIFF.row)).flex_none().text_size(TYPE.meta).font_family(MONO())
    .child(div().id(`${id}-x`).size_full().overflow_x_scrollbar()
      .child(div().w_full().min_w(width).h_full()
        .child(v_virtual_list(id, lines.length, DIFF.row, (i) => String(i), ({ start, end }) => lines.slice(start, end).map((l) => diffLine(t, l))).size_full())))
    .child(Scrollbar.vertical(id).viewport_from_layout().absolute().inset_0());
}

// What something means, on hover: a small info icon whose tooltip says it.
export const info = (t, id, text) =>
  div().id(id).flex_none().text_color(t.dim).hover((s) => s.text_color(t.foreground)).tooltip(text)
    .child(svg("mods/coordinator/info.svg").size(ICON.tiny));
