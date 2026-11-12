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
}
export const EditorState = { new: ({ value = "" } = {}) => ({ value: () => value }) };
