// Repo issues: a button in the Slot view opening a popup of every open issue of the slot's repo, the same for every
// slot of that repo; a click on one opens its details (feature-issue.js), its + adopts it into the slot as a task (a
// hint of up to three words from its title, then its name), and New issue in its header makes one for the repo.

import { v_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { hubState } from "./hub-state.js";
import { issuesOf } from "./shared/derive.js";
import { PRIORITIES } from "./shared/shared.js";
import { typeChip, priorityWords, iconButton } from "./ui-controls.js";
import { dialogFrame, sidebarHeader, panelRow, note, iconAction } from "./ui.js";
import { openIssue } from "./feature-issue.js";
import { openIssueDialog } from "./issue-dialog.js";
import { addTask } from "./hub-tasks.js";
import { post } from "./notices.js";

const WIDTH = 420;
const MOST = 480;
const HEADER = 41;

export const repoIssuesOf = (state, repo) => issuesOf(state).filter((i) => (i.repos ?? []).includes(repo));

// A task for an issue: up to three words of its title as a hint, then its name.
export const taskFor = (i) => `${(i.title ?? "").split(/\s+/).filter(Boolean).slice(0, 3).join(" ").replace(/[.,:;]+$/, "")}: ${i.slug}`;

const open = (slot, repo) => openOverlay({ mod: "coordinator", kind: "popup", width: WIDTH, height: MOST, props: { dialog: "repo-issues", slot, repo } });

class RepoIssuesDialog {
  render(t) {
    const { slot, repo, overlay } = props();
    const issues = repoIssuesOf(hubState() ?? {}, repo);
    const rows = issues.map((i) => panelRow(t, `ri-${i.slug}`, {
      name: i.title ?? i.slug,
      detail: i.slug,
      right: [typeChip(t, i.type ?? "task"), priorityWords(t, i.priority, PRIORITIES[i.priority] ?? String(i.priority)),
        iconButton(t, `ri-task-${i.slug}`, "mods/workspace-chrome/plus.svg", `Add as a task of ${slot}`, () => addTask(slot, taskFor(i)).catch((e) => post({ title: `Couldn't add ${i.slug} as a task`, body: String(e?.message ?? e), level: "error" })))],
      onClick: () => {
        closeOverlay(overlay);
        openIssue({ repo, slug: i.slug });
      },
    }));
    return dialogFrame(v_flex().id("ri").w_full(), t)
      .child(sidebarHeader(t, `Issues for ${repo}`, [iconButton(t, "ri-new", "mods/workspace-chrome/plus.svg", `New issue for ${repo}`, () => {
        closeOverlay(overlay);
        openIssueDialog({ repos: [repo] });
      })]))
      .child(v_flex().max_h(MOST - HEADER).child(v_flex().id("ri-list").min_h(0).overflow_y_scrollbar().px(6).pb(6)
        .children(rows.length ? rows : [note(t, `No open issues for ${repo}.`)])));
  }
}

export default {
  slotButtons: (t, slot) => [iconAction(t, "slot-repo-issues", "mods/coordinator/issues.svg", `Issues for ${slot.repo}`, () => open(slot.name, slot.repo))],
  dialogs: { "repo-issues": RepoIssuesDialog },
};
