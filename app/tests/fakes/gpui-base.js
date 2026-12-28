import { el, uniform_list } from "./gpui-kit.js";

// A column and a row, each saying which it is (`flow`), so a test can lay out what's drawn (layout.js).
export const v_flex = () => Object.assign(el(), { flow: "column" });
export const h_flex = () => Object.assign(el(), { flow: "row" });
export const Input = { new: () => el() };
// An editor: its text drawn, its state kept to read (`.state`).
export const Editor = { new: (state) => Object.assign(el().child(state.value()), { state }) };
export const TextView = { markdown: (_id, text) => el().child(text) };
export const Scrollbar = { vertical: () => el() };
// A virtual list draws every row here, so a test reads them all, each keeping its key (rowKey) and the list marked
// `lazy` (Herdr draws only the rows in sight). As in Herdr, its renderer runs during layout: a handler there throws, and
// the list draws no rows at all, its error kept for the test.
export const v_virtual_list = (id, count, _height, key, render) => Object.assign(uniform_list(id, count, key, render), { lazy: true });
export class InputState {
  static new({ value = "", placeholder = "" } = {}) {
    const s = new InputState();
    s._value = value;
    s.placeholder = placeholder;
    s._on = {};
    return s;
  }
  value() { return this._value; }
  // Plain text, or { text, tokens } (a token's text is in the value, its range covering it), as Herdr's.
  set_value(v) {
    this._value = typeof v === "string" ? v : v.text;
    this._tokens = typeof v === "string" ? [] : v.tokens;
    this._sel = { start: this._value.length, end: this._value.length };
  }
  tokens() { return this._tokens ?? []; }
  selected_range() { return this._sel ?? { start: this._value.length, end: this._value.length }; }
  set_selected_range(r) { this._sel = r; }
  // Typed in place of the selection (the cursor), as Herdr's.
  replace(text) {
    const { start, end } = this.selected_range();
    this._value = this._value.slice(0, start) + text + this._value.slice(end);
    this._tokens = (this._tokens ?? []).map((t) => (t.range.start >= end ? { ...t, range: { start: t.range.start + text.length - (end - start), end: t.range.end + text.length - (end - start) } } : t));
    this._sel = { start: start + text.length, end: start + text.length };
  }
  // A token in place of the selection: its text typed, and kept as one.
  replace_with_token(token) {
    const { start } = this.selected_range();
    this.replace(token.text);
    this._tokens.push({ range: { start, end: start + token.text.length }, token });
  }
  // Masked only by this, as Herdr's: `InputState.new` takes no `masked`.
  set_masked(masked) { this.masked = masked; }
  on(ev, fn) { this._on[ev] = fn; }
  // The clipboard's text pasted, as Herdr pastes it: every line break dropped in a one-line field, one change event.
  paste(cx) {
    this.replace(this instanceof TextareaState ? cx.clipboard : cx.clipboard.replaceAll("\n", ""));
    this._on.change?.({}, cx);
  }
  focus() {}
}
// A textarea's state is an input's, with rows.
export class TextareaState extends InputState {
  static new(options = {}) {
    return Object.assign(new TextareaState(), InputState.new(options), { rows: options.rows ?? 1 });
  }
}
export const Textarea = { new: () => el() };
// An anchored surface: its trigger always drawn, its content (content(), kept as a child) only while given one.
export const Popup = { new: (id, trigger) => el().id(id).child(trigger) };
// An editor's state: its text, as Herdr's has it.
// Whether a view is drawing now: Herdr refuses an editor's state made then, as this does.
export const drawing = { now: false };
export const EditorState = {
  new: (options = {}) => {
    if (drawing.now) throw new Error("EditorState.new(...) cannot run during render; create state in init() or in an event handler and keep it on the view");
    let text = options.value ?? "";
    const s = { options, released: false, value: () => text, set_value: (v) => { text = v; }, release: () => { s.released = true; return true; } };
    return s;
  },
};
