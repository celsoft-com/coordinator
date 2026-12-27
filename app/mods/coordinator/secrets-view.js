// The hub's secrets edited (feature-secrets.js): each name with its state, a masked field for a new value (never the old
// one; a paste of several lines refused) and a remove, and a row to add a name. A name repos had different values for has
// a button per value in place of its field, the user picking the one to keep. Save sends what was typed; the trash, and
// a pick, act on their one name once the user confirms it under the row, leaving what's typed in the others. Values go
// only to the hub, never back; reading and writing is hub-secrets.js's.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { fieldState } from "./drafts.js";
import { secretsOf, setSecrets, keepSecret } from "./hub-secrets.js";
import { words, button, field, badge, iconButton } from "./ui-controls.js";
import { progress, note, decision } from "./ui.js";

// Whether a field's text went from `was` to `now` by the text `added` put in it at one place.
const pasted = (was, now, added) => {
  for (let at = now.indexOf(added); added && at >= 0; at = now.indexOf(added, at + 1))
    if (was.startsWith(now.slice(0, at)) && was.slice(at).endsWith(now.slice(at + added.length))) return true;
  return false;
};

const STATE = { filled: ["Filled", "success"], empty: ["Empty", "warning"], missing: ["Missing", "danger"], differs: ["Pick one", "warning"] };
const both = (repos) => (repos.length > 1 ? `${repos.slice(0, -1).join(", ")} and ${repos.at(-1)}` : repos[0]);

export class SecretsEditor {
  constructor(id) {
    this.id = id;
    this.view = null;
    this.inputs = {};
    // What the user is asked to confirm of a name: removing it, or keeping one of its values, the one `keep` (the repos
    // that had it): { name, declared, keep?, busy, done }, or null.
    this.asked = null;
    this.focused = null;
    // The value field that refused a paste, and why: { key, message }, or null.
    this.refused = null;
    this.busy = null;
    this.done = null;
  }

  input(key, placeholder, masked = true) {
    const s = fieldState(key, InputState, { value: "", placeholder, masked });
    s.on("focus", (_e, cx) => { this.focused = key; cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focused === key) this.focused = null; cx.notify(); });
    if (masked) this.refusePastedLines(key, s);
    return s;
  }

  // Herdr masks only a one-line field, and drops the line breaks of what's pasted into one, so a paste of several lines
  // is taken back out: saved joined, a private key would be broken without a word.
  refusePastedLines(key, s) {
    let was = "";
    s.on("change", (_e, cx) => {
      const lines = (cx.read_from_clipboard() ?? "").trim().split(/\r?\n/).length;
      if (this.refused?.key === key) this.refused = null;
      if (lines > 1 && pasted(was, s.value(), cx.read_from_clipboard().replaceAll("\n", ""))) {
        s.set_value(was);
        this.refused = { key, message: `Not pasted: it has ${lines} lines, and this field holds one, so its line breaks would be lost.` };
      }
      was = s.value();
      cx.notify();
    });
  }

  refusal(t, key) {
    return this.refused?.key === key ? [div().id(`${this.id}-refused-${key}`).w_full().child(note(t, this.refused.message, "blocked"))] : [];
  }

  valueInput({ name, state }) {
    return this.input(name, state === "filled" ? "New value (kept as it is when blank)" : "Value");
  }

  // Reads the names afresh, with an empty field for each.
  load(cx) {
    this.view = null;
    this.done = null;
    cx.spawn(async (cx) => {
      try {
        this.show(await secretsOf());
      } catch (e) {
        this.view = { keys: [] };
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  show(view) {
    this.view = view;
    this.asked = null;
    this.refused = null;
    this.inputs = Object.fromEntries(view.keys.map((k) => [k.name, this.valueInput(k)]));
    this.newName = this.input("+name", "NEW_NAME", false);
    this.newValue = this.input("+value", "Its value");
  }

  changes() {
    const out = Object.fromEntries(Object.entries(this.inputs).map(([n, s]) => [n, s.value()]).filter(([, v]) => v !== ""));
    const name = this.newName?.value().trim();
    if (name) out[name] = this.newValue.value();
    return out;
  }

  save(cx) {
    const values = this.changes();
    const names = Object.keys(values);
    if (!names.length || this.busy || this.asked?.busy) return;
    this.busy = "Saving…";
    this.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.show(await setSecrets(values));
        this.done = { ok: true, message: `Saved ${names.join(", ")}.` };
      } catch (e) {
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      this.busy = null;
      cx.notify();
    });
  }

  ask(cx, { name, declared }, keep = null) {
    if (this.busy || this.asked?.busy) return;
    this.asked = { name, declared, keep, busy: null, done: null };
    this.done = null;
    cx.notify();
  }

  // Does what was asked of its one name: only its row changes, so what's typed in the others stays.
  confirm(cx) {
    const { asked } = this;
    if (!asked || asked.busy || this.busy) return;
    const { name, keep } = asked;
    asked.busy = keep ? `Keeping ${both(keep)}'s ${name}…` : `Removing ${name}…`;
    asked.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.view = keep ? await keepSecret(name, keep[0]) : await setSecrets({ [name]: null });
        this.inputs = Object.fromEntries(this.view.keys.map((k) => [k.name, (k.name !== name && this.inputs[k.name]) || this.valueInput(k)]));
        this.asked = null;
        this.done = { ok: true, message: keep ? `Kept ${both(keep)}'s ${name}.` : `Removed ${name}.` };
      } catch (e) {
        asked.busy = null;
        asked.done = { ok: false, message: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  confirmation(t) {
    const { name, declared, keep, busy, done } = this.asked;
    const said = progress(t, busy, done);
    return decision(t, `${this.id}-asked`, {
      title: keep ? `Keep ${both(keep)}'s ${name}, for every repo?` : `Remove ${name}, for every repo?`,
      about: keep
        ? "Its other values are deleted from the hub and can't be brought back."
        : `Its value is deleted from the hub and can't be brought back.${declared.length ? ` ${both(declared)} declare${declared.length > 1 ? "" : "s"} this name, so it stays listed as Missing.` : ""}`,
      buttons: busy ? [] : [
        button(t, `${this.id}-asked-yes`, keep ? "Keep it" : "Remove", (cx) => this.confirm(cx), { kind: "secondary" }),
        button(t, `${this.id}-asked-no`, "Cancel", (cx) => {
          this.asked = null;
          cx.notify();
        }, { kind: "quiet" }),
      ],
    }).when(Boolean(said), (el) => el.child(said));
  }

  // A button per value of a name repos had different values for.
  picks(t, k) {
    return v_flex().flex_1().min_w(0).gap(4)
      .child(h_flex().gap(8).flex_wrap().children(k.from.map((repos) => button(t, `${this.id}-keep-${k.name}-${repos[0]}`, `Keep ${both(repos)}'s`, (cx) => this.ask(cx, k, repos), { kind: "secondary" }))))
      .child(words(t, `${both(k.from.flat())} had different values. Scripts run without it until you pick.`, { size: "meta", tone: "dim" }));
  }

  row(t, k) {
    const differs = k.state === "differs";
    return h_flex().w_full().py(4).gap(10).items_center()
      .child(words(t, k.name, { width: 170, fixed: true, truncate: true, mono: true, size: "small" }))
      .child(div().w(70).flex_none().child(badge(t, ...STATE[k.state])))
      .child(differs ? this.picks(t, k) : field(t, Input.new(this.inputs[k.name]), this.focused === k.name).flex_1())
      .child(k.state === "missing" || differs ? div().w(24).flex_none() : iconButton(t, `${this.id}-remove-${k.name}`, "mods/coordinator/trash.svg", `Remove ${k.name}`, (cx) => this.ask(cx, k)));
  }

  render(t) {
    const v = this.view;
    const body = v_flex().w_full();
    if (!v) return body.child(note(t, "Reading…"));
    return body
      .child(note(t, "One list for every repo. No agent is ever given a value: a script you approved gets the secrets it names, and nothing else."))
      .children(v.keys.flatMap((k) => [this.row(t, k), ...this.refusal(t, k.name), ...(this.asked?.name === k.name ? [this.confirmation(t)] : [])]))
      .child(h_flex().w_full().py(4).gap(10).items_center()
        .child(div().w(170).flex_none().child(field(t, Input.new(this.newName), this.focused === "+name")))
        .child(div().w(70).flex_none())
        .child(field(t, Input.new(this.newValue), this.focused === "+value").flex_1())
        .child(div().w(24).flex_none()))
      .children(this.refusal(t, "+value"))
      .child(h_flex().pt(6).gap(10).items_center()
        .child(button(t, `${this.id}-save`, "Save", (cx) => this.save(cx), { kind: "primary" }))
        .child(words(t, "Values are kept by the hub, never shown.", { size: "meta", tone: "dim" })))
      .when(Boolean(progress(t, this.busy, this.done)), (el) => el.child(div().pt(6).child(progress(t, this.busy, this.done))));
  }
}
