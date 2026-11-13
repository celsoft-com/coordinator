// Repos: the hub's one list of repos it works with, in the side panel beside Files and Changes, grouped by org. Its
// + adds one, and a repo's Configure, shown on hover, opens its settings (repo-dialog.js).

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { shared } from "herdr";
import { hub as chosenHub } from "./store.js";
import { hubState, follow } from "./hub-state.js";
import { openRepoDialog, openAddRepo } from "./repo-dialog.js";
import { openStart, openTakeOn } from "./start-dialog.js";
import { iconButton, link, badge } from "./ui-controls.js";
import { panelFrame, note, failure, rowButton, panelSection, panelRow, slotGlyph } from "./ui.js";

// SAMPLE: worktrees of a repo that aren't slots, as the hub would find them on the machines agents run on.
const LOOSE = [
  { track: "old-experiment", machine: "2026-mac-mini", claude: false },
  { track: "spike-cache", machine: "seans-mac-mini", claude: true },
];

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
    follow(cx);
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
      right: this.hovered === r ? [link(t, `rv-start-${r}`, "Start", () => openStart(r)), rowButton(t, `rv-gear-${r}`, "mods/coordinator/gear.svg", "Configure", () => openRepoDialog(r))] : null,
    }).relative().on_hover(this.hovering(r));
  }

  // A worktree of the repo that isn't a slot: its track, machine and whether a Claude runs there; Take it on, on hover.
  loose(t, r, w) {
    const id = `${r}|${w.track}`;
    return panelRow(t, `rv-loose-${r}-${w.track}`, {
      glyph: slotGlyph(t, w.claude ? "working" : "not started"),
      name: w.track,
      detail: `${w.machine} · ${w.claude ? "Claude running, not a slot" : "not a slot"}`,
      right: this.hovered === id ? link(t, `rv-take-${r}-${w.track}`, "Take it on", () => openTakeOn({ repo: r, track: w.track, machine: w.machine, claude: w.claude, folder: `~/.herdr/worktrees/${short(r)}/${w.track}` })) : badge(t, "Sample", "warning"),
    }).relative().on_hover(this.hovering(id));
  }

  repoRows(t, repos) {
    // SAMPLE: the first repo shows worktrees that aren't slots.
    return repos.flatMap((r) => [this.row(t, r), ...(r === this.repos?.[0] ? LOOSE.map((w) => this.loose(t, r, w)) : [])]);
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
