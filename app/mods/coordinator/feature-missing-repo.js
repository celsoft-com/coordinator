// A missing repo, its UI side: the popup a repo add opens when GitHub doesn't have the repo (the hub refused it,
// hub-repos.js MISSING_REPO), over the dialog that asked (Repos' Add a repo, the issue dialog). A mistyped name looks
// just like a repo that doesn't exist yet, so nothing is created unless the user picks Private or Public and
// presses Create; Fix the name, Cancel and Esc add and create nothing. Once created, the repo is added, and the
// dialog that asked sees it in State's repos (missingAdded).

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { words, button, segmented } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label } from "./ui.js";
import { addRepo, MISSING_REPO } from "./hub-repos.js";
import { reportError } from "./errors.js";

export const openMissingRepo = (repo) => openOverlay({ mod: "coordinator", kind: "dialog", modal: true, width: 520, height: 330, props: { dialog: "repo-missing", repo } });

// Whether a refusal of a repo add says GitHub doesn't have it.
export const isMissingRepo = (e) => e?.refused === true && e.code === MISSING_REPO;

// Whether the repo a dialog sent to the popup is on the hub's list now (created there): the dialog's to act on.
export const missingAdded = (state, repo) => Boolean(repo && state?.repos?.some((r) => r.toLowerCase() === repo.toLowerCase()));

const VISIBILITY = [["private", "Private"], ["public", "Public"]];

export class MissingRepoDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.repo = props()?.repo ?? "";
    this.visibility = null;
    this.busy = false;
    this.error = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  close() {
    closeOverlay(this.overlay);
  }

  create(cx) {
    if (this.busy || !this.visibility) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    const { repo, visibility } = this;
    cx.spawn(async (cx) => {
      try {
        await addRepo(repo, { create: visibility });
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("missing repo", e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  render(t) {
    const org = this.repo.split("/")[0];
    return dialogFrame(v_flex().id("repo-missing").track_focus(this.handle).size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, `${this.repo} isn't on GitHub`, () => this.close()))
      .child(intro(t, `GitHub has no repo by that name that ${org}'s account can see. A mistyped name looks just like a new repo.`))
      .child(label(t, "Already exists?"))
      .child(h_flex().gap(8).items_center()
        .child(words(t, "Then its name is mistyped: correct it and add it again.", { grow: true, tone: "dim" }))
        .child(button(t, "rm-fix", "Fix the name", () => this.close(), { size: "dialog" })))
      .child(label(t, "A new repo?"))
      .child(h_flex().gap(8).items_center()
        .child(words(t, `Create ${this.repo} on GitHub, then add it.`, { grow: true, tone: "dim" }))
        .child(segmented(t, "rm-visibility", VISIBILITY, this.visibility, (v, cx) => { this.visibility = v; this.error = null; cx.notify(); })))
      .child(div().flex_1())
      .child(h_flex().pt(14).gap(8).items_center()
        .child(words(t, this.error ?? (this.visibility ? "" : "Pick Private or Public to create it."), { grow: true, size: "small", tone: this.error ? "blocked" : "dim" }))
        .child(button(t, "rm-cancel", "Cancel", () => this.close(), { size: "dialog" }))
        .child(button(t, "rm-create", this.busy ? "Creating…" : "Create", (cx) => this.create(cx), { size: "dialog", kind: "primary", disabled: !this.visibility || this.busy })));
  }
}

export default {
  dialogs: { "repo-missing": MissingRepoDialog },
};
