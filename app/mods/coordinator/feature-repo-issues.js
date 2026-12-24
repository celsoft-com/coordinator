// Repo issues: a button in the Slot view, with how many open issues its repo has, opening a popup of every one, the
// same for every slot of that repo; a click on one opens its details (feature-issue.js), its + adds the default Runbook
// for issues to the slot for it, and the + in its header files a new one from the slot through Feedback
// (feature-feedback.js: Claude drafts it, and its created event adds it to the slot).

import { v_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { hubState } from "./hub-state.js";
import { repoIssuesOf, openIssueCount } from "./shared/derive.js";
import { PRIORITIES } from "./shared/shared.js";
import { typeChip, priorityWords, iconButton } from "./ui-controls.js";
import { dialogFrame, sidebarHeader, panelRow, note, iconAction } from "./ui.js";
import { openIssue } from "./feature-issue.js";
import { openFeedback } from "./feature-feedback.js";
import { changeFeature } from "./hub-features.js";
import { post } from "./notices.js";

const WIDTH = 420;
const MOST = 480;
const HEADER = 41;

const open = (slot, repo) => openOverlay({ mod: "coordinator", kind: "popup", width: WIDTH, height: MOST, props: { dialog: "repo-issues", slot, repo } });

class RepoIssuesDialog {
  render(t) {
    const { slot, repo, overlay } = props();
    const issues = repoIssuesOf(hubState() ?? {}, repo);
    const rows = issues.map((i) => panelRow(t, `ri-${i.slug}`, {
      name: i.title ?? i.slug,
      detail: i.slug,
      right: [typeChip(t, i.type ?? "task"), priorityWords(t, i.priority, PRIORITIES[i.priority] ?? String(i.priority)),
        iconButton(t, `ri-task-${i.slug}`, "mods/workspace-chrome/plus.svg", `Add the default Runbook for issues to ${slot}, for ${i.slug}`, () => changeFeature("runbook", slot, { event: "start", for: `${repo}#${i.slug}` }).catch((e) => post({ title: `Couldn't add ${i.slug} to ${slot}'s Runbooks`, body: String(e?.message ?? e), level: "error" })))],
      onClick: () => {
        closeOverlay(overlay);
        openIssue({ repo, slug: i.slug });
      },
    }));
    return dialogFrame(v_flex().id("ri").w_full(), t)
      .child(sidebarHeader(t, `Issues for ${repo}`, [iconButton(t, "ri-new", "mods/workspace-chrome/plus.svg", `Report an issue for ${repo}: Claude drafts it, and it's added to ${slot}`, () => {
        closeOverlay(overlay);
        openFeedback(slot, repo);
      })]))
      .child(v_flex().max_h(MOST - HEADER).child(v_flex().id("ri-list").min_h(0).overflow_y_scrollbar().px(6).pb(6)
        .children(rows.length ? rows : [note(t, `No open issues for ${repo}.`)])));
  }
}

export default {
  slotButtons: (t, slot) => [iconAction(t, "slot-repo-issues", "mods/coordinator/issues.svg", `Issues for ${slot.repo}`, () => open(slot.name, slot.repo), { count: openIssueCount(hubState() ?? {}, slot.repo) })],
  dialogs: { "repo-issues": RepoIssuesDialog },
};
