// What each section of Settings (settings-*-view.js) is built on: its fields, and its changes run one at a time by row,
// each written at once.

import { div } from "gpui-kit";
import { InputState } from "gpui-base";
import { fieldState } from "./drafts.js";
import { settings, writeLocal, publish, applyPanels } from "./store.js";
import { progress } from "./ui.js";

export class SettingsSection {
  constructor() {
    this.busy = {}; // by row id: what it's doing
    this.notes = {}; // by row id: { ok, message }
    this.focused = null;
  }

  // A text field that saves when it loses focus or on Enter.
  input(value, placeholder, id, save, name = id) {
    const state = fieldState(name, InputState, { value: value ?? "", placeholder });
    state.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
    state.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; save(cx); cx.notify(); });
    state.on("submit", (_e, cx) => save(cx));
    return state;
  }

  // Runs one change, showing it as busy on its row and any refusal under it.
  act(cx, id, label, work, done) {
    if (this.busy[id]) return;
    this.busy[id] = label;
    delete this.notes[id];
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await work(cx);
        const message = typeof done === "function" ? done(r) : done;
        if (message) this.notes[id] = { ok: true, message };
      } catch (e) {
        this.notes[id] = { ok: false, message: String(e?.message ?? e) };
      }
      delete this.busy[id];
      cx.notify();
    });
  }

  // What the change on row `id` is doing, or how it ended, drawn under it: given to its parent's `when`.
  ended(t, id) {
    const p = progress(t, this.busy[id], this.notes[id]);
    return [Boolean(p), (el) => el.child(div().pt(8).child(p))];
  }
}

// This computer's own settings changed: kept, told to every copy of the mod, and the panels put as they say.
export async function saveLocal(change) {
  const next = { ...settings(), ...change };
  await writeLocal(next);
  publish(next);
  applyPanels(next);
}
