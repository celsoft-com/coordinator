// A repo's Repo Secrets edited from a view (a repo's Configure, the Slot view of any of its slots): each name with its
// state, a field for a new value (never the old one) and a remove, and a row to add a name; Save sends what was typed
// and removed. Values go only to the hub, never back; reading and writing is hub-secrets.js's. Then the managed scripts
// it owns (shared/feature-scripts.js, from State), the only scripts that run with secrets, any repo's slot running one
// with its own repo's: each one waiting for review shown whole, with what it does, the arguments it takes and the
// secret names it uses, for the user to approve exactly that content or decline it.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { secretsOf, setSecrets } from "./hub-secrets.js";
import { changeFeature } from "./hub-features.js";
import { hubState } from "./hub-state.js";
import { usesOf } from "./shared/feature-scripts.js";
import { words, button, field, badge, iconButton } from "./ui-controls.js";
import { sectionHeading, progress, note, command } from "./ui.js";

const STATE = { filled: ["Filled", "success"], empty: ["Empty", "warning"], missing: ["Missing", "danger"] };

export class SecretsEditor {
  constructor(id) {
    this.id = id;
    this.target = null;
    this.view = null;
    this.inputs = {};
    this.removing = new Set();
    this.focused = null;
    this.busy = null;
    this.done = null;
  }

  input(key, placeholder, masked = true) {
    const s = InputState.new({ value: "", placeholder, masked });
    s.on("focus", (_e, cx) => { this.focused = key; cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focused === key) this.focused = null; cx.notify(); });
    return s;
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
    this.removing = new Set();
    this.inputs = Object.fromEntries(view.keys.map((k) => [k.name, this.input(k.name, k.state === "filled" ? "New value (kept as it is when blank)" : "Value")]));
    this.newName = this.input("+name", "NEW_NAME", false);
    this.newValue = this.input("+value", "Its value");
  }

  changes() {
    const out = Object.fromEntries(Object.entries(this.inputs).map(([n, s]) => [n, s.value()]).filter(([n, v]) => v !== "" && !this.removing.has(n)));
    const name = this.newName?.value().trim();
    if (name) out[name] = this.newValue.value();
    for (const n of this.removing) out[n] = null;
    return out;
  }

  save(cx) {
    const values = this.changes();
    const names = Object.keys(values);
    if (!names.length || this.busy) return;
    this.busy = "Saving…";
    this.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        this.show(await setSecrets(this.target, values));
        const set = names.filter((n) => values[n] !== null);
        const removed = names.filter((n) => values[n] === null);
        this.done = { ok: true, message: [set.length ? `Saved ${set.join(", ")}.` : "", removed.length ? `Removed ${removed.join(", ")}.` : ""].filter(Boolean).join(" ") };
      } catch (e) {
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      this.busy = null;
      cx.notify();
    });
  }

  // A managed script approved, declined or removed, as the user.
  decide(cx, what, change) {
    if (this.busy) return;
    this.busy = `${what}…`;
    this.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await changeFeature("scripts", this.target, change);
        this.done = { ok: true, message: `${what} done.` };
      } catch (e) {
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      this.busy = null;
      cx.notify();
    });
  }

  scripts(t) {
    const items = hubState()?.repoPlugins?.[this.target.split("/").pop()]?.plugins?.scripts?.items ?? [];
    const names = (this.view?.keys ?? []).map((k) => k.name);
    const body = v_flex().w_full().pt(16).child(sectionHeading(t, "Managed scripts"))
      .child(note(t, "This repo's, the only scripts that run with secrets: any repo's slot runs one, exactly as the content you approved, with that repo's own secrets and any arguments. An agent proposes one, and any change to it waits for you again."));
    if (!items.length) return body.child(note(t, "None yet."));
    return body.children(items.map((s) => {
      const p = s.proposed;
      const head = h_flex().w_full().py(4).gap(10).items_center()
        .child(words(t, s.name, { width: 170, fixed: true, truncate: true, mono: true, size: "small" }))
        .child(div().w(110).flex_none().child(p ? badge(t, s.approved ? "Change waits" : "Waits for you", "warning") : badge(t, "Approved", "success")))
        .child(words(t, (p ?? s.approved).path, { grow: true, truncate: true, mono: true, size: "small", tone: "dim" }))
        .when(!p, (el) => el.child(iconButton(t, `${this.id}-script-remove-${s.name}`, "mods/coordinator/trash.svg", `Remove ${s.name}`, (cx) => this.decide(cx, `Removing ${s.name}`, { remove: s.name }))));
      const what = (p ?? s.approved).description;
      if (!p) return what ? v_flex().w_full().child(head).child(words(t, what, { size: "small", tone: "dim" })) : head;
      const uses = usesOf(p.content, names, p.path);
      return v_flex().w_full().gap(6).pb(8).child(head)
        .when(Boolean(what), (el) => el.child(words(t, what, { size: "small" })))
        .child(words(t, `Proposed by ${p.by ?? "the user"}${s.approved ? `, replacing what you approved (${s.approved.path})` : ""}. ${uses.length ? `It uses ${uses.join(", ")}.` : "It uses no secrets."} ${p.args ? `It takes ${p.args}.` : "It names no arguments."} Approving lets any repo's slot run it with that repo's secrets and any arguments.`, { size: "small", tone: "dim" }))
        .child(command(t, `${this.id}-script-content-${s.name}`, p.content))
        .child(h_flex().gap(8)
          .child(button(t, `${this.id}-script-approve-${s.name}`, "Approve", (cx) => this.decide(cx, `Approving ${s.name}`, { approve: { name: s.name, hash: p.hash } }), { kind: "primary" }))
          .child(button(t, `${this.id}-script-decline-${s.name}`, "Decline", (cx) => this.decide(cx, `Declining ${s.name}`, { decline: s.name }))));
    }));
  }

  toggleRemove(cx, name) {
    if (this.removing.has(name)) this.removing.delete(name);
    else this.removing.add(name);
    cx.notify();
  }

  render(t, { heading = true } = {}) {
    const v = this.view;
    const body = v_flex().w_full().when(heading, (el) => el.child(sectionHeading(t, "Secrets")));
    if (!v) return body.child(note(t, "Reading…"));
    return body
      .child(note(t, `${this.target}'s, kept by the hub: no agent is ever given a value, and only the managed scripts below run with them.`))
      .children(v.keys.map((k) => h_flex().w_full().py(4).gap(10).items_center()
        .child(words(t, k.name, { width: 170, fixed: true, truncate: true, mono: true, size: "small" }))
        .child(div().w(70).flex_none().child(this.removing.has(k.name) ? badge(t, "Removing", "danger") : badge(t, ...STATE[k.state])))
        .child(field(t, Input.new(this.inputs[k.name]), this.focused === k.name).flex_1())
        .child(k.state === "missing" ? div().w(24).flex_none() : iconButton(t, `${this.id}-remove-${k.name}`, "mods/coordinator/trash.svg", this.removing.has(k.name) ? "Keep it" : `Remove ${k.name}`, (cx) => this.toggleRemove(cx, k.name)))))
      .child(h_flex().w_full().py(4).gap(10).items_center()
        .child(div().w(170).flex_none().child(field(t, Input.new(this.newName), this.focused === "+name")))
        .child(div().w(70).flex_none())
        .child(field(t, Input.new(this.newValue), this.focused === "+value").flex_1())
        .child(div().w(24).flex_none()))
      .child(h_flex().pt(6).gap(10).items_center()
        .child(button(t, `${this.id}-save`, "Save", (cx) => this.save(cx), { kind: "primary" }))
        .child(words(t, "Values are kept by the hub, never shown.", { size: "meta", tone: "dim" })))
      .when(Boolean(progress(t, this.busy, this.done)), (el) => el.child(div().pt(6).child(progress(t, this.busy, this.done))))
      .child(this.scripts(t));
  }
}
