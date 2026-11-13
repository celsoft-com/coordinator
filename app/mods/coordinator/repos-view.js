// Repos: the hub's one list of repos it works with, in the side panel beside Files and Changes, grouped by org. Its
// + adds one, and a repo's Configure, shown on hover, opens its settings (repo-dialog.js).

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { shared } from "herdr";
import { hub as chosenHub } from "./store.js";
import { reposOf } from "./hub-repos.js";
import { openRepoDialog, openAddRepo, REPOS_CHANGED } from "./repo-dialog.js";
import { iconButton } from "./ui-controls.js";
import { panelFrame, note, failure, rowButton, panelSection, panelRow } from "./ui.js";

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
    this.hovered = null;
    this.changed = shared(REPOS_CHANGED) ?? null;
    cx.timer.every(EVERY_MS, (cx) => this.read(cx));
    // A repo added or removed in a dialog: read again at once.
    cx.timer.every(CHANGED_MS, (cx) => {
      const now = shared(REPOS_CHANGED) ?? null;
      if (now === this.changed) return;
      this.changed = now;
      this.read(cx);
    });
    this.read(cx);
  }

  hub() {
    return chosenHub();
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

  row(t, r) {
    return panelRow(t, `rv-repo-${r}`, {
      name: short(r),
      right: this.hovered === r ? rowButton(t, `rv-gear-${r}`, "mods/coordinator/gear.svg", "Configure", () => openRepoDialog(r)) : null,
    }).relative().on_hover((on, cx) => {
      if (on) this.hovered = r;
      else if (this.hovered === r) this.hovered = null;
      cx.notify();
    });
  }

  render(t) {
    const hub = this.hub();
    if (!hub) return panelFrame(t, "repos", "Repos", v_flex().p(14).child(note(t, "No hub yet: pick one in Coordinator's Settings, Hub.")));
    const body = v_flex().id("rv-list").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(6).pb(12)
      .children(this.repos === null ? [note(t, hub.online ? "Reading…" : "The hub is out of reach.")]
        : this.repos.length ? byOrg(this.repos).flatMap(([org, repos]) => [panelSection(t, org), ...repos.map((r) => this.row(t, r))])
        : [note(t, "None yet: add one with +.")])
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)));
    return panelFrame(t, "repos", "Repos", body, { right: iconButton(t, "rv-add", "mods/workspace-chrome/plus.svg", "Add a repo", () => openAddRepo()) });
  }
}
