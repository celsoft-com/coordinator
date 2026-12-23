// A slot's terminal brought to the front, whatever it has: its agent, else its shell, else one the hub opens in its
// worktree first. While that opens, a dialog takes the keyboard, so nothing typed reaches the terminal of the slot left
// behind; it closes as the slot's space comes into this app, which it then brings to the front, or says why there's no
// terminal to show. Esc closes it, and nothing comes to the front after.

import { v_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, run, terminals } from "herdr";
import { coordJson } from "./install.js";
import { hubState } from "./hub-state.js";
import { machineLabel } from "./machine.js";
import { post } from "./notices.js";
import { LABEL } from "./shared/shared.js";
import { agentInSpace, herdrNow } from "./slots.js";
import { dialogFrame, dialogHeader, failure, progress } from "./ui.js";

const openShell = (slot) => coordJson(["slot", "shell", slot], { timeout: 120000 });
// The slots whose shell the hub is opening now, so a second click never asks again.
const asking = new Set();

// The slot's terminal in front, `local` what this app shows of it (herdrNow's { space, agent }), or its opening begun.
export function bringForward(slot, local) {
  if (!local?.space) return openOverlay({ mod: "coordinator", kind: "dialog", width: 460, height: 130, props: { dialog: "slot-opening", slot } });
  const labelled = (label) => terminals().some((t) => t.labels?.[label] === slot);
  const agent = agentInSpace(local.space);
  if (!agent) return run("space.select", { id: local.space.id });
  run("pane.focus", { pane: agent.pane });
  // An agent from before slots had a shell, or whose shell the user closed.
  if (labelled(LABEL.shell) || labelled(LABEL.watcher) || asking.has(slot) || !hubState()?.slots?.[slot]?.machine) return;
  asking.add(slot);
  openShell(slot)
    .catch((e) => post({ title: `Couldn't open ${slot}'s shell`, body: String(e?.message ?? e), level: "error" }))
    .finally(() => asking.delete(slot));
}

export class SlotOpeningDialog {
  constructor(_view, cx) {
    const p = props() ?? {};
    this.overlay = p.overlay;
    this.slot = p.slot;
    this.done = false;
    this.why = null;
    this.machine = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async (cx) => {
      try {
        this.machine = (await openShell(this.slot)).machine;
      } catch (e) {
        this.why = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  close() {
    if (this.done) return;
    this.done = true;
    closeOverlay(this.overlay);
  }

  // Herdr draws this again as its spaces change.
  render(t) {
    const space = this.done ? null : herdrNow().slots.get(this.slot)?.space;
    if (space) {
      run("space.select", { id: space.id });
      this.close();
    }
    return dialogFrame(v_flex().id("slot-opening").track_focus(this.handle).size_full().min_w(0).p(18).gap(10), t)
      .on_key_down((e, cx) => {
        cx.stop_propagation();
        if (e.key === "escape") this.close();
      })
      .child(dialogHeader(t, `Opening ${this.slot}'s terminal`, () => this.close()))
      .child(this.why ? failure(t, this.why) : progress(t, this.machine ? `It's open on ${machineLabel(this.machine)}: waiting for Herdr to show it` : "Asking the hub for its shell"));
  }
}
