// Repos: the hub's one list of repos it works with, in the side panel beside Files and Changes, grouped by org. Its
// + adds one, and a repo's Configure, shown on hover, opens its settings (repo-dialog.js).

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { shared } from "herdr";
import { hub as chosenHub } from "./store.js";
import { hubState, follow } from "./hub-state.js";
import { openRepoDialog, openAddRepo } from "./repo-dialog.js";
import { openStart, openTakeOn, openDeleteWorktree } from "./start-dialog.js";
import { looseWorktrees } from "./worktrees.js";
import { agentMachines } from "./slots.js";
import { sameMachine } from "./machine.js";
import { iconButton } from "./ui-controls.js";
import { panelFrame, note, failure, rowButtons, panelSection, panelRow, slotGlyph } from "./ui.js";

const LOOSE_MS = 30_000;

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
    this.error = null;
    this.hovered = null;
    // The hub's repos' worktrees with no space open, on each machine agents run on: read now and every 30 seconds.
    this.loose = [];
    follow(cx);
    this.readLoose(cx);
    cx.timer.every(LOOSE_MS, (cx) => this.readLoose(cx));
  }

  readLoose(cx) {
    const hub = this.hub();
    if (!hub || this.reading || !this.repos) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      this.loose = await looseWorktrees(agentMachines(hub), hub.development ?? "~/Development", this.repos).catch(() => this.loose);
      this.reading = false;
      cx.notify();
    });
  }

  // The hub's repos as this copy's State has them, or null before it has State.
  get repos() {
    return hubState()?.repos ?? null;
  }

  hub() {
    return chosenHub();
  }

  hovering(id) {
    return (on, cx) => {
      if (on) this.hovered = id;
      else if (this.hovered === id) this.hovered = null;
      cx.notify();
    };
  }

  // A repo: Start (an agent on a track of its own) and Configure, on hover.
  row(t, r) {
    return panelRow(t, `rv-repo-${r}`, {
      name: short(r),
      right: this.hovered === r ? rowButtons(t, [[`rv-start-${r}`, "mods/workspace-chrome/plus.svg", "Start an agent", () => openStart(r)], [`rv-gear-${r}`, "mods/coordinator/gear.svg", "Configure", () => openRepoDialog(r)]]) : null,
    }).relative().on_hover(this.hovering(r));
  }

  // A worktree of the repo with no space open on it: its branch and machine; on hover, Take it on (a slot, with no
  // agent until Resume) or Delete (the worktree and its branch, after saying what would be lost).
  looseRow(t, r, w) {
    const id = `${w.machine}|${w.path}`;
    const key = `${short(r)}-${w.branch ?? w.path.split("/").pop()}`;
    return panelRow(t, `rv-loose-${key}`, {
      glyph: slotGlyph(t, "not started"),
      name: w.branch ?? w.path.split("/").pop(),
      detail: `${w.machine ?? "this computer"} · not a slot`,
      right: this.hovered === id ? rowButtons(t, [
        [`rv-take-${key}`, "mods/coordinator/take.svg", "Take it on as a slot", () => openTakeOn({ worktree: w })],
        [`rv-delete-${key}`, "mods/coordinator/trash.svg", "Delete the worktree and its branch", () => openDeleteWorktree(w)],
      ]) : null,
    }).relative().on_hover(this.hovering(id));
  }

  // Each repo, then its worktrees with no space open, on the machines agents run on now (one switched off since the
  // last read is gone at once).
  repoRows(t, repos) {
    const on = agentMachines(this.hub());
    const loose = this.loose.filter((w) => on.some((m) => sameMachine(m, w.machine)));
    return repos.flatMap((r) => [this.row(t, r), ...loose.filter((w) => w.repo === r).map((w) => this.looseRow(t, r, w))]);
  }

  render(t) {
    const hub = this.hub();
    if (!hub) return panelFrame(t, "repos", "Repos", v_flex().p(14).child(note(t, "No hub yet: pick one in Coordinator's Settings, Hub.")));
    const body = v_flex().id("rv-list").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(6).pb(12)
      .children(this.repos === null ? [note(t, hub.online ? "Reading…" : "The hub is out of reach.")]
        : this.repos.length ? byOrg(this.repos).flatMap(([org, repos]) => [panelSection(t, org), ...this.repoRows(t, repos)])
        : [note(t, "None yet: add one with +.")])
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)));
    return panelFrame(t, "repos", "Repos", body, { right: iconButton(t, "rv-add", "mods/workspace-chrome/plus.svg", "Add a repo", () => openAddRepo()) });
  }
}
