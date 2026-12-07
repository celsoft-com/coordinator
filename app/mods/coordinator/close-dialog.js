// The Close Prompt, opened by closing a slot (the Slot view's Close) or an issue (its popup, its dialog): a checkbox
// for each thing it can close, the one clicked ticked and the rest not, so nothing more closes unless ticked. A
// slot's issue is offered when it's the issue's last Open Slot; an issue's Open Slots are offered, each saying
// what work it hasn't landed. What it lists is close.js's.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { closeOverlay, openOverlay, props } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { slotRecordOf } from "./shared/derive.js";
import { machineLabel } from "./machine.js";
import { slotState, placeOf } from "./slots.js";
import { closeChoices, closeTicked } from "./close.js";
import { words, button } from "./ui-controls.js";
import { tilde, dialogFrame, dialogHeader, intro, checkRow, note } from "./ui.js";
import { post } from "./notices.js";
import { reportError } from "./errors.js";

// Opens the Close Prompt for a slot's space ({ space }: its id) or an issue ({ slug }).
export const openClose = (from) => openOverlay({ mod: "coordinator", kind: "dialog", width: 540, height: 440, props: { dialog: "close", ...from } });

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export class CloseDialog {
  constructor(_view, cx) {
    this.handle = cx.focus_handle();
    const p = props() ?? {};
    this.from = p.slug ? { slug: p.slug } : { space: p.space };
    // Ticked or not, by slot name and "issue"; what the user clicked starts ticked.
    this.ticks = new Map();
    // What each slot's worktree holds (read by the hub, slots.js slotState), or { error }, by name, read once.
    this.states = {};
    this.error = null;
    this.busy = false;
    this.handle.focus();
    follow(cx, () => this.look(cx));
    this.look(cx);
  }

  get choices() {
    return closeChoices(hubState() ?? {}, this.from);
  }

  ticked(key) {
    return this.ticks.get(key) ?? key === this.choices.clicked;
  }

  // Each slot listed has its worktree read on its machine, once.
  look(cx) {
    for (const s of this.choices.slots) {
      if (s.name in this.states) continue;
      this.states[s.name] = null;
      cx.spawn(async (cx) => {
        try {
          this.states[s.name] = await slotState(s.name, s.machine);
        } catch (e) {
          this.states[s.name] = { error: String(e?.message ?? e) };
          reportError("close dialog", e);
        }
        cx.notify();
      });
    }
  }

  // What's ticked, when it can all be closed: every ticked slot's worktree read. Else null.
  ready() {
    const c = this.choices;
    const keys = new Set([...c.slots.map((s) => s.name), ...(c.issue ? ["issue"] : [])].filter((k) => this.ticked(k)));
    if (!keys.size || c.slots.some((s) => keys.has(s.name) && (!this.states[s.name] || this.states[s.name].error))) return null;
    return keys;
  }

  close() {
    closeOverlay(props().overlay);
  }

  run(cx) {
    const keys = this.ready();
    if (this.busy || !keys) return;
    const choices = this.choices;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const closed = await closeTicked(choices, keys, this.states);
        post({ title: `Closed ${closed.join(", ")}`, body: closed.some((c) => c.includes("@")) ? "A branch holding work not landed stays." : "", level: "info" });
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("close dialog", e);
        this.busy = false;
        cx.notify();
      }
    });
  }

  tick(key, cx) {
    this.ticks.set(key, !this.ticked(key));
    cx.notify();
  }

  // A slot's line: what closing it does, its open pull request, and the work it hasn't landed.
  slotRow(t, s) {
    const st = this.states[s.name];
    const pr = slotRecordOf(hubState() ?? {}, s.name).landing;
    const detail = [
      `Closes its agent and space, and deletes its worktree, ${s.space ? tilde(placeOf(s.space)) : `~/.herdr/worktrees/${s.name.replace("@", "/")}`}, on ${machineLabel(s.machine)}, its branch with it once landed, and takes the slot off the list.`,
      pr?.state === "pr" ? `Its pull request stays open (${pr.url}), and still lands it when it merges; the slot leaves the list then.` : null,
    ].filter(Boolean).join(" ");
    const lost = st && !st.gone && !st.error ? [
      st.dirty ? `${plural(st.dirty, "uncommitted change")}, lost on closing` : null,
      st.unlanded ? `${plural(st.unlanded, "commit")} not landed, kept on its branch${st.unpushed ? ` (${st.unpushed} only on ${machineLabel(s.machine)})` : ""}` : null,
    ].filter(Boolean) : [];
    const warn = st?.error ? `Couldn't look at its worktree: ${st.error}` : lost.length ? `Unlanded work: ${lost.join("; ")}.` : null;
    return checkRow(t, `cl-${s.name}`, { on: this.ticked(s.name), name: `Slot ${s.name}`, detail, warn, onClick: (cx) => this.tick(s.name, cx) });
  }

  issueRow(t, c) {
    const detail = `"${c.issue.title}".${c.clicked === "issue" ? "" : " This is its last open slot."}`;
    return checkRow(t, "cl-issue", { on: this.ticked("issue"), name: `Issue ${c.issue.slug}`, detail, onClick: (cx) => this.tick("issue", cx) });
  }

  render(t) {
    const c = this.choices;
    const title = this.from.slug ? `Close issue ${this.from.slug}?` : `Close ${c.slots[0]?.name ?? "this space"}?`;
    const rows = [...c.slots.map((s) => this.slotRow(t, s)), ...(c.issue ? [this.issueRow(t, c)] : [])];
    if (c.clicked === "issue") rows.unshift(rows.pop());
    const checking = c.slots.some((s) => !this.states[s.name]);
    const gone = !c.clicked ? (this.from.slug ? (hubState() ? "This issue is gone." : "Reading the issue…") : "This space is gone already.") : null;
    return dialogFrame(v_flex().id("close").track_focus(this.handle).size_full().min_h(0).p(18).gap(6), t)
      .on_key_down((e, cx) => {
        if (e.key === "escape") this.close();
        else if (e.key === "enter") this.run(cx);
        else return;
        cx.stop_propagation();
      })
      .child(dialogHeader(t, title, () => this.close()))
      .child(intro(t, gone ?? "Pick what to close. What you leave unticked stays."))
      .child(v_flex().id("close-rows").flex_1().min_h(0).overflow_y_scrollbar().gap(2)
        .children(rows)
        .when(Boolean(c.keeps), (el) => el.child(note(t, c.keeps ? `Issue ${c.keeps.slug} stays open: ${c.keeps.open.join(", ")} ${c.keeps.open.length > 1 ? "are" : "is"} still open.` : "")))
        .when(checking, (el) => el.child(note(t, "Checking for unlanded work…"))))
      .child(div().pt(6).child(h_flex().gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .child(button(t, "cl-cancel", "Cancel", () => this.close(), { size: "dialog" }))
        .child(button(t, "cl-close", this.busy ? "Closing…" : "Close", (cx) => this.run(cx), { size: "dialog", kind: "primary", disabled: !this.ready() || this.busy }))));
  }
}
