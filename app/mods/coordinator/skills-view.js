// Settings, Skills: what the hub installs for Claude on every machine under it (npx skills sources and plugins),
// how each machine has them, and what ships with Coordinator. Read from the hub (hub-skills.js), again every few
// seconds while anything is installing.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { settings as appSettings } from "herdr";
import { hubs } from "./store.js";
import { skillsOf, addSkills, removeSkills } from "./hub-skills.js";
import { about, listRow, link, field, smallButton, note, progress, segmented } from "./ui.js";

const KIND = { npx: "npx skills", plugin: "plugin" };
// The commands each machine runs for an install, as skills.js runs them.
const commands = (kind, source) => {
  if (kind === "npx") return [`npx -y skills add ${source || "<source>"} -g -a claude-code -s '*' -y`];
  const [plugin, market] = source ? source.split("@") : ["<plugin>", "<marketplace repo>"];
  return [`claude plugin marketplace add ${market}`, `claude plugin install ${plugin}@<its marketplace name> --scope user`];
};
const STATE = { ok: "has it", installing: "installing…", missing: "not yet", failed: "failed" };
const POLL_MS = 3000;

export class SkillsSettings {
  constructor(cx) {
    this.data = null;
    this.error = null;
    this.busy = null;
    this.done = null;
    this.focused = false;
    // What's being added: an npx skills source, or a plugin from a marketplace; each its own fields.
    this.kind = "npx";
    this.draft = this.input("sk-source", "org/repo, or its GitHub URL");
    this.plugin = this.input("sk-plugin", "plugin name, such as widgetco");
    this.market = this.input("sk-market", "marketplace repo, such as Widgetco/widgetco-skills");
    cx.timer.every(POLL_MS, (cx) => {
      if (this.installing()) this.read(cx);
    });
    this.read(cx);
  }

  input(id, placeholder) {
    const s = InputState.new({ placeholder });
    s.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; cx.notify(); });
    s.on("submit", (_e, cx) => this.add(cx));
    s.on("change", (_e, cx) => cx.notify());
    return s;
  }

  hub() {
    return hubs()[0] ?? null;
  }

  // What's typed, as the hub takes it (org/repo, or plugin@org/repo), or "" while incomplete.
  typed() {
    if (this.kind === "npx") return this.draft.value().trim();
    const p = this.plugin.value().trim();
    const m = this.market.value().trim();
    return p && m ? `${p}@${m}` : "";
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
    const source = this.typed();
    if (!source) return;
    this.act(cx, `Adding ${source}…`, async () => {
      await addSkills(this.hub().machine, source);
      for (const s of [this.draft, this.plugin, this.market]) s.set_value("");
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
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child([i.kind === "plugin" ? `plugin ${i.plugin} from ${i.marketplace}` : KIND[i.kind], i.group ? `${i.skills} skills · group ${i.group}` : null].filter(Boolean).join(" · ")))
          .child(link(t, `sk-remove-${i.source}`, "Remove", (_e, cx) => this.remove(cx, i.source), { size: 12 })))
        .child(this.machinesLine(t, i.machines))) : [note(t, "Nothing installed yet.")])
      .child(div().pt(18).pb(6).text_size(12).font_medium().text_color(t.dim).child("Add one"))
      .child(segmented(t, "sk-kind", [["npx", "npx skills source"], ["plugin", "Plugin from a marketplace"]], this.kind, (v, cx) => { this.kind = v; cx.notify(); }))
      .child(div().pt(8).text_size(11.5).line_height("16px").text_color(t.dim).child(this.kind === "npx"
        ? "A repo of skills, as npx skills add takes it: seanodell/common-skills, mattpocock/skills."
        : "A Claude Code plugin: its name, and the GitHub repo of the marketplace it's in."))
      .child(h_flex().pt(8).gap(8).items_center()
        .children(this.kind === "npx"
          ? [div().flex_1().min_w(0).child(field(t, Input.new(this.draft), this.focused === "sk-source"))]
          : [div().w(200).flex_none().child(field(t, Input.new(this.plugin), this.focused === "sk-plugin")), div().flex_none().text_color(t.dim).child("@"), div().flex_1().min_w(0).child(field(t, Input.new(this.market), this.focused === "sk-market"))])
        .child(smallButton(t, "sk-add", "Install everywhere", (cx) => this.add(cx), { strong: Boolean(this.typed()) })))
      .child(div().pt(8).text_size(11.5).text_color(t.dim).child("Each machine runs, now and when it's switched on later:"))
      .children(commands(this.kind, this.typed()).map((c, n) => div().id(`sk-cmd-${n}`).pt(2).font_family(appSettings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.muted).child(c)))
      .when(Boolean(progress(t, this.busy, this.done)), (el) => el.child(div().pt(8).child(progress(t, this.busy, this.done))));
  }
}
