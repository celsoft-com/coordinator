// Settings, Skills: what the hub installs for Claude on every machine under it (npx skills sources and plugins),
// how each machine has them, and the groups profiles pick from. Sample data until it's wired.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { about, listRow, link, field, smallButton, note, progress } from "./ui.js";

const SAMPLE = {
  shipped: [
    { name: "default", title: "Default", skills: ["git-workflow", "github", "plan-page", "secrets", "writing-style"], about: "Given to every agent, unless a repo turns them off." },
    { name: "extra", title: "Extra", skills: ["artifacts", "github-actions", "markdown-review", "mise-usage", "plugin-authoring", "project-conventions", "questions", "serve", "skill-dependencies", "skill-maintenance", "ticketing"], about: "Given only where a profile picks them." },
  ],
  installs: [
    { kind: "npx", source: "seanodell/common-skills", group: "seanodell-common-skills", skills: 16, machines: { "2026-mac-mini": { state: "ok" }, "seans-mac-mini": { state: "ok" } } },
    { kind: "npx", source: "mattpocock/skills", group: "mattpocock-skills", skills: 6, machines: { "2026-mac-mini": { state: "ok" }, "seans-mac-mini": { state: "installing" } } },
    { kind: "plugin", source: "widgetco@Widgetco/widgetco-skills", group: "widgetco", skills: 7, machines: { "2026-mac-mini": { state: "ok" }, "seans-mac-mini": { state: "failed", error: "claude isn't installed there" } } },
  ],
};

// The groups a profile picks from, as each machine has them: the shipped ones, then one per install.
export const SAMPLE_GROUPS = [
  ...SAMPLE.shipped.map((g) => ({ name: g.name, title: `${g.title}, shipped`, skills: g.skills })),
  { name: "seanodell-common-skills", title: "seanodell/common-skills", skills: ["seanodell-herdr", "seanodell-mise", "seanodell-plan", "seanodell-secrets"] },
  { name: "mattpocock-skills", title: "mattpocock/skills", skills: ["code-review", "codebase-design", "domain-modeling", "grilling"] },
  { name: "widgetco", title: "widgetco@Widgetco/widgetco-skills", skills: ["widgetco-facts", "widgetco-onboard-member"] },
];

const KIND = { npx: "npx skills", plugin: "plugin" };
const STATE = { ok: "has it", installing: "installing…", failed: "failed" };

export class SkillsSettings {
  constructor(focus) {
    this.data = SAMPLE;
    this.sample = true;
    this.busy = null;
    this.done = null;
    this.focused = false;
    this.draft = InputState.new({ placeholder: "org/repo for npx skills, or plugin@org/marketplace-repo" });
    this.draft.on("focus", (_e, cx) => { this.focused = true; focus?.("sk-add"); cx.notify(); });
    this.draft.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.draft.on("change", (_e, cx) => cx.notify());
  }

  machinesLine(t, machines) {
    return h_flex().gap(10).flex_wrap().children(Object.entries(machines).map(([m, s]) =>
      div().text_size(11.5).text_color(s.state === "failed" ? t.blocked : s.state === "ok" ? t.dim : t.muted).child(`${m}: ${s.state === "failed" ? `${STATE.failed}, ${s.error}` : STATE[s.state]}`)));
  }

  // How many groups profiles pick from.
  count() {
    return this.data.shipped.length + this.data.installs.length;
  }

  render(t) {
    const d = this.data;
    return v_flex().w_full()
      .when(this.sample, (el) => el.child(div().pb(6).text_size(11.5).text_color(t.dim).child("Sample")))
      .child(about(t, "Installed for Claude on every machine under the hub, the hub's own included, and on each machine switched on later. An agent sees only the skills its profiles pick, from these groups."))
      .child(div().pt(8).pb(4).text_size(12).font_medium().text_color(t.dim).child("Shipped with Coordinator"))
      .children(d.shipped.map((g) => listRow(t, `sk-group-${g.name}`, { icon: "mods/coordinator/skills.svg", name: g.title, detail: `${g.skills.length} skills · ${g.about}` })))
      .child(div().pt(14).pb(4).text_size(12).font_medium().text_color(t.dim).child("Installed on every machine"))
      .children(d.installs.length ? d.installs.map((i) => v_flex().id(`sk-install-${i.group}`).py(8).gap(4).border_b(1).border_color(t.border)
        .child(h_flex().gap(10).items_center()
          .child(div().flex_none().text_size(13).text_color(t.foreground).child(i.source))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(`${KIND[i.kind]} · ${i.skills} skills · group ${i.group}`))
          .child(link(t, `sk-remove-${i.group}`, "Remove", () => null, { size: 12 })))
        .child(this.machinesLine(t, i.machines))) : [note(t, "Nothing installed yet.")])
      .child(h_flex().pt(12).gap(8).items_center()
        .child(div().flex_1().min_w(0).child(field(t, Input.new(this.draft), this.focused)))
        .child(smallButton(t, "sk-add", "Install everywhere", () => null, { strong: Boolean(this.draft.value().trim()) })))
      .child(div().pt(6).text_size(11.5).line_height("16px").text_color(t.dim).child("npx skills: anything npx skills add takes, such as seanodell/common-skills. A plugin: its name, @, and its marketplace's repo, such as widgetco@Widgetco/widgetco-skills."))
      .when(Boolean(progress(t, this.busy, this.done)), (el) => el.child(div().pt(8).child(progress(t, this.busy, this.done))));
  }
}
