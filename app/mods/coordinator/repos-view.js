// Repos: the hub's one list of repos it works with, in the side panel beside Files and Changes. A repo is added by
// org/repo or its GitHub URL; one opened shows how it lands (the user's choices, kept on the hub), its secrets, and
// what has landed, with Remove.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { hubs } from "./store.js";
import { openLink } from "./machine.js";
import { reposOf, addRepo, removeRepo, repoSettingsOf, setRepoSetting, changesOf } from "./hub-repos.js";
import { SecretsEditor } from "./secrets-view.js";
import { panelFrame, panelSection, panelRow, note, link, segmented, field, composer, text } from "./ui.js";

const EVERY_MS = 60_000;
const SCRIPTS = [
  ["pre_land", "Before landing", "Runs in the slot's worktree once its checks pass; a failure refuses the landing."],
  ["during_land", "During landing", "Runs in the main checkout every few minutes while its PR is open."],
  ["post_land", "After landing", "Runs in the main checkout once the work is on the default branch."],
];
const FROM = { yours: "yours", repo: "the repo's", default: "default" };
const short = (repo) => repo.split("/").pop();
// [[org, [org/repo]]], orgs and repos in order, case aside.
const byOrg = (repos) => {
  const orgs = new Map();
  for (const r of [...repos].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))) {
    const org = r.split("/")[0];
    orgs.set(org, [...(orgs.get(org) ?? []), r]);
  }
  return [...orgs].sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" }));
};

export class ReposView {
  constructor(_view, cx) {
    this.repos = null;
    this.open = null; // { repo, settings, changes, inputs, secrets }
    this.error = null;
    this.busy = null;
    this.focused = null;
    this.draft = this.input("add", "org/repo or its GitHub URL", (cx) => this.add(cx));
    cx.timer.every(EVERY_MS, (cx) => this.read(cx));
    this.read(cx);
  }

  hub() {
    return hubs()[0] ?? null;
  }

  input(id, placeholder, submit) {
    const s = InputState.new({ placeholder });
    s.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; cx.notify(); });
    s.on("submit", (_e, cx) => submit(cx));
    s.on("change", (_e, cx) => cx.notify());
    return s;
  }

  read(cx) {
    const hub = this.hub();
    if (!hub?.online) return;
    cx.spawn(async (cx) => {
      try {
        const repos = await reposOf(hub.machine);
        if (JSON.stringify(repos) !== JSON.stringify(this.repos)) {
          this.repos = repos;
          cx.notify();
        }
      } catch (e) {
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  act(cx, label, work) {
    if (this.busy) return;
    this.busy = label;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work();
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = null;
      cx.notify();
    });
  }

  add(cx) {
    const typed = this.draft.value().trim();
    if (!typed) return;
    this.act(cx, "Adding…", async () => {
      await addRepo(this.hub().machine, typed);
      this.draft.set_value("");
      this.repos = await reposOf(this.hub().machine);
    });
  }

  remove(cx, repo) {
    this.act(cx, "Removing…", async () => {
      await removeRepo(this.hub().machine, repo);
      this.open = null;
      this.repos = await reposOf(this.hub().machine);
    });
  }

  // A repo opened: its settings and what has landed read, a field for each script made now (never while drawing).
  pick(cx, repo) {
    const machine = this.hub().machine;
    const name = short(repo);
    const o = { repo, name, settings: null, changes: null, inputs: {}, secrets: new SecretsEditor("rv-secrets") };
    this.open = o;
    o.secrets.load(cx, machine, name);
    for (const [key] of [...SCRIPTS, ["during_every"]]) o.inputs[key] = this.input(`rv-${key}`, key === "during_every" ? "2" : "path/in/the/repo", (cx) => this.save(cx, key));
    cx.spawn(async (cx) => {
      try {
        const [settings, changes] = await Promise.all([repoSettingsOf(machine, name), changesOf(machine, name).catch(() => [])]);
        if (this.open !== o) return;
        o.settings = settings;
        o.changes = changes;
        for (const [key, input] of Object.entries(o.inputs)) input.set_value(settings.from[key] === "default" ? "" : String(settings[key] ?? ""));
      } catch (e) {
        o.settings = null;
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
    cx.notify();
  }

  save(cx, key, value) {
    const o = this.open;
    if (!o?.settings) return;
    const v = value !== undefined ? value : o.inputs[key].value().trim() || null;
    const now = o.settings.from[key] === "yours" ? o.settings[key] : null;
    if (value === undefined && String(v ?? "") === String(now ?? "")) return;
    this.act(cx, "Saving…", async () => {
      await setRepoSetting(this.hub().machine, o.name, key, key === "during_every" && v !== null ? Number(v) : v);
      const fresh = await repoSettingsOf(this.hub().machine, o.name);
      if (this.open === o) o.settings = fresh;
    });
  }

  detail(t, o) {
    const s = o.settings;
    const body = v_flex().id("rv-body").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(4).pb(12)
      .child(div().pt(6).text_size(11.5).text_color(t.dim).child(o.repo));
    if (!s) return body.child(note(t, this.error ?? "Reading…"));
    const land = s.from.land === "yours" ? s.land : "repo";
    const labelled = (title, control, about) => v_flex().w_full().pt(8).gap(4)
      .child(div().text_size(12).text_color(t.foreground).child(title))
      .child(control)
      .when(Boolean(about), (el) => el.child(div().text_size(11.5).line_height("16px").text_color(t.dim).child(about)));
    return body
      .child(panelSection(t, "How it lands"))
      .child(labelled("Lands by", segmented(t, "rv-land", [["repo", s.from.land === "yours" ? "Repo's" : `Repo's (${s.land})`], ["push", "Push"], ["pr", "PR"]], land, (v, cx) => this.save(cx, "land", v === "repo" ? null : v)),
        s.land === "push" ? "Its work is pushed to the default branch." : "Its work opens a pull request, watched until it merges."))
      .children(SCRIPTS.map(([key, title, about]) => labelled(`${title}${s[key] ? ` · ${FROM[s.from[key]]}` : ""}`, field(t, Input.new(o.inputs[key]), this.focused === `rv-${key}`), about)))
      .child(labelled("Every (minutes)", field(t, Input.new(o.inputs.during_every), this.focused === "rv-during_every").w(80), `While its PR is open: ${s.during_every} minutes, ${FROM[s.from.during_every]}.`))
      .child(div().pt(10).child(o.secrets.render(t)))
      .child(panelSection(t, "Landed"))
      .children((o.changes ?? []).length ? o.changes.slice(0, 12).map((c) => panelRow(t, `rv-change-${c.n}`, {
        name: c.title,
        detail: [c.at.slice(0, 10), c.slot.split("@")[1]].filter(Boolean).join(" · "),
        onClick: c.link ? () => openLink(c.link) : null,
      })) : [note(t, "Nothing has landed through Coordinator yet.")])
      .child(h_flex().pt(14).child(link(t, "rv-remove", "Remove from the hub's list", (_e, cx) => this.remove(cx, o.repo))))
      .when(Boolean(this.error), (el) => el.child(div().pt(8).text_size(12).text_color(t.blocked).child(this.error)));
  }

  render(t) {
    const hub = this.hub();
    if (!hub) return panelFrame(t, "repos", "Repos", v_flex().p(14).child(note(t, "No hub yet: pick one in Coordinator's Settings, Hub.")));
    if (this.open) return panelFrame(t, "repos", short(this.open.repo), this.detail(t, this.open), { back: (cx) => { this.open = null; this.error = null; cx.notify(); } });
    const body = v_flex().id("rv-list").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(6).pb(12)
      .child(div().pb(4).text_size(11.5).line_height("16px").text_color(t.dim).child("The repos the hub works with. Each is cloned where work needs it."))
      .children(this.repos === null ? [note(t, hub.online ? "Reading…" : "The hub is out of reach.")]
        : this.repos.length ? byOrg(this.repos).flatMap(([org, repos]) => [
          panelSection(t, org),
          ...repos.map((r) => panelRow(t, `rv-repo-${r}`, { name: short(r), onClick: (cx) => this.pick(cx, r) })),
        ])
        : [note(t, "None yet: add one below.")])
      .when(Boolean(this.error), (el) => el.child(div().pt(8).child(text(t, this.error, t.blocked))));
    return panelFrame(t, "repos", "Repos", v_flex().flex_1().min_h(0)
      .child(body)
      .child(composer(t, "rv-add", this.draft, this.focused === "add", this.busy ?? "Add", (cx) => this.add(cx), { enabled: Boolean(this.draft.value().trim()) && !this.busy })));
  }
}
