// Remove slot: closes its space and deletes its worktree, keeping its branch, after saying what it means for
// its issue and what would be lost (uncommitted files, commits on no remote). Removing is slots.js's.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, closeOverlay, openOverlay, props, notify } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { issueOf, slotRecordOf } from "./derive.js";
import { slotState, removeSlot, placeOf, slotOfSpace } from "./slots.js";
import { words, button } from "./ui-controls.js";
import { tilde, dialogFrame, dialogHeader, intro, warning } from "./ui.js";


// Opens Remove slot for a slot's space.
export const openRemove = (space) => openOverlay({ mod: "coordinator", kind: "dialog", width: 540, height: 360, props: { dialog: "remove", space: space.id } });

export class RemoveDialog {
  constructor(_view, cx) {
    this.handle = cx.focus_handle();
    this.space = spaces().find((s) => s.id === props()?.space) ?? null;
    this.slot = this.space ? slotOfSpace(this.space) : null;
    this.state = null;
    this.error = null;
    this.busy = false;
    this.handle.focus();
    if (!this.space) return;
    const machine = this.space.machine ?? null;
    cx.spawn(async (cx) => {
      try {
        this.state = await slotState(machine, placeOf(this.space));
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
    follow(cx);
  }

  // The slot's issue and record, from this copy's State.
  get issue() {
    return this.slot && hubState() ? issueOf(hubState(), this.slot.track) : null;
  }
  get record() {
    return this.slot && hubState() ? slotRecordOf(hubState(), `${this.slot.repo}@${this.slot.track}`) : null;
  }

  close() {
    closeOverlay(props().overlay);
  }

  remove(cx) {
    if (this.busy || !this.state) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await removeSlot(this.space.machine ?? null, this.space, this.state);
        notify({ title: `${this.name()} removed`, body: `Its branch ${this.slot?.track ?? ""} stays.`, level: "info" });
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.busy = false;
        cx.notify();
      }
    });
  }

  name() {
    return this.slot ? `${this.slot.repo}@${this.slot.track}` : this.space?.name ?? "this space";
  }

  // What it means for its issue: back to not started, or nothing (it landed, or there's none).
  issueLine() {
    if (!hubState()) return "Looking at its issue…";
    if (!this.issue) return null;
    const mine = this.issue.slots?.find((s) => s.repo === this.slot.repo);
    if (mine?.status === "landed") return `It has landed on issue ${this.issue.slug}, "${this.issue.title}"; that stays.`;
    if (this.record?.landing?.state === "pr") return `Its pull request is still open (${this.record.landing.url}): removing doesn't close it, and when it merges the slot still counts as landed on issue ${this.issue.slug}.`;
    return `It's a slot of issue ${this.issue.slug}, "${this.issue.title}": the slot goes back to not started, and can be started again from the issue.`;
  }

  render(t) {
    const s = this.state;
    const losses = s && !s.gone
      ? [s.dirty && `It has ${s.dirty} uncommitted change${s.dirty > 1 ? "s" : ""}: they will be lost.`, s.unpushed && `It has ${s.unpushed} commit${s.unpushed > 1 ? "s" : ""} on no remote: they stay on the branch, but only on this machine.`].filter(Boolean)
      : [];
    return dialogFrame(v_flex().id("remove").track_focus(this.handle).size_full().min_h(0).p(18).gap(10), t)
      .on_key_down((e, cx) => {
        if (e.key === "escape") this.close();
        else if (e.key === "enter") this.remove(cx);
        else return;
        cx.stop_propagation();
      })
      .child(dialogHeader(t, `Remove ${this.name()}?`, () => this.close()))
      .child(intro(t, !this.space ? "This space is gone already." : `Closes its space and deletes its worktree, ${tilde(placeOf(this.space))}. Its branch, ${this.slot?.track ?? "its branch"}, stays.`))
      .when(Boolean(this.issueLine()), (el) => el.child(words(t, this.issueLine(), { size: "intro", tone: "muted" })))
      .children(losses.map((l) => warning(t, l)))
      .when(!s && !this.error && Boolean(this.space), (el) => el.child(words(t, "Checking for uncommitted work…", { size: "small", tone: "dim" })))
      .child(div().flex_1())
      .child(h_flex().gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .child(button(t, "rm-cancel", "Cancel", () => this.close(), { size: "dialog" }))
        .child(button(t, "rm-remove", this.busy ? "Removing…" : "Remove", (cx) => this.remove(cx), { size: "dialog", kind: "primary", disabled: !s || this.busy })));
  }
}
