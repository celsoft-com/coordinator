// A repo's Repo Secrets edited from a view (a repo's Configure, the Slot view of any of its slots): each name with its
// state, a masked field for a new value (never the old one; a paste of several lines refused) and a remove, and a row
// to add a name. Save sends what was typed; the trash removes its one name once the user confirms it under the row,
// leaving what's typed in the others. Values go only to the hub, never back; reading and writing is hub-secrets.js's.
// Then how many managed scripts it owns (shared/feature-scripts.js, from State), with a link to the Scripts popup
// (feature-scripts.js).

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { fieldState } from "./drafts.js";
import { secretsOf, setSecrets } from "./hub-secrets.js";
import { hubState } from "./hub-state.js";
import { openScripts } from "./feature-scripts.js";
import { words, button, field, badge, iconButton, link } from "./ui-controls.js";
import { sectionHeading, progress, note, decision } from "./ui.js";

// Whether a field's text went from `was` to `now` by the text `added` put in it at one place.
const pasted = (was, now, added) => {
  for (let at = now.indexOf(added); added && at >= 0; at = now.indexOf(added, at + 1))
    if (was.startsWith(now.slice(0, at)) && was.slice(at).endsWith(now.slice(at + added.length))) return true;
  return false;
};

const STATE = { filled: ["Filled", "success"], empty: ["Empty", "warning"], missing: ["Missing", "danger"] };

export class SecretsEditor {
  constructor(id) {
    this.id = id;
    this.target = null;
    this.view = null;
    this.inputs = {};
    // The name the user is asked to confirm removing: { name, declared, busy, done }, or null.
    this.removing = null;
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

  // Reads a repo's names afresh, with an empty field for each.
  load(cx, repo) {
    this.target = repo;
    this.view = null;
    this.done = null;
    cx.spawn(async (cx) => {
      try {
        this.show(await secretsOf(repo));
      } catch (e) {
        this.view = { keys: [] };
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  show(view) {
    this.view = view;
    this.removing = null;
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
    if (!names.length || this.busy || this.removing?.busy) return;
    this.busy = "Saving…";
    this.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.show(await setSecrets(this.target, values));
        this.done = { ok: true, message: `Saved ${names.join(", ")}.` };
      } catch (e) {
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      this.busy = null;
      cx.notify();
    });
  }

  // The repo's managed scripts, the only ones that run with secrets: how many it has, listed in the Scripts popup
  // (feature-scripts.js).
  scripts(t) {
    const items = (hubState()?.repoPlugins?.[this.target.split("/").pop()]?.plugins?.scripts?.items ?? []).filter((s) => s.approved);
    const said = items.length ? `${items.length} managed script${items.length === 1 ? "" : "s"}.` : "No managed scripts yet.";
    return v_flex().w_full().pt(16).child(sectionHeading(t, "Managed scripts"))
      .child(note(t, `The only scripts that run with secrets: any repo's slot runs one you approved with its own repo's secrets. ${said}`))
      .child(h_flex().px(8).child(link(t, `${this.id}-scripts`, "Open Scripts", () => openScripts())));
  }

  askRemove(cx, { name, declared }) {
    if (this.busy || this.removing?.busy) return;
    this.removing = { name, declared, busy: null, done: null };
    this.done = null;
    cx.notify();
  }

  // Removes the name asked about: only its row changes, so what's typed in the others stays.
  remove(cx) {
    const asked = this.removing;
    if (!asked || asked.busy || this.busy) return;
    const { name } = asked;
    asked.busy = `Removing ${name}…`;
    asked.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.view = await setSecrets(this.target, { [name]: null });
        this.inputs = Object.fromEntries(this.view.keys.map((k) => [k.name, (k.name !== name && this.inputs[k.name]) || this.valueInput(k)]));
        this.removing = null;
        this.done = { ok: true, message: `Removed ${name}.` };
      } catch (e) {
        asked.busy = null;
        asked.done = { ok: false, message: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  confirmation(t) {
    const { name, declared, busy, done } = this.removing;
    const said = progress(t, busy, done);
    return decision(t, `${this.id}-removal`, {
      title: `Remove ${name} from ${this.target}?`,
      about: `Its value is deleted from the hub and can't be brought back.${declared ? " The repo declares this name, so it stays listed as Missing." : ""}`,
      buttons: busy ? [] : [
        button(t, `${this.id}-removal-yes`, "Remove", (cx) => this.remove(cx), { kind: "secondary" }),
        button(t, `${this.id}-removal-no`, "Cancel", (cx) => {
          this.removing = null;
          cx.notify();
        }, { kind: "quiet" }),
      ],
    }).when(Boolean(said), (el) => el.child(said));
  }

  render(t, { heading = true } = {}) {
    const v = this.view;
    const body = v_flex().w_full().when(heading, (el) => el.child(sectionHeading(t, "Secrets")));
    if (!v) return body.child(note(t, "Reading…"));
    return body
      .child(note(t, `${this.target}'s, kept by the hub: no agent is ever given a value, and only the managed scripts below run with them.`))
      .children(v.keys.flatMap((k) => [h_flex().w_full().py(4).gap(10).items_center()
        .child(words(t, k.name, { width: 170, fixed: true, truncate: true, mono: true, size: "small" }))
        .child(div().w(70).flex_none().child(badge(t, ...STATE[k.state])))
        .child(field(t, Input.new(this.inputs[k.name]), this.focused === k.name).flex_1())
        .child(k.state === "missing" ? div().w(24).flex_none() : iconButton(t, `${this.id}-remove-${k.name}`, "mods/coordinator/trash.svg", `Remove ${k.name}`, (cx) => this.askRemove(cx, k))),
        ...this.refusal(t, k.name),
        ...(this.removing?.name === k.name ? [this.confirmation(t)] : [])]))
      .child(h_flex().w_full().py(4).gap(10).items_center()
        .child(div().w(170).flex_none().child(field(t, Input.new(this.newName), this.focused === "+name")))
        .child(div().w(70).flex_none())
        .child(field(t, Input.new(this.newValue), this.focused === "+value").flex_1())
        .child(div().w(24).flex_none()))
      .children(this.refusal(t, "+value"))
      .child(h_flex().pt(6).gap(10).items_center()
        .child(button(t, `${this.id}-save`, "Save", (cx) => this.save(cx), { kind: "primary" }))
        .child(words(t, "Values are kept by the hub, never shown.", { size: "meta", tone: "dim" })))
      .when(Boolean(progress(t, this.busy, this.done)), (el) => el.child(div().pt(6).child(progress(t, this.busy, this.done))))
      .child(this.scripts(t));
  }
}
