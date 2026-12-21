// The setup guide (what a hub lacks, what to do, the command, Copy) and the setup dialog. Checking is check.js's.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { hubOf } from "./store.js";
import { checksOf, recheck, openShell, trustWorktrees as trust, installNode } from "./check.js";
import { openSettings } from "./layout.js";
import { machineKey, machineLabel } from "./machine.js";
import { words, button, copyButton } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, command, problem } from "./ui.js";


export const openCheck = (machine) => openOverlay({ mod: "coordinator", kind: "dialog", width: 600, height: 0.8, props: { dialog: "check", hub: machineKey(machine) } });

const busy = new Set();
// The command last copied, shown as Copied.
let copied = null;

// Checks a hub again from a click, redrawing the copy that asked.
export function checkAgain(machine, cx) {
  if (busy.has(machineKey(machine))) return;
  busy.add(machineKey(machine));
  cx.notify();
  cx.spawn(async (cx) => {
    await recheck(machine, hubOf(machine)?.development ?? "~/Development");
    busy.delete(machineKey(machine));
    cx.notify();
  });
}

// Herdr's worktrees folder trusted in Claude's settings there (the user's click is the answer), then checked again.
function trustWorktrees(machine, cx) {
  cx.spawn(async (cx) => {
    await trust(machine);
    checkAgain(machine, cx);
  });
}

// Node installed there by the hub (the user's click is the answer): the machines installing now, and why the hub
// refused one, by machine. How it went otherwise comes back in the machine's check.
const installing = new Set();
const refusedInstall = new Map();
function install(machine, cx) {
  const key = machineKey(machine);
  if (installing.has(key)) return;
  installing.add(key);
  refusedInstall.delete(key);
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await installNode(machine);
    } catch (e) {
      refusedInstall.set(key, e.message);
    }
    installing.delete(key);
    cx.notify();
  });
}

// What a hub lacks, each with what to do and the command to run there, then Open a shell there and Check again.
export function setupGuide(t, machine, { only } = {}) {
  const c = checksOf(machine);
  const problems = (c?.problems ?? []).filter((p) => !only || only(p));
  const id = machineKey(machine) || "local";
  return v_flex().w_full().min_w(0).gap(6)
    .children(problems.map((p, i) => problem(t, `ck-${id}-${i}`, {
      error: p.level === "error",
      say: p.say,
      fix: p.fix,
      // Copy, as Herdr's Spaces list copies a machine's login command.
      cmd: p.cmd ? command(t, `ck-cmd-${id}-${i}`, p.cmd, copyButton(t, `ck-copy-${id}-${i}`, p.cmd, copied === p.cmd, (v) => (copied = v))) : null,
    })
      .when(p.action === "install", (el) => el.child(h_flex().pl(15).gap(8).items_center()
        .child(button(t, `ck-install-${id}-${i}`, installing.has(machineKey(machine)) ? "Installing…" : "Install", (cx) => install(machine, cx), { kind: "primary" }))
        .when(refusedInstall.has(machineKey(machine)), (row) => row.child(words(t, refusedInstall.get(machineKey(machine)) ?? "", { grow: true, size: "small", tone: "blocked" })))))
      .when(p.action === "trust", (el) => el.child(h_flex().pl(15).child(button(t, `ck-trust-${id}-${i}`, "Trust it", (cx) => trustWorktrees(machine, cx), { kind: "primary" }))))
      .when(p.action === "github", (el) => el.child(h_flex().pl(15).child(button(t, `ck-gh-${id}-${i}`, "GitHub settings", () => openSettings("github"), { kind: "primary" }))))))
    .child(h_flex().pt(2).gap(8).items_center()
      .child(button(t, `ck-shell-${id}`, "Open a shell there", () => openShell(machine)))
      .child(button(t, `ck-again-${id}`, busy.has(machineKey(machine)) ? "Checking…" : "Check again", (cx) => checkAgain(machine, cx), { kind: "primary" }))
      .child(div().flex_1())
      .when(Boolean(c), (el) => el.child(words(t, `Checked ${new Date(c.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`, { size: "tiny", tone: "dim" }))));
}

// What a hub lacks and how to fix each, as a dialog.
export class CheckDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.machine = props()?.hub || null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    checkAgain(this.machine, cx);
  }

  close() {
    closeOverlay(this.overlay);
  }

  render(t) {
    const c = checksOf(this.machine);
    const problems = c?.problems ?? [];
    return dialogFrame(v_flex().id("check").track_focus(this.handle).size_full().min_w(0).p(18).gap(10), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, `Setting up ${machineLabel(this.machine)}`, () => this.close()))
      .child(intro(t, !c ? "Checking…" : problems.length === 0 ? "Everything a hub needs is there." : "Run each command in a shell there, then check again. Coordinator puts its own coord on the machine; these are the tools it needs."))
      .child(v_flex().id("ck-list").w_full().flex_1().min_h(0).overflow_y_scrollbar().child(setupGuide(t, this.machine)));
  }
}
