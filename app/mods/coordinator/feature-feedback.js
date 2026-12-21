// Feedback, its UI side (its hub side is hub/feature-feedback.js): the one way the user files an issue from a slot
// (the + of its repo's issues, feature-repo-issues.js), a popup for filing an issue for the slot to work on, quickly: what's wrong or wanted, and screenshots, the clipboard's image as it opens
// and each one pasted after it (× takes one out). Send has Claude draft it as an issue of the slot's repo on the hub,
// the screenshots its document, and adds it to the slot's tasks.

import { v_flex, h_flex, TextareaState } from "gpui-base";
import { fieldState } from "./drafts.js";
import { openOverlay, closeOverlay, props, settings } from "herdr";
import { words, button, textArea, screenshot } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label } from "./ui.js";
import { clipboardImage, imageData, imageSize, forget } from "./clipboard.js";
import { featureAction } from "./hub-features.js";
import { reportError } from "./errors.js";

export const openFeedback = (slot, repo) => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height: 0.7, props: { dialog: "feedback", slot, repo } });

export class FeedbackDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.text = fieldState("text", TextareaState, { placeholder: "What's wrong, or wanted?", rows: 5 });
    this.text.on("change", (_e, cx) => { this.error = null; cx.notify(); });
    this.text.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.text.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    // A paste with no text: the clipboard's image, added to those here.
    this.text.on("paste_other", (_e, cx) => this.paste(cx));
    this.shots = [];
    // The screenshots' row's width, as Herdr last laid it out: each is scaled to fit it, drawn once it's known.
    this.room = null;
    this.reading = false;
    this.busy = false;
    this.error = null;
    this.focused = true;
    this.text.focus();
    this.paste(cx);
  }

  // The clipboard's image, added after those shown; one already here (the same bytes) isn't added again.
  paste(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const got = await clipboardImage();
        const data = got && (await imageData(got));
        if (got && this.shots.some((s) => s.data.b64 === data.b64)) {
          forget(got);
          this.error = "That image is here already.";
        } else if (got) this.shots.push({ ...got, data, size: imageSize(data) });
        else if (this.shots.length) this.error = "The clipboard holds no image now.";
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("feedback", e);
      }
      this.reading = false;
      cx.notify();
    });
  }

  // Herdr's sizes are zoomed; what's drawn is given in px at zoom 1, as Herdr's What's New sizes its images.
  measured(size, cx) {
    const room = size.width / settings().zoom;
    if (room === this.room) return;
    this.room = room;
    cx.notify();
  }

  remove(shot, cx) {
    forget(shot);
    this.shots = this.shots.filter((s) => s !== shot);
    cx.notify();
  }

  close() {
    this.shots.forEach(forget);
    closeOverlay(this.overlay);
  }

  send(cx) {
    const { slot } = props();
    const text = this.text.value().trim();
    if (this.busy) return;
    if (!text) {
      this.error = "Say what it's about first.";
      cx.notify();
      return;
    }
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const images = this.shots.map((s) => s.data);
        await featureAction("feedback", slot, "send", { text, images }, { timeout: 200000 });
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("feedback", e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  render(t) {
    const { slot, repo } = props();
    return dialogFrame(v_flex().id("feedback").size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, `Feedback for ${slot}`, () => this.close()))
      .child(intro(t, `Filed as an issue of ${repo}, drafted by Claude, and added to ${slot}'s tasks.`))
      .child(v_flex().id("fb-body").flex_1().min_h(0).overflow_y_scrollbar()
        .child(label(t, "What's it about?"))
        .child(textArea(t, this.text, this.focused))
        .child(label(t, "Screenshots"))
        .child(this.shots.length
          ? h_flex().id("fb-shots").w_full().gap(10).items_end().flex_wrap()
            .on_size_change((size, cx) => this.measured(size, cx))
            .children(this.room ? this.shots.map((s, i) => screenshot(t, `fb-shot-${i + 1}`, s.path, s.size, this.room, (cx) => this.remove(s, cx))) : [])
            .child(button(t, "fb-paste", this.reading ? "Reading…" : "Add from clipboard", (cx) => this.paste(cx), { size: "dialog" }))
          : h_flex().gap(10).items_center()
            .child(words(t, this.reading ? "Reading the clipboard…" : "None: the clipboard held no image. Copy one, then paste it here.", { grow: true, size: "small", tone: "dim" }))
            .child(button(t, "fb-paste", "Paste from clipboard", (cx) => this.paste(cx), { size: "dialog" }))))
      .child(h_flex().pt(14).gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .child(button(t, "fb-cancel", "Cancel", () => this.close(), { size: "dialog" }))
        .child(button(t, "fb-send", this.busy ? "Sending…" : "Send", (cx) => this.send(cx), { size: "dialog", kind: "primary" })));
  }
}

export default {
  dialogs: { feedback: FeedbackDialog },
};
