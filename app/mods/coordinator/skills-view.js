// Settings, Skills: what the hub installs for Claude on every machine under it (npx skills sources and plugins),
// how each machine has them, and what ships with Coordinator. Read from the hub (hub-skills.js), again every few
// seconds while anything is installing.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { hubs } from "./store.js";
import { skillsOf, addSkills, removeSkills } from "./hub-skills.js";
import { about, listRow, link, field, smallButton, note, progress } from "./ui.js";

const KIND = { npx: "npx skills", plugin: "plugin" };
const STATE = { ok: "has it", installing: "installing…", missing: "not yet", failed: "failed" };
const POLL_MS = 3000;

export class SkillsSettings {
  constructor(cx) {
    this.data = null;
    this.error = null;
    this.busy = null;
    this.done = null;
    this.focused = false;
    this.draft = InputState.new({ placeholder: "org/repo for npx skills, or plugin@org/marketplace-repo" });
    this.draft.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.draft.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.draft.on("submit", (_e, cx) => this.add(cx));
    this.draft.on("change", (_e, cx) => cx.notify());
    cx.timer.every(POLL_MS, (cx) => {
      if (this.installing()) this.read(cx);
    });
    this.read(cx);
  }

  hub() {
    return hubs()[0] ?? null;
  }

  installing() {
    return (this.data?.installs ?? []).some((i) => Object.values(i.machines).some((m) => m.state === "installing"));
  }

  // The groups profiles pick from, as the hub has them; [] until read.
  groups() {
    return this.data?.groups ?? [];
  }

  // How many groups profiles pick from.
  count() {
    return this.data ? this.data.groups.length : undefined;
  }

  read(cx) {
    const hub = this.hub();
    if (!hub?.online) return;
    cx.spawn(async (cx) => {
      try {
        this.data = await skillsOf(hub.machine);
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  act(cx, label, work, said) {
    if (this.busy) return;
    this.busy = label;
    this.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work();
        this.done = { ok: true, message: said };
        this.data = await skillsOf(this.hub().machine);
      } catch (e) {
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      this.busy = null;
      cx.notify();
    });
  }

  add(cx) {
    const source = this.draft.value().trim();
    if (!source) return;
    this.act(cx, `Adding ${source}…`, async () => {
      await addSkills(this.hub().machine, source);
      this.draft.set_value("");
    }, `${source} is installing on every machine.`);
  }

  remove(cx, source) {
    this.act(cx, `Removing ${source}…`, () => removeSkills(this.hub().machine, source), `${source} is coming off every machine.`);
  }

  machinesLine(t, machines) {
    return h_flex().gap(10).flex_wrap().children(Object.entries(machines).map(([m, s]) =>
      div().text_size(11.5).text_color(s.state === "failed" ? t.blocked : s.state === "ok" ? t.dim : t.muted).child(`${m}: ${s.state === "failed" ? `${STATE.failed}, ${s.error}` : STATE[s.state] ?? s.state}`)));
  }

  render(t) {
    const hub = this.hub();
    const d = this.data;
    const body = v_flex().w_full()
      .child(about(t, "Installed for Claude on every machine under the hub, the hub's own included, and on each machine switched on later. An agent sees only the skills its profiles pick, from these groups."));
    if (!hub) return body.child(note(t, "No hub yet: pick one in Settings, Hub."));
    if (!d) return body.child(note(t, this.error ?? (hub.online ? "Reading…" : "The hub is out of reach."), this.error ? t.blocked : t.dim));
    return body
      .child(div().pt(8).pb(4).text_size(12).font_medium().text_color(t.dim).child("Shipped with Coordinator"))
      .children(d.shipped.map((g) => listRow(t, `sk-group-${g.name}`, { icon: "mods/coordinator/skills.svg", name: g.title, detail: `${g.skills.length} skills · ${g.name === "default" ? "given to every agent, unless a repo turns them off" : "given only where a profile picks them"}` })))
      .child(div().pt(14).pb(4).text_size(12).font_medium().text_color(t.dim).child("Installed on every machine"))
      .children(d.installs.length ? d.installs.map((i) => v_flex().id(`sk-install-${i.source}`).py(8).gap(4).border_b(1).border_color(t.border)
        .child(h_flex().gap(10).items_center()
          .child(div().flex_none().text_size(13).text_color(t.foreground).child(i.source))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child([KIND[i.kind], i.group ? `${i.skills} skills · group ${i.group}` : null].filter(Boolean).join(" · ")))
          .child(link(t, `sk-remove-${i.source}`, "Remove", (_e, cx) => this.remove(cx, i.source), { size: 12 })))
        .child(this.machinesLine(t, i.machines))) : [note(t, "Nothing installed yet.")])
      .child(h_flex().pt(12).gap(8).items_center()
        .child(div().flex_1().min_w(0).child(field(t, Input.new(this.draft), this.focused)))
        .child(smallButton(t, "sk-add", "Install everywhere", (cx) => this.add(cx), { strong: Boolean(this.draft.value().trim()) })))
      .child(div().pt(6).text_size(11.5).line_height("16px").text_color(t.dim).child("npx skills: anything npx skills add takes, such as seanodell/common-skills. A plugin: its name, @, and its marketplace's repo, such as widgetco@Widgetco/widgetco-skills."))
      .when(Boolean(progress(t, this.busy, this.done)), (el) => el.child(div().pt(8).child(progress(t, this.busy, this.done))));
  }
}
