// The setup guide (what a hub lacks, what to do, the command, Copy) and the setup dialog. Checking is check.js's.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, props, settings as appSettings } from "herdr";
import { connectGitHub } from "./github.js";
import { hubOf } from "./store.js";
import { checksOf, recheck, openShell, TRUST } from "./check.js";
import { sh } from "./machine.js";
import { smallButton, copyButton, dialogHeader, intro } from "./ui.js";
import { machineKey, machineLabel } from "./machine.js";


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
    await sh(machine, TRUST);
    checkAgain(machine, cx);
  });
}

// What a hub lacks, each with what to do and the command to run there, then Open a shell there and Check again.
export function setupGuide(t, machine, { only } = {}) {
  const c = checksOf(machine);
  const problems = (c?.problems ?? []).filter((p) => !only || only(p));
  const id = machineKey(machine) || "local";
  return v_flex().w_full().min_w(0).gap(6)
    .children(problems.map((p, i) => v_flex().id(`ck-${id}-${i}`).w_full().min_w(0).p(10).gap(5).rounded(8).bg(t.surface).border_1().border_color(t.border)
      .child(h_flex().w_full().min_w(0).gap(8).items_start()
        .child(div().mt(5).size(7).flex_none().rounded(4).bg(p.level === "error" ? t.blocked : t.idle ?? t.dim))
        .child(div().flex_1().min_w(0).text_size(12.5).line_height("18px").text_color(t.foreground).child(p.say)))
      .child(div().w_full().min_w(0).pl(15).text_size(12).line_height("17px").text_color(t.muted).child(p.fix))
      .when(Boolean(p.cmd), (el) => el.child(h_flex().ml(15).min_w(0).px(8).py(5).gap(8).items_start().rounded(6).bg(t.background).border_1().border_color(t.border)
        .child(div().flex_1().min_w(0).font_family(appSettings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.foreground).child(p.cmd ?? ""))
        // Copy, as Herdr's Spaces list copies a machine's login command.
        .child(copyButton(t, `ck-copy-${id}-${i}`, p.cmd, copied === p.cmd, (v) => (copied = v)))))
      .when(p.action === "trust", (el) => el.child(h_flex().pl(15).child(smallButton(t, `ck-trust-${id}-${i}`, "Trust it", (cx) => trustWorktrees(machine, cx), { strong: true }))))
      .when(p.action === "github", (el) => el.child(h_flex().pl(15).child(smallButton(t, `ck-gh-${id}-${i}`, "Connect GitHub", (cx) => connectGitHub(machine, cx), { strong: true }))))))
    .child(h_flex().pt(2).gap(8).items_center()
      .child(smallButton(t, `ck-shell-${id}`, "Open a shell there", () => openShell(machine)))
      .child(smallButton(t, `ck-again-${id}`, busy.has(machineKey(machine)) ? "Checking…" : "Check again", (cx) => checkAgain(machine, cx), { strong: true }))
      .child(div().flex_1())
      .when(Boolean(c), (el) => el.child(div().text_size(11).text_color(t.dim).child(`Checked ${new Date(c.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`))));
}

// What a hub lacks and how to fix each, as a dialog.
export class CheckDialog {
  constructor(_view, cx) {
    this.machine = props()?.hub || null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    checkAgain(this.machine, cx);
  }

  close() {
    closeOverlay(props().overlay);
  }

  render(t) {
    const c = checksOf(this.machine);
    const problems = c?.problems ?? [];
    return v_flex().id("check").track_focus(this.handle).size_full().min_w(0).p(18).gap(10).bg(t.popover).text_color(t.foreground).text_size(13)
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
