// The UI's first layer: every measure the mod draws with, taken from Herdr's own mods, and nothing else. Drawing
// is ui-controls.js (built from these alone), then ui.js (built from controls); views only lay those out.

// Text sizes, by use.
export const TYPE = {
  display: 20, // a code to read off the screen
  title: 15, // a dialog's title
  nav: 13.5, // a settings section in its list
  heading: 14, // a setting's name
  body: 13, // a dialog's and panel's text
  intro: 12.8, // what a dialog is for
  text: 12.5, // a paragraph or a message
  small: 12, // a note, a detail
  meta: 11.5, // a section label, a time, a status word
  tiny: 11, // a count, a key hint
  badge: 10.5,
};

// Line heights for text that wraps, by size.
export const LINE = { intro: "19px", text: "18px", small: "17px", meta: "16px" };

// Buttons, in Herdr's two sizes: a dialog's (confirm, machine-add) and a panel's or row's (the tab bar's Files and
// Changes, exactly); and an icon's alone, a square (`w`), as Herdr's chrome, tabs and spaces draw theirs.
export const BUTTON = {
  dialog: { h: 34, px: 14, gap: 6, radius: 8, type: "text", icon: 14 },
  panel: { h: 26, px: 8, gap: 5, radius: 6, type: "small", icon: 14 },
  icon: { h: 26, w: 26, px: 0, gap: 0, radius: 6, type: "small", icon: 14 },
};
// Between buttons side by side, as Herdr's tab bar spaces its own.
export const BUTTONS_GAP = 3;

// Corner rounding, by what's rounded.
export const RADIUS = { frame: 10, card: 8, row: 7, chip: 12, badge: 5, key: 5, check: 4 };

// Fields and rows.
export const FIELD = { dialog: { h: 34, px: 10, radius: 8, type: "body" }, panel: { h: 28, px: 8, radius: 7, type: "text" } };
export const ROW = { panel: 28, list: 40, slot: 30, slotTwoLines: 44 };
// How far a row nested in another is set in, per level (a Runbook's tasks under it).
export const INDENT = 16;
// The least width a task's text keeps on its row before its buttons go on to a line below.
export const STEP_TEXT = 60;
// The width of a short bar of progress on a row.
export const BAR_W = 46;
// A text area: its padding and height; a screenshot shown in a form: its greatest height, rounding and its remove button's size.
export const AREA = { p: 10, h: 130 };
// A searchable picker anchored to a field (Herdr's font picker), and a reference drawn as a pill in a field.
export const PICKER = { w: 380, h: 260, pad: 4, radius: 8, rowPx: 10, rowPy: 5, rowRadius: 6, searchPx: 12, searchPy: 8 };
export const PILL = { px: 5, radius: 4 };
export const SHOT = { h: 150, radius: 6, close: 20, closeRadius: 10, closeAt: 4 };

export const ICON = { row: 16, list: 15, header: 14, small: 12, tiny: 11, crown: 10 };

// How far the crown on a group's lead's icon sits out past the icon's top right corner.
export const CROWN_OUT = 5;
// How far an icon button's count sits out past its top right corner.
export const COUNT_OUT = 6;

// A status dot.
export const DOT = 7;

// A checkbox: its box, and the check drawn in it.
export const CHECK = { box: 16, icon: 11 };

// A color swatch, as Herdr's space menu draws them: its cell, the color's square in it, their rounding.
export const SWATCH = { cell: 28, mark: 16, cellRadius: 5, markRadius: 4, icon: 11 };

// A grid of icons to pick from: cells across a dialog's width, rows shown before it scrolls, and the gap between cells.
export const ICON_GRID = { columns: 16, rows: 6, gap: 3 };

// Hover: a filled control fades, an outlined or quiet one takes the hover color.
export const FADE = 0.88;

// A row being dragged: how far it fades while it's lifted; and the line marking where it will land, its thickness.
export const LIFTED = 0.4;
export const DROP_LINE = 2;

// Text colors by name, from the theme: what each tone means.
export const TONES = ["foreground", "muted", "dim", "blocked", "accent", "done", "working"];

// A meter's bar: its height, and how far a limit's mark stands out above and below it.
export const METER = { h: 4, mark: 3 };

// A diff's line: the width of each of its two line numbers and of its +/- sign, its padding and the gap between them;
// its one height, as Herdr's Changes gives its rows (1.8 of the text's size), and a character's width in mono at that
// size (0.64 of it); and the most its box grows to before it scrolls.
export const DIFF = { number: 30, sign: 14, px: 8, gap: 6, row: 21, char: 7.4, max: 420 };

// Code shown read-only (a script's content): its rows' height and the most it grows to before scrolling.
export const CODE = { font: 12.5, row: 19, pad: 10, max: 420 };
