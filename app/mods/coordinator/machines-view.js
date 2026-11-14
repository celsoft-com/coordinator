// Machines: each machine agents run on, with its memory, swap, disk and load as compact meters, the throttle's lower
// and upper limits marked on each, and how the throttle stands there. In Herdr's side panel beside Files and
// Changes.

import { v_flex } from "gpui-base";
import { hub as chosenHub } from "./store.js";
import { follow } from "./hub-state.js";
import { statRows, levelBadge } from "./machine-stats.js";
import { badge } from "./ui-controls.js";
import { panelFrame, note, machineCard, statRow } from "./ui.js";

const GB = 1024 ** 3;
// Sample readings, until the panel reads the machines.
const SAMPLE = [
  { name: "2026-mac-mini", level: "ok", agents: 3, reading: { memory: { total: 16 * GB, available: 8.5 * GB }, swap: 0.4 * GB, disk: { free: 312 * GB, total: 460 * GB }, load: { now: 2.1, cores: 10 } } },
  { name: "seans-mac-mini", level: "soft", agents: 5, reading: { memory: { total: 16 * GB, available: 1.9 * GB }, swap: 9.1 * GB, disk: { free: 41 * GB, total: 228 * GB }, load: { now: 6.4, cores: 8 } } },
];

export class MachinesView {
  constructor(_view, cx) {
    follow(cx);
  }

  card(t, m) {
    const level = levelBadge(m.level);
    return machineCard(t, `mv-${m.name}`, {
      name: m.name,
      badge: level ? badge(t, level[0], level[1]) : null,
      detail: `${m.agents} agent${m.agents === 1 ? "" : "s"}`,
      rows: statRows(m.reading).map((r) => statRow(t, `mv-${m.name}-${r.name.toLowerCase()}`, r)),
    });
  }

  render(t) {
    if (!chosenHub()) return panelFrame(t, "machines", "Machines", v_flex().p(14).child(note(t, "No hub yet: pick one in Coordinator's Settings, Hub.")));
    const body = v_flex().id("mv-list").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(10).pb(12).gap(8)
      .children(SAMPLE.map((m) => this.card(t, m)));
    return panelFrame(t, "machines", "Machines", body, { right: badge(t, "Sample", "warning") });
  }
}
