// The UI's third layer: the pieces views are made of (headers, rows, frames, sections), each laid out from
// ui-controls.js's controls and surfaces alone, never styled here. Views lay these out and style nothing.

import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { words, icon, button, link, iconButton, grip, escKey, inputField, badge, dot, spinner, surface, meter, checkbox, field, iconGrid, diffLines, pickerFrame, pickerOption, pickerHeading, anchored, info, pill, codeWord, linkChip } from "./ui-controls.js";
import { iconPath } from "./icons.js";
import { guarded } from "./errors.js";
import { LOCKED, UNREACHABLE } from "./shared/shared.js";
import { ROW, DOT, CROWN_OUT, COUNT_OUT, BUTTONS_GAP, INDENT, STEP_TEXT, BAR_W } from "./ui-scale.js";

// A path in a home folder, as people write it: ~/...
export const tilde = (path) => path.replace(/^\/(Users|home)\/[^/]+/, "~");

// Herdr's own dialog pieces, as its mods draw them (machine-add, confirm, worktree, settings).

// A dialog: its body on the popover's surface.
export const dialogFrame = (el, t) => surface(el, t, "dialog");

// The dialog's header: its title, and Esc (which closes it) on the right.
export function dialogHeader(t, title, onClose, right = null) {
  return h_flex().items_center().gap(8)
    .child(words(t, title, { size: "title", weight: "bold", truncate: true, grow: true }))
    .when(Boolean(right), (el) => el.child(right))
    .child(escKey(t, onClose));
}

// What the dialog is for, under its header.
export const intro = (t, s) => div().pt(6).child(words(t, s, { size: "intro", tone: "muted" }));

// A section's label, above its field or list, with what it means behind an info icon when `about` says.
export const label = (t, s, { first = false, about = null } = {}) =>
  h_flex().pt(first ? 10 : 16).pb(6).gap(6).items_center().child(words(t, s, { size: "meta", tone: "dim", weight: "medium" }))
    .when(Boolean(about), (el) => el.child(info(t, `info-${s.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, about)));

// What each pill in a field stands for: the pill (code for a bus type, `code`), then what it is
// ([{ label, text, code }]).
export const pillKey = (t, id, rows) =>
  v_flex().id(id).w_full().gap(3).pt(2)
    .children(rows.map((r) => h_flex().w_full().min_w(0).gap(6).items_center().child((r.code ? codeWord : pill)(t, r.label, false, { size: "meta" })).child(words(t, r.text, { size: "meta", tone: "dim", grow: true }))));

// A row of a list, as machine-add's: an icon, its name, a dim detail, and what's on its right.
export function listRow(t, id, { icon: path, name, detail, right, selected = false, onClick }) {
  return surface(h_flex().id(id).h(ROW.list).px(10).gap(10).flex_none().items_center(), t, "row", { selected, onClick, hover: true })
    .when(Boolean(path), (el) => el.child(icon(t, path, { size: "list", tone: selected ? "foreground" : "muted" })))
    .child(words(t, name, { size: "body", fixed: true }))
    .child(words(t, detail ?? "", { size: "small", tone: "dim", truncate: true, grow: true }))
    .when(Boolean(right), (el) => el.child(right));
}

// A choice to tick: its checkbox, its name, a dim detail under it, and what to know first (`warn`) under that. The
// whole row ticks it.
export const checkRow = (t, id, { on, name, detail, warn, onClick }) =>
  surface(h_flex().id(id).w_full().min_w(0).px(8).py(7).gap(10).items_start(), t, "row", { onClick, hover: true })
    .child(div().pt(1).child(checkbox(t, `${id}-box`, on)))
    .child(v_flex().flex_1().min_w(0).gap(2)
      .child(words(t, name, { size: "body", weight: "medium" }))
      .when(Boolean(detail), (el) => el.child(words(t, detail ?? "", { size: "small", tone: "dim" })))
      .when(Boolean(warn), (el) => el.child(words(t, warn ?? "", { size: "small", tone: "blocked" }))));

// What's wrong, under what it's about.
export const warning = (t, s) => div().pt(6).child(words(t, s, { size: "small", tone: "blocked" }));

// Settings' pieces, as Herdr's own Settings draws them.

// A section's heading, in capitals.
export const sectionHeading = (t, s, { sample = false } = {}) =>
  h_flex().pt(6).pb(8).gap(8).items_center()
    .child(words(t, s.toUpperCase(), { size: "small", tone: "dim", weight: "bold" }))
    .when(sample, (el) => el.child(badge(t, "Sample", "neutral")));

// What a section or setting is for.
export const about = (t, s) => div().pb(8).child(words(t, s, { tone: "dim" }));

// One setting: what it is on the left, its control on the right.
export const settingRow = (t, title, s, control) =>
  surface(h_flex().w_full().gap(16).py(12).items_center(), t, "line")
    .child(v_flex().flex_1().min_w(0).gap(3)
      .child(words(t, title, { size: "heading" }))
      .when(Boolean(s), (el) => el.child(words(t, s, { tone: "dim" }))))
    .when(Boolean(control), (el) => el.child(div().flex_none().child(control)));


// What an action is doing (a spinner) or how it ended (in green or red), under its row.
export function progress(t, busy, done) {
  if (busy) return h_flex().gap(8).items_center().child(spinner(t)).child(words(t, busy, { tone: "muted" }));
  if (done) return words(t, done.message, { tone: done.ok ? "done" : "blocked" });
  return null;
}

// Panels' pieces, as Herdr's Files and Changes draw them.

// A view in the side panel: its frame, its header (a back arrow when it shows one item; on the right, what
// it offers), and its body.
export function panelFrame(t, id, title, body, { back, right } = {}) {
  return surface(v_flex().id(id).size_full().min_h(0), t, "frame")
    .child(surface(h_flex().h(42).flex_none().px(14).gap(8).items_center(), t, "bar")
      .when(Boolean(back), (el) => el.child(link(t, `${id}-back`, "←", (_e, cx) => back(cx))))
      .child(words(t, title, { size: "body", weight: "bold", truncate: true, grow: true }))
      .when(Boolean(right), (el) => el.child(right)))
    .child(body);
}

// A line in a list when there's nothing to list, or why.
export const note = (t, s, tone = "dim") => div().w_full().min_w(0).px(8).py(6).child(words(t, s, { size: "small", tone }));

// An error under what it's about.
export const failure = (t, s) => div().pt(8).child(words(t, s, { size: "small", tone: "blocked" }));


// A paragraph or a message.
export const text = (t, s, tone = "foreground") => words(t, s, { tone });

// A slot's stage as a badge: landing's own (landing, pr, landed) in their tones, an agent's own word in info, to
// stand out.
const STAGES = { landing: ["Landing", "info"], pr: ["PR open", "info"], landed: ["Landed", "success"], waiting: ["Waiting to land", "warning"], rebase: ["Rebase to land", "warning"] };
export function stageBadge(t, stage, { id, tooltip } = {}) {
  const [l, tone] = STAGES[stage] ?? [stage.charAt(0).toUpperCase() + stage.slice(1).replace(/_/g, " "), "info"];
  return badge(t, l, tone, { id, tooltip });
}

// An agent's status as Herdr's lists show it: a spinner while it works, Needs you when blocked, a ring idle, a dot done.
export function agentStatus(t, status) {
  return status === "blocked" ? badge(t, "Needs you", "danger") : agentGlyph(t, status);
}

// An agent's status as a glyph alone, never a chip: agentStatus's, blocked (or locked out) a dot in its color.
export function agentGlyph(t, status) {
  if (status === "working") return div().mx(1).child(spinner(t));
  if (status === "blocked" || status === LOCKED) return div().mx(3).child(dot(t, "blocked"));
  if (status === UNREACHABLE) return div().mx(3).child(dot(t, "dim"));
  if (status === "idle") return div().mx(3).child(dot(t, t.idle ? "idle" : "dim", { ring: true }));
  return div().mx(3).child(dot(t, "done"));
}

// A slot waiting for the user: Herdr's blocked dot, saying what in its tooltip; a click runs `onClick`, when given,
// and goes no further than the dot.
export const waitingGlyph = (t, id, tip, onClick = null) =>
  div().id(id).tooltip(tip).when(Boolean(onClick), (el) => el.on_click(guarded(`click ${id}`, (_e, cx) => {
    cx.stop_propagation();
    onClick(cx);
  }))).child(agentGlyph(t, "blocked"));

// A slot's icon, given `crown` (its tooltip), with a small gold crown at its top right corner: the lead of its group.
export const crowned = (t, id, el, crown = null) =>
  div().relative().flex_none().child(el)
    .when(Boolean(crown), (d) => d.child(div().id(id).absolute().top(-CROWN_OUT).right(-CROWN_OUT).tooltip(crown)
      .child(icon(t, "mods/coordinator/crown.svg", { size: "crown", tone: "ansi3" }))));

// A program's icon as Herdr draws it (a tinted glyph or an image); a plain terminal gets Herdr's terminal icon, dimmed.
export function programIcon(t, program) {
  if (program?.icon) return program.tint ? icon(t, program.icon, { size: "row", tone: "foreground" }) : image(program.icon).w(16).h(16).flex_none();
  return icon(t, "icons/shell.svg", { size: "row", tone: "dim" });
}

// A group heading its slots, as a space heads its worktrees in Herdr's list: its icon in its color (a theme color's
// key, else full color; its own icon, else the plain people icon), its name, what it works on under it; clickable; given `folded`, a chevron at its end, as
// Herdr's Spaces draws a machine's heading; `dropping`, marked as where a dragged slot would go.
export function groupHeader(t, id, name, title, onClick, right = [], { color = null, icon: picked = null, folded = null, dropping = false } = {}) {
  return surface(h_flex().id(id).px(8).mt(4).py(5).flex_none().items_center().gap(9), t, "row", { onClick: onClick ? (cx) => onClick(cx) : null, selected: dropping })
    .child(icon(t, iconPath(picked), { size: "header", tone: color ?? "foreground" }))
    .child(v_flex().flex_1().min_w(0)
      .child(words(t, name, { size: "body", weight: "bold", truncate: true }))
      .when(Boolean(title), (el) => el.child(words(t, title, { size: "meta", tone: "muted", truncate: true }))))
    .children(right.filter(Boolean))
    .when(folded !== null, (el) => el.child(icon(t, `mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`, { size: "tiny", tone: "dim" })));
}

// Icons picked from a library: a filter field (`input`, an Input) over a grid of what it finds, and a line saying how
// many that is, or what's happening while there's nothing to show yet.
export const iconPicker = (t, id, { input, focused, choices, current, color, onPick, note }) =>
  v_flex().gap(8)
    .child(field(t, input, focused))
    .child(iconGrid(t, id, choices, current, color, onPick))
    .child(words(t, note, { size: "small", tone: "muted" }));

// A small, dim group label in a list (spaces that aren't slots).
export const groupLabel = (t, s) => h_flex().px(8).mt(6).h(ROW.slot).flex_none().items_center().child(words(t, s, { size: "tiny", tone: "dim", weight: "medium" }));

// A button after Herdr's tab bar, as its Files and Changes: highlighted while its view shows.
export const tabBarButton = (t, id, path, title, on, onClick) => button(t, id, title, () => onClick(), { kind: "quiet", icon: path, selected: on });
// The same with its icon alone, its title the tooltip, as the sidebar header's.
export const tabBarIcon = (t, id, path, title, on, onClick) => button(t, id, "", () => onClick(), { kind: "quiet", icon: path, selected: on, tooltip: title });

// A button with its icon alone and its name as the tooltip, in a view's row of actions (the Slot view's): Herdr's
// icon button, framed only while hovered unless it's the one main action.
// `count`: how many it holds, at its top right corner (none drawn at 0), so the square stays a square.
export const iconAction = (t, id, path, title, onClick, { kind = "quiet", count = 0 } = {}) =>
  button(t, id, "", (cx) => onClick(cx), { size: "icon", kind, icon: path, tooltip: title })
    .when(count > 0, (b) => b.relative().child(div().absolute().top(-COUNT_OUT).right(-COUNT_OUT).child(badge(t, String(count), "neutral", { id: `${id}-count`, color: "accent" }))));
// A row of those, spaced as Herdr spaces its own.
export const actionRow = () => h_flex().gap(BUTTONS_GAP).items_center();

// An icon button with how many wait on it (none drawn at 0), its name the tooltip, red while `error`.
export const countButton = (t, id, path, title, count, onClick, { error = false } = {}) =>
  button(t, id, count ? badge(t, String(count), "neutral", { id: `${id}-count`, color: error ? "blocked" : "accent" }) : "", () => onClick(), { kind: "quiet", icon: path, tooltip: title });

// The bell after the tab bar, as its buttons: how many notices wait, on it, red while one is an error.
export const bellButton = (t, id, count, error, onClick) => countButton(t, id, "mods/coordinator/bell.svg", "Notifications", count, onClick, { error });

// A notice in the bell's list, as Herdr's toast draws one: its level's dot, its title, its body under it, and how
// long ago it came; hovered, Mark read in its place. The dot and the right end sit on the title's line, so Mark
// read is at the row's upper right whatever its height, and the next row's lands where this one's was.
const NOTICE_DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const NOTICE_GAP = 12;
export function noticeRow(t, id, { level, title, body, age, hovered, onClick, onHover, onRead }) {
  return surface(v_flex().id(id).px(10).py(8).flex_none(), t, "row", { onClick })
    .on_hover((on, cx) => onHover(on, cx))
    .child(h_flex().gap(NOTICE_GAP).items_center()
      .child(dot(t, NOTICE_DOT[level] ?? "accent"))
      .child(words(t, title, { size: "body", weight: "bold", truncate: true, grow: true }))
      .child(hovered ? iconButton(t, `${id}-read`, "mods/workspace-chrome/check.svg", "Mark read", (cx) => onRead(cx)) : words(t, age, { size: "tiny", tone: "dim", fixed: true })))
    .when(Boolean(body), (el) => el.child(div().pl(DOT + NOTICE_GAP).child(words(t, body, { size: "small", tone: "muted" }))));
}

// A list's word when it has nothing to show.
export const emptyList = (t, s) => div().py(28).flex().justify_center().child(words(t, s, { tone: "dim" }));

// A button on a list row's right end, drawn over the row so the row keeps its size.
export const rowButton = (t, id, path, title, onClick) => div().absolute().right(1).top(1).child(button(t, id, title, onClick, { kind: "quiet", icon: path, stop: true }));
// A row's buttons on hover: small icons in its own line, named by their tooltips, no taller than the row and narrow
// enough to leave its name as it was: [id, icon path, what it does, onClick].
export const rowButtons = (t, items) => h_flex().flex_none().gap(2).children(items.map(([id, path, title, onClick]) => iconButton(t, id, path, title, onClick)));

// A sidebar section's header, as Herdr's own: its name, dim, and links on the right, spaced as the tab bar's buttons.
// The right keeps its width; the name, on one line, gives way to it.
export const sidebarHeader = (t, title, right) =>
  h_flex().px(16).h(41).pt(14).pb(5).flex_none().items_center().gap(8)
    .child(words(t, title, { size: "meta", tone: "dim", weight: "medium", truncate: true, grow: true }))
    .child(h_flex().flex_none().gap(BUTTONS_GAP).items_center().children(right.filter(Boolean)));

// A section in a side panel, as Files and Changes title theirs: a small dim name, and an action on its right.
export const panelSection = (t, title, right = null) =>
  h_flex().w_full().pt(14).pb(4).px(2).gap(8).items_center()
    .child(words(t, title, { size: "meta", tone: "dim", weight: "medium", grow: true }))
    .when(Boolean(right), (el) => el.child(right));

// A row in a side panel's list, as Changes lists a file: its glyph, its name, a dim detail, then what's on its right.
export function panelRow(t, id, { glyph, name, detail, right, onClick, selected = false }) {
  return surface(h_flex().id(id).min_h(ROW.panel).py(3).flex_none().px(8).gap(8).items_center(), t, "row", { selected, onClick })
    .when(Boolean(glyph), (el) => el.child(div().w(14).flex_none().flex().items_center().justify_center().child(glyph)))
    .child(div().flex_none().max_w(200).min_w(0).child(words(t, name, { size: "body", truncate: true })))
    .child(words(t, detail ?? "", { size: "meta", tone: "dim", truncate: true, grow: true }))
    .children((Array.isArray(right) ? right : [right]).filter(Boolean));
}

// A task in a side panel's list: its number, dim, and its text, which a click edits in place (`editing`, an input
// state, while it does; Escape cancels), then a trash button removing it, as a task done is. Its grip, first, starts a
// drag (`onPress`; a list with no order to change gives none, and the row has no grip); while one is dragged, the row
// hears the pointer anywhere in the window with its own box (`onPointer`), and the one dragged is faded (`dragged`).
export const taskRow = (t, id, { number, text, editing = null, focused = false, dragged = false, onEdit, onCancel, onRemove, onPress = null, onPointer = null }) =>
  surface(h_flex().id(id).w_full().min_w(0).min_h(ROW.panel).py(3).px(8).gap(8).items_center(), t, "row", { dragged })
    .when(Boolean(onPointer), (el) => el.on_window_mouse_move((e, cx) => onPointer(cx, e)))
    .when(Boolean(onPress), (el) => el.child(grip(t, `${id}-grip`, onPress)))
    .child(words(t, number, { size: "meta", tone: "dim", fixed: true }))
    .child(editing
      ? div().id(`${id}-editing`).flex_1().min_w(0).flex().on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        onCancel(cx);
      }).child(inputField(t, `${id}-edit`, editing, { focused }))
      : div().flex_1().min_w(0).child(link(t, `${id}-text`, text, (_e, cx) => onEdit(cx), { size: "body", tone: "foreground", truncate: true, tooltip: "Click to edit" })))
    .child(iconButton(t, `${id}-remove`, "mods/coordinator/trash.svg", "Remove", onRemove));

// A Step of a Template in a side panel's list: its grip first when its order can change (`onPress`, then `onPointer`
// while one is dragged, the one dragged faded, as taskRow's), its kind's glyph (in a box `<id>-kind`), its text with a
// dim detail under it, or `editor` in their place while it's edited, what's on its right, and a trash button removing
// it (`onRemove`). A click on the row edits it (`onClick`). `tip` says what the glyph's kind is, on hover. What doesn't
// fit beside its text goes on to a line below, never past the panel's edge.
export const stepRow = (t, id, { glyph, tip = null, text, detail, editor = null, dragged = false, done = false, depth = 0, onPress = null, onPointer = null, onClick = null, onRemove = null, right = [] }) =>
  surface(h_flex().id(id).w_full().min_w(0).min_h(ROW.panel).py(3).px(8).pl(8 + depth * INDENT).gap(8).flex_wrap().items_center(), t, "row", { dragged, onClick: editor ? null : onClick })
    .when(Boolean(onPointer), (el) => el.on_window_mouse_move((e, cx) => onPointer(cx, e)))
    .when(Boolean(onPress), (el) => el.child(grip(t, `${id}-grip`, onPress)))
    .child(div().id(`${id}-kind`).w(14).flex_none().flex().items_center().justify_center().when(Boolean(tip), (el) => el.tooltip(tip)).child(glyph))
    .child(editor ?? v_flex().flex_1().min_w(STEP_TEXT)
      .child(words(t, text, { size: "body", tone: done ? "muted" : "foreground", truncate: true }))
      .when(Boolean(detail), (el) => el.child(words(t, detail, { size: "meta", tone: "dim", truncate: true }))))
    .children(right.filter(Boolean))
    .when(Boolean(onRemove) && !editor, (el) => el.child(button(t, `${id}-remove`, "", (cx) => onRemove(cx), { size: "icon", kind: "quiet", icon: "mods/coordinator/trash.svg", tooltip: "Remove", stop: true })));

// A Runbook in a slot's tree, set in by `depth`: a chevron (folded or not), its icon, its name, how far it is in
// words and as a short bar, and what's on its right; a click folds it.
export const runbookRow = (t, id, { name, detail, done, folded, depth = 0, onClick, right = [] }) =>
  surface(h_flex().id(id).w_full().min_w(0).min_h(ROW.panel).py(3).px(8).pl(8 + depth * INDENT).gap(8).items_center(), t, "row", { onClick })
    .child(icon(t, `mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`, { size: "tiny", tone: "dim" }))
    .child(icon(t, "mods/coordinator/book-open-check.svg", { tone: "accent" }))
    .child(words(t, name, { size: "body", weight: "bold", truncate: true }))
    .child(words(t, detail, { size: "meta", tone: "muted", grow: true, truncate: true }))
    .child(h_flex().w(BAR_W).flex_none().child(meter(t, done, { tone: "done" })))
    .children(right.filter(Boolean));

// A slot as the user knows it, on one line at body size: its repo in `tone`, then its worktree's name set apart in
// `worktreeTone`. The repo truncates first; the worktree's name keeps its width.
export const slotName = (t, repo, worktree, { tone, worktreeTone }) =>
  h_flex().min_w(0).gap(6).overflow_hidden()
    .child(words(t, repo, { size: "body", truncate: true, tone }))
    .when(Boolean(worktree), (el) => el.child(words(t, worktree, { size: "body", truncate: true, fixed: true, tone: worktreeTone })));

// Where a slot is, small: `repo@machine`, read as "this repo on this machine" the way `user@host` is, the @ a shade
// dimmer than the names. The repo keeps its width and the machine truncates; a slot on no machine shows its repo alone.
export const slotWhere = (t, repo, machine) =>
  h_flex().min_w(0).overflow_hidden()
    .child(words(t, repo, { size: "tiny", tone: "muted", fixed: true }))
    .when(Boolean(machine), (el) => el
      .child(words(t, "@", { size: "tiny", tone: "dim", fixed: true }))
      .child(words(t, machine, { size: "tiny", tone: "muted", truncate: true })));

// A slot's status as a glyph: working spins, landed is a check, one not started a dim ring.
export function slotGlyph(t, status) {
  if (status === "working") return spinner(t);
  if (status === "landed") return icon(t, "mods/workspace-chrome/check.svg", { tone: "done" });
  if (status === "failed") return dot(t, "blocked");
  return dot(t, "dim", { ring: true });
}

// A file's glyph in a list.
export const fileGlyph = (t) => icon(t, "mods/files/file.svg");

// A document of an issue to open, wherever a row names one: its glyph and name as a chip, in the accent while it waits
// on the user's review.
export const docChip = (t, id, name, onClick, { on = false, tooltip = null } = {}) => linkChip(t, id, name, onClick, { glyph: fileGlyph(t), on, tooltip });

// Something waiting on the user, at the top of a view: what it is, and what they can do.
export const callout = (t, id, s, actions = []) =>
  surface(h_flex().id(id).w_full().min_w(0).mt(8).px(10).py(8).gap(10).items_center(), t, "warn")
    .child(words(t, s, { grow: true }))
    .children(actions.filter(Boolean));

// A decision before something is removed: what it is (`title`), each thing it touches (`lines`), what each choice
// does (`about`), and the choices, as buttons.
export const decision = (t, id, { title, lines = [], about: what, buttons = [] }) =>
  surface(v_flex().id(id).w_full().min_w(0).gap(10).mt(10).p(14), t, "card")
    .child(words(t, title, { size: "heading" }))
    .children(lines.map((l) => words(t, l)))
    .when(Boolean(what), (el) => el.child(words(t, what, { tone: "dim" })))
    .child(h_flex().gap(8).pt(4).children(buttons.filter(Boolean)));

// One of a machine's resources: its name, a meter of how much is used with the throttle's lower and upper limits
// marked on it, and what's left, in one line.
export const statRow = (t, id, { name, used, value, marks = [], tone }) =>
  h_flex().id(id).w_full().h(18).gap(8).items_center()
    .child(words(t, name, { size: "meta", tone: "dim", width: 52, truncate: true }))
    .child(meter(t, used, { marks, tone }))
    .child(words(t, value, { size: "meta", tone: "muted", width: 100, truncate: true }));

// A machine and its resources, as a compact card: its name, how it stands (a badge), a word on the right, then a
// line per resource.
export const machineCard = (t, id, { name, badge: b, detail, rows }) =>
  surface(v_flex().id(id).w_full().min_w(0).gap(4).px(10).py(8), t, "card")
    .child(h_flex().w_full().gap(8).items_center().pb(2)
      .child(words(t, name, { size: "body", weight: "medium", truncate: true }))
      .when(Boolean(b), (el) => el.child(b))
      .child(div().flex_1())
      .when(Boolean(detail), (el) => el.child(words(t, detail, { size: "meta", tone: "dim", fixed: true }))))
    .children(rows);

// A box of words and actions inside a view (a question about a setting, a code to paste): `tone` card or info.
export const panel = (t, id, children, { tone = "card" } = {}) => surface(v_flex().id(id).w_full().min_w(0).p(12).gap(8), t, tone).children(children.filter(Boolean));

// A command to run, in the terminal's font on a sunk box, with Copy.
export const command = (t, id, cmd, copy) =>
  surface(h_flex().min_w(0).px(8).py(5).gap(8).items_start(), t, "inset")
    .child(words(t, cmd, { size: "meta", mono: true, grow: true }))
    .when(Boolean(copy), (el) => el.child(copy));

// A diff of two texts on a sunk box: removed red, added green, the rest plain (`diff.js` `lineDiff`'s lines), only the
// lines in sight drawn; `id` the list's.
export const diffView = (t, id, lines) => surface(v_flex().id(`${id}-box`).min_w(0).py(5).overflow_hidden(), t, "inset").child(diffLines(t, id, lines));

// A composer pinned to a panel's foot, as Changes' commit bar: a field and its button.
export const composer = (t, id, input, focused, label_, onClick, { enabled = true } = {}) =>
  surface(h_flex().flex_none().p(10).gap(8), t, "foot")
    .child(inputField(t, `${id}-field`, input, { focused }))
    .child(button(t, id, label_, onClick, { kind: "primary", disabled: !enabled }));

// A message or comment in a conversation: who (and about what), when, and what it says; `strong` for one to the
// user, `extra` beside its time (a badge).
export const messageRow = (t, who, when, s, { strong = false, extra = null } = {}) =>
  v_flex().w_full().min_w(0).px(2).py(5).gap(2)
    .child(h_flex().gap(8).items_center()
      .child(words(t, who, { size: "meta", tone: strong ? "foreground" : "muted", weight: "medium", truncate: true, grow: true }))
      .when(Boolean(extra), (el) => el.child(extra))
      .child(words(t, when, { size: "tiny", tone: "dim", fixed: true })))
    .child(text(t, s));

// A settings section in the left list: its icon and name, highlighted while it shows.
export const navItem = (t, id, path, title, on, onClick) =>
  surface(h_flex().id(id).gap(10).px(10).py(7).items_center(), t, "row", { selected: on, onClick })
    .child(icon(t, path, { size: "list", tone: on ? "accent" : "dim" }))
    .child(words(t, title, { size: "nav", tone: on ? "foreground" : "muted", grow: true }));

// A problem and how to fix it: its dot (red an error, else a note), what's wrong, the fix, and a command for it.
export const problem = (t, id, { error, say, fix, cmd }) =>
  surface(v_flex().id(id).w_full().min_w(0).p(10).gap(5), t, "card")
    .child(h_flex().gap(8).items_start().child(div().mt(5).child(dot(t, error ? "blocked" : t.idle ? "idle" : "dim"))).child(words(t, say, { grow: true })))
    .child(div().w_full().min_w(0).pl(15).child(words(t, fix, { size: "small", tone: "muted" })))
    .when(Boolean(cmd), (el) => el.child(div().ml(15).child(cmd)));

// A picker anchored below `trigger` while open: what's typed to search, then its options in groups, each under its
// icon and title ({ icon, title, options: [{ id, name, detail, onPick }] }), the `highlight`th option (counted across
// groups) the one Enter picks. Matching is the caller's: it gives the groups as they match.
export function picker(t, id, trigger, { open, handle, query, groups, highlight = 0, onKey, onDismiss }) {
  let n = 0;
  const list = groups.length
    ? groups.flatMap((g) => [pickerHeading(t, g.icon, g.title), ...g.options.map((o) => pickerOption(t, `${id}-${o.id}`, o.name, o.detail, o.onPick, n++ === highlight))])
    : [div().px(10).py(8).child(words(t, "Nothing matches.", { size: "small", tone: "dim" }))];
  return anchored(id, trigger, open ? pickerFrame(t, `${id}-frame`, handle, query, list, { onKey, onDismiss }) : null);
}

// One line of a form: what it asks, the control, and a dim hint under it.
export const formRow = (t, title, control, hint = null) =>
  v_flex().w_full().min_w(0).gap(4)
    .child(words(t, title, { size: "meta", tone: "dim", weight: "medium" }))
    .child(control)
    .when(Boolean(hint), (el) => el.child(words(t, hint, { size: "meta", tone: "dim" })));
