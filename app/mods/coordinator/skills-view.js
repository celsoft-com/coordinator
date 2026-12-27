// Settings, Skills: what the hub installs for Claude on every machine under it (npx skills sources and plugins),
// how each machine has them (both State's, so they follow the hub's Events), and what ships with Coordinator with the
// groups profiles pick from (read from the hub as Settings, Skills is shown, and after an add or a removal).

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { fieldState } from "./drafts.js";
import { settings as appSettings } from "herdr";
import { hub as chosenHub } from "./store.js";
import { hubState } from "./hub-state.js";
import { agentMachines } from "./slots.js";
import { skillsOf, addSkills, removeSkills } from "./hub-skills.js";
import { words, button, link, field, segmented, surface } from "./ui-controls.js";
import { listRow, sectionHeading, about, progress, note } from "./ui.js";
import { reportError } from "./errors.js";

const KIND = { npx: "npx skills", plugin: "plugin" };
// The commands each machine runs for an install, as skills.js runs them.
const commands = (kind, source) => {
  if (kind === "npx") return [`npx -y skills add ${source || "<source>"} -g -a claude-code -s '*' -y`];
  const [plugin, market] = source ? source.split("@") : ["<plugin>", "<marketplace repo>"];
  return [`claude plugin marketplace add ${market}`, `claude plugin install ${plugin}@<its marketplace name> --scope user`];
};
const STATE = { ok: "has it", installing: "installing…", missing: "not yet", failed: "failed" };

export class SkillsSettings {
  constructor(cx) {
    this.data = null;
    this.error = null;
    this.busy = null;
    this.done = null;
    this.focused = false;
    // What's being added: an npx skills source, or a plugin from a marketplace (plugin@org/repo); a field each.
    this.kind = "npx";
    this.draft = this.input("sk-source", "org/repo, or its GitHub URL");
    this.plugin = this.input("sk-plugin", "plugin@org/marketplace-repo, such as widgetco@Widgetco/widgetco-skills");
    this.seen = this.kept();
    this.read(cx);
  }

  input(id, placeholder) {
    const s = fieldState(id, InputState, { placeholder });
    s.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; cx.notify(); });
    s.on("submit", (_e, cx) => this.add(cx));
    s.on("change", (_e, cx) => cx.notify());
    return s;
  }

  hub() {
    return chosenHub();
  }

  // What's typed, as the hub takes it (org/repo, or plugin@org/repo), or "" while incomplete.
  typed() {
    if (this.kind === "npx") return this.draft.value().trim();
    const p = this.plugin.value().trim();
    return /^[^@\s]+@[^@\s/]+\/[^@\s/]+$/.test(p) ? p : "";
  }

  // The hub's installs from State, each with how every machine agents run on has it, and its group as last read.
  installs() {
    const s = hubState();
    const hub = this.hub();
    if (!s || !hub) return [];
    const read = this.data?.installs ?? [];
    return (s.skills ?? []).map((i) => {
      const r = read.find((x) => x.source === i.source);
      return { ...i, group: r?.group ?? null, skills: r?.skills ?? 0, machines: Object.fromEntries(agentMachines(hub).map((m) => [m, s.skillsStatus?.[i.source]?.[m] ?? { state: "missing" }])) };
    });
  }

  // The groups profiles pick from, as the hub has them; [] until read.
  groups() {
    return this.data?.groups ?? [];
  }

  // How many groups profiles pick from.
  count() {
    return this.data ? this.data.groups.length : undefined;
  }

  // State changed: when its installs or how machines have them did, the groups read again (one may have come or gone).
  onState(cx) {
    const s = hubState();
    const now = this.kept(s);
    if (now !== this.seen) this.read(cx);
    this.seen = now;
  }

  kept(s = hubState()) {
    return JSON.stringify([s?.skills ?? null, s?.skillsStatus ?? null]);
  }

  read(cx) {
    const hub = this.hub();
    if (!hub?.online) return;
    cx.spawn(async (cx) => {
      try {
        this.data = await skillsOf();
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("skills settings", e);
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
        this.data = await skillsOf();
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
      await addSkills(source);
      for (const s of [this.draft, this.plugin]) s.set_value("");
    }, `${source} is installing on every machine.`);
  }

  remove(cx, source) {
    this.act(cx, `Removing ${source}…`, () => removeSkills(source), `${source} is coming off every machine.`);
  }

  machinesLine(t, machines) {
    return h_flex().gap(10).flex_wrap().children(Object.entries(machines).map(([m, s]) =>
      words(t, `${m}: ${s.state === "failed" ? `${STATE.failed}, ${s.error}` : STATE[s.state] ?? s.state}`, { size: "meta", tone: s.state === "failed" ? t.blocked : s.state === "ok" ? "dim" : "muted" })));
  }

  render(t) {
    const hub = this.hub();
    const d = this.data;
    const body = v_flex().w_full()
      .child(sectionHeading(t, "Skills"))
      .child(about(t, "Installed for Claude on every machine under the hub, the hub's own included, and on each machine switched on later. An agent sees only the skills its profiles pick, from these groups."));
    if (!hub) return body.child(note(t, "No hub yet: pick one in Settings, Hub."));
    if (!d) return body.child(note(t, this.error ?? (hub.online ? "Reading…" : "The hub is out of reach."), this.error ? t.blocked : t.dim));
    return body
      .child(div().pt(8).pb(4).child(words(t, "Shipped with Coordinator", { size: "small", weight: "medium", tone: "dim" })))
      .children(d.shipped.map((g) => listRow(t, `sk-group-${g.name}`, { icon: "mods/coordinator/skills.svg", name: g.title, detail: `${g.skills.length} skills · ${g.name === "default" ? "given to every agent, unless a repo turns them off" : "given only where a profile picks them"}` })))
      .child(div().pt(14).pb(4).child(words(t, "Installed on every machine", { size: "small", weight: "medium", tone: "dim" })))
      .children(this.installs().length ? this.installs().map((i) => surface(v_flex().id(`sk-install-${i.source}`).py(8).gap(4), t, "line")
        .child(h_flex().gap(10).items_center()
          .child(words(t, i.source, { fixed: true, size: "body" }))
          .child(words(t, [i.kind === "plugin" ? `plugin ${i.plugin} from ${i.marketplace}` : KIND[i.kind], i.group ? `${i.skills} skills · group ${i.group}` : null].filter(Boolean).join(" · "), { grow: true, truncate: true, size: "small", tone: "dim" }))
          .child(link(t, `sk-remove-${i.source}`, "Remove", (_e, cx) => this.remove(cx, i.source))))
        .child(this.machinesLine(t, i.machines))) : [note(t, "Nothing installed yet.")])
      .child(div().pt(18).pb(6).child(words(t, "Add one", { size: "small", weight: "medium", tone: "dim" })))
      .child(segmented(t, "sk-kind", [["npx", "npx skills source"], ["plugin", "Plugin from a marketplace"]], this.kind, (v, cx) => { this.kind = v; cx.notify(); }))
      .child(div().pt(8).child(words(t, this.kind === "npx"
        ? "A repo of skills, as npx skills add takes it: seanodell/common-skills, mattpocock/skills."
        : "A Claude Code plugin: its name, @, and the GitHub repo of the marketplace it's in.", { size: "meta", tone: "dim" })))
      .child(h_flex().pt(8).gap(8).items_center()
        .children(this.kind === "npx"
          ? [div().flex_1().min_w(0).child(field(t, Input.new(this.draft), this.focused === "sk-source"))]
          : [div().flex_1().min_w(0).child(field(t, Input.new(this.plugin), this.focused === "sk-plugin"))])
        .child(button(t, "sk-add", "Install everywhere", (cx) => this.add(cx), { kind: Boolean(this.typed()) ? "primary" : "secondary" })))
      .child(div().pt(8).child(words(t, "Each machine runs, now and when it's switched on later:", { size: "meta", tone: "dim" })))
      .children(commands(this.kind, this.typed()).map((c, n) => div().id(`sk-cmd-${n}`).pt(2).child(words(t, c, { mono: true, size: "meta", tone: "muted" }))))
      .when(Boolean(progress(t, this.busy, this.done)), (el) => el.child(div().pt(8).child(progress(t, this.busy, this.done))));
  }
}
