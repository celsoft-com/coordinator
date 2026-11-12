// Repos: the hub's one list of repos it works with, in the side panel beside Files and Changes, grouped by org. A
// repo is added by org/repo or its GitHub URL; its gear, shown on hover, opens its settings (repo-dialog.js).

import { div } from "gpui-kit";
import { v_flex, InputState } from "gpui-base";
import { shared } from "herdr";
import { hubs } from "./store.js";
import { reposOf, addRepo } from "./hub-repos.js";
import { openRepoDialog, REPOS_CHANGED } from "./repo-dialog.js";
import { panelFrame, panelSection, panelRow, note, composer, text, iconTabBarButton } from "./ui.js";

const EVERY_MS = 60_000;
const CHANGED_MS = 1000;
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
    this.error = null;
    this.busy = null;
    this.focused = false;
    this.hovered = null;
    this.changed = shared(REPOS_CHANGED) ?? null;
    this.draft = InputState.new({ placeholder: "org/repo or its GitHub URL" });
    this.draft.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.draft.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.draft.on("submit", (_e, cx) => this.add(cx));
    this.draft.on("change", (_e, cx) => cx.notify());
    cx.timer.every(EVERY_MS, (cx) => this.read(cx));
    // A repo removed in its dialog: read again at once.
    cx.timer.every(CHANGED_MS, (cx) => {
      const now = shared(REPOS_CHANGED) ?? null;
      if (now === this.changed) return;
      this.changed = now;
      this.read(cx);
    });
    this.read(cx);
  }

  hub() {
    return hubs()[0] ?? null;
  }

  read(cx) {
    const hub = this.hub();
    if (!hub?.online) return;
    cx.spawn(async (cx) => {
      try {
        const repos = await reposOf(hub.machine);
        this.error = null;
        if (JSON.stringify(repos) !== JSON.stringify(this.repos)) this.repos = repos;
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  add(cx) {
    const typed = this.draft.value().trim();
    if (!typed || this.busy) return;
    this.busy = "Adding…";
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await addRepo(this.hub().machine, typed);
        this.draft.set_value("");
        this.repos = await reposOf(this.hub().machine);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = null;
      cx.notify();
    });
  }

  row(t, r) {
    return panelRow(t, `rv-repo-${r}`, {
      name: short(r),
      right: this.hovered === r ? iconTabBarButton(t, `rv-gear-${r}`, "mods/coordinator/gear.svg", `${short(r)}'s settings`, () => openRepoDialog(r)) : null,
    }).on_hover((on, cx) => {
      if (on) this.hovered = r;
      else if (this.hovered === r) this.hovered = null;
      cx.notify();
    });
  }

  render(t) {
    const hub = this.hub();
    if (!hub) return panelFrame(t, "repos", "Repos", v_flex().p(14).child(note(t, "No hub yet: pick one in Coordinator's Settings, Hub.")));
    const body = v_flex().id("rv-list").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(6).pb(12)
      .child(div().pb(4).text_size(11.5).line_height("16px").text_color(t.dim).child("The repos the hub works with. Each is cloned where work needs it."))
      .children(this.repos === null ? [note(t, hub.online ? "Reading…" : "The hub is out of reach.")]
        : this.repos.length ? byOrg(this.repos).flatMap(([org, repos]) => [panelSection(t, org), ...repos.map((r) => this.row(t, r))])
        : [note(t, "None yet: add one below.")])
      .when(Boolean(this.error), (el) => el.child(div().pt(8).child(text(t, this.error, t.blocked))));
    return panelFrame(t, "repos", "Repos", v_flex().flex_1().min_h(0)
      .child(body)
      .child(composer(t, "rv-add", this.draft, this.focused, this.busy ?? "Add", (cx) => this.add(cx), { enabled: Boolean(this.draft.value().trim()) && !this.busy })));
  }
}
