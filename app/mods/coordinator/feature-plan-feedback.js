// Plan feedback, its UI side (its hub side is hub/feature-plan-feedback.js): Request changes beside a document a slot's
// Runbook waits for the user to review (features.js docButtons), opening a popup for what should change in its newest
// version. Send records it on the document's issue and tells the slots waiting on it, through the hub.

import { v_flex, h_flex, TextareaState } from "gpui-base";
import { fieldState } from "./drafts.js";
import { openOverlay, closeOverlay, props } from "herdr";
import { words, button, textArea } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label } from "./ui.js";
import { featureAction } from "./hub-features.js";
import { reportError } from "./errors.js";

const openPlanFeedback = ({ issue, document, version }) => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height: 0.5, props: { dialog: "plan-feedback", issue, document, version } });

export class PlanFeedbackDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    const { issue, document } = props();
    this.text = fieldState(`changes:${issue}:${document}`, TextareaState, { placeholder: "What should change?", rows: 6 });
    this.text.on("change", (_e, cx) => { this.error = null; cx.notify(); });
    this.busy = false;
    this.error = null;
    this.text.focus();
    cx.notify();
  }

  close() {
    closeOverlay(this.overlay);
  }

  send(cx) {
    const { issue, document, version } = props();
    const text = this.text.value().trim();
    if (this.busy) return;
    if (!text) {
      this.error = "Say what to change first.";
      cx.notify();
      return;
    }
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await featureAction("plan-feedback", issue.split("#")[0], "send", { issue, document, version, text });
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("plan-feedback", e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  render(t) {
    const { issue, document, version } = props();
    return dialogFrame(v_flex().id("plan-feedback").size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, `Request changes to ${document}`, () => this.close()))
      .child(intro(t, `About version ${version} of ${document} on ${issue}: recorded on the issue and sent to the slot waiting on it, which revises it and puts the new version before you.`))
      .child(v_flex().id("plan-feedback-body").flex_1().min_h(0).overflow_y_scrollbar()
        .child(label(t, "What should change?"))
        .child(textArea(t, this.text, true, "plan-feedback-text")))
      .child(h_flex().pt(14).gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .child(button(t, "plan-feedback-cancel", "Cancel", () => this.close(), { size: "dialog" }))
        .child(button(t, "plan-feedback-send", this.busy ? "Sending…" : "Send", (cx) => this.send(cx), { size: "dialog", kind: "primary" })));
  }
}

export default {
  dialogs: { "plan-feedback": PlanFeedbackDialog },
  docButtons: (t, { id, issue, document, version }) => [
    button(t, `${id}-changes`, "Request changes", () => openPlanFeedback({ issue, document, version }), { kind: "quiet", tooltip: `Tell the slot waiting on ${document} what should change in version ${version}`, stop: true }),
  ],
};
