import { el } from "./gpui-kit.js";

export const v_flex = () => el();
export const h_flex = () => el();
export const Input = { new: () => el() };
export const Editor = { new: () => el() };
export const TextView = { markdown: (_id, text) => el().child(text) };
export const Scrollbar = { vertical: () => el() };
export class InputState {
  static new({ value = "", placeholder = "" } = {}) {
    const s = new InputState();
    s._value = value;
    s.placeholder = placeholder;
    s._on = {};
    return s;
  }
  value() { return this._value; }
  set_value(v) { this._value = v; }
  on(ev, fn) { this._on[ev] = fn; }
  focus() {}
  // Typed where the cursor is: here, after what's there.
  replace(text) { this._value += text; }
}
// A textarea's state is an input's, with rows.
export class TextareaState extends InputState {
  static new(options = {}) {
    return Object.assign(new TextareaState(), InputState.new(options), { rows: options.rows ?? 1 });
  }
}
export const Textarea = { new: () => el() };
// An editor's state: its text, as Herdr's has it.
export const EditorState = {
  new: ({ value = "" } = {}) => {
    let text = value;
    return { value: () => text, set_value: (v) => { text = v; } };
  },
};
