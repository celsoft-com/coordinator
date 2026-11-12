// A .env.secrets edited from a view (the Slot view, Settings' Repos): each name with its state and a field for a
// new value, never the old one; Save writes the fields typed in. Reading and writing is hub-secrets.js's.

import { div } from "gpui-kit";
import { settings as appSettings } from "herdr";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { secretsOf, setSecrets } from "./hub-secrets.js";
import { sectionHeading, badge, field, smallButton, note, progress } from "./ui.js";

const STATE = { filled: ["Filled", "success"], empty: ["Empty", "warning"], missing: ["Missing", "danger"] };

export class SecretsEditor {
  constructor(id) {
    this.id = id;
    this.target = null;
    this.view = null;
    this.inputs = {};
    this.focused = null;
    this.busy = null;
    this.done = null;
  }

  // Reads a target's names afresh (a repo, or repo@track), with an empty field for each.
  load(cx, machine, target) {
    this.machine = machine;
    this.target = target;
    this.view = null;
    this.done = null;
    cx.spawn(async (cx) => {
      try {
        this.show(await secretsOf(machine, target));
      } catch (e) {
        this.view = { ignored: true, keys: [] };
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  show(view) {
    this.view = view;
    this.inputs = {};
    for (const k of view.keys) {
      const s = InputState.new({ value: "", placeholder: k.state === "filled" ? "New value (kept as it is when blank)" : "Value" });
      s.on("focus", (_e, cx) => { this.focused = k.name; cx.notify(); });
      s.on("blur", (_e, cx) => { if (this.focused === k.name) this.focused = null; cx.notify(); });
      this.inputs[k.name] = s;
    }
  }

  save(cx) {
    const values = Object.fromEntries(Object.entries(this.inputs).map(([n, s]) => [n, s.value()]).filter(([, v]) => v !== ""));
    if (!Object.keys(values).length || this.busy) return;
    this.busy = "Saving…";
    this.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.show(await setSecrets(this.machine, this.target, values));
        this.done = { ok: true, message: `Saved ${Object.keys(values).join(", ")}.` };
      } catch (e) {
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      this.busy = null;
      cx.notify();
    });
  }

  render(t, { heading = true } = {}) {
    const v = this.view;
    const body = v_flex().w_full().when(heading, (el) => el.child(sectionHeading(t, "Secrets")));
    if (!v) return body.child(note(t, "Reading…"));
    return body
      .when(!v.ignored, (el) => el.child(note(t, "git doesn't ignore .env.secrets here, so nothing is written to it: add it to the repo's .gitignore.", t.blocked)))
      .when(v.ignored && !v.keys.length, (el) => el.child(note(t, "None yet. Agents add the names their work needs (coord secrets add), and secrets.tmpl names a repo's.")))
      .children(v.keys.map((k) => h_flex().w_full().py(4).gap(10).items_center()
        .child(div().w(170).flex_none().min_w(0).truncate().font_family(appSettings().font_family ?? "JetBrains Mono").text_size(12).text_color(t.foreground).child(k.name))
        .child(div().w(70).flex_none().child(badge(t, ...STATE[k.state])))
        .child(field(t, Input.new(this.inputs[k.name]), this.focused === k.name).flex_1())))
      .when(v.ignored && v.keys.length > 0, (el) => el.child(h_flex().pt(6).gap(10).items_center()
        .child(smallButton(t, `${this.id}-save`, "Save", (cx) => this.save(cx), { strong: true }))
        .child(div().text_size(11.5).text_color(t.dim).child("Values are written, never shown."))))
      .when(Boolean(progress(t, this.busy, this.done)), (el) => el.child(div().pt(6).child(progress(t, this.busy, this.done))));
  }
}
