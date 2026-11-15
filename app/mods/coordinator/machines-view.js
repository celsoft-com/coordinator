// Machines: each machine agents run on, with its memory, swap, disk and load as compact meters, the throttle's lower
// and upper limits marked on memory and swap, how the throttle stands there and how many agents run there. In
// Herdr's side panel beside Files and Changes; each machine read every 10 seconds while it's shown.

import { v_flex } from "gpui-base";
import { agents, spaces } from "herdr";
import { hub as chosenHub } from "./store.js";
import { hubState, follow } from "./hub-state.js";
import { throttleOf } from "./shared/derive.js";
import { sameMachine } from "./machine.js";
import { panelShown } from "./layout.js";
import { statRows, levelBadge, readStats, statsOf } from "./machine-stats.js";
import { THROTTLE_LIMITS } from "./shared/shared.js";
import { badge } from "./ui-controls.js";
import { panelFrame, note, machineCard, statRow } from "./ui.js";

const READ_MS = 10_000;

export class MachinesView {
  constructor(_view, cx) {
    follow(cx);
    this.read(cx);
    cx.timer.every(READ_MS, (cx) => panelShown("machines") && this.read(cx));
  }

  read(cx) {
    const hub = chosenHub();
    if (!hub || this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      await readStats(hub).catch(() => null);
      this.reading = false;
      cx.notify();
    });
  }

  card(t, m, levels, limits) {
    const level = levelBadge(levels[m.machine]?.level);
    const running = agents().filter((a) => sameMachine(spaces().find((s) => s.id === a.space)?.machine ?? null, m.machine)).length;
    return machineCard(t, `mv-${m.machine}`, {
      name: m.machine,
      badge: level ? badge(t, level[0], level[1]) : null,
      detail: m.error ? "Out of reach" : `${running} agent${running === 1 ? "" : "s"}`,
      rows: m.reading ? statRows(m.reading, limits).map((r) => statRow(t, `mv-${m.machine}-${r.name.toLowerCase()}`, r))
        : [note(t, m.error ? m.error : "Reading…")],
    });
  }

  render(t) {
    const hub = chosenHub();
    if (!hub) return panelFrame(t, "machines", "Machines", v_flex().p(14).child(note(t, "No hub yet: pick one in Coordinator's Settings, Hub.")));
    const machines = statsOf(hub);
    const state = hubState();
    const levels = state ? throttleOf(state).machines : {};
    const limits = state?.hub?.throttle === false ? null : THROTTLE_LIMITS;
    const body = v_flex().id("mv-list").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(10).pb(12).gap(8)
      .children(machines.length ? machines.map((m) => this.card(t, m, levels, limits)) : [note(t, "No machine runs agents yet: switch one on in Settings, Hub, Machines.")]);
    return panelFrame(t, "machines", "Machines", body);
  }
}
