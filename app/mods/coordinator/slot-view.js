// Slot: the focused space's slot, in the side panel beside Files and Changes,
// following focus as they do: its track and issue, stage, agent, latest
// message, landing, and its own properties and badges.
// MOCKUP: landing, properties and badges are sample values until the look is approved.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { focused, spaces, agents, terminals } from "herdr";
import { slotOf, LABEL } from "./shared.js";
import { machineLabel } from "./machine.js";
import { panelFrame, sectionHeading, fact, text, badge } from "./ui.js";

const SAMPLE = {
  landing: { state: "PR open", tone: "working", label: "#42", link: "https://github.com/org/repo/pull/42" },
  properties: [
    { name: "Preview", value: "pr-42.preview.example.com", link: "https://pr-42.preview.example.com" },
    { name: "Version", value: "0.3.1" },
  ],
  badges: [
    { label: "Release: Publishing", tone: "working" },
    { label: "Needs review", tone: "blocked" },
  ],
};

const human = (word) => word.charAt(0).toUpperCase() + word.slice(1).replace(/_/g, " ");

export class SlotView {
  constructor(_view, _cx) {}

  render(t, _cx) {
    const f = focused();
    const space = f ? spaces().find((s) => s.id === f.space) : null;
    const slot = space ? slotOf(space.folder) : null;
    const frame = (body, title) =>
      panelFrame(t, "slot", "Slot", v_flex().id("slot-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(12).child(body), {
        right: title ? div().min_w(0).truncate().text_size(12).text_color(t.dim).child(title) : null,
      });
    if (!slot) return frame(div().pt(14).text_size(12.5).text_color(t.dim).child("The focused space isn't a slot: open an agent's space to see its slot."));
    const a = agents().find((x) => x.space === space.id);
    const labels = a ? terminals().find((x) => x.address === a.address)?.labels ?? {} : {};
    const stage = labels[LABEL.stage];
    const stageText = labels[LABEL.stageText];
    const said = labels[LABEL.message];
    const name = `${slot.repo}@${slot.track}`;
    const agentState = !a ? "No agent running" : { working: "Working", blocked: "Needs you", done: "Done", idle: "Idle" }[a.status] ?? a.status;
    return frame(
      v_flex()
        .child(sectionHeading(t, "Slot"))
        .child(fact(t, "Track", h_flex().gap(6).items_center().child(svg("mods/workspace-chrome/branch.svg").size(12).text_color(t.foreground)).child(text(t, slot.track))))
        .child(fact(t, "Repo", text(t, slot.repo)))
        .child(fact(t, "Machine", text(t, machineLabel(space.machine))))
        .child(fact(t, "Agent", text(t, agentState, a ? t.foreground : t.dim)))
        .child(fact(t, "Stage", stage ? h_flex().child(badge(t, stage === "pr" ? "PR open" : human(stage), { landing: "working", pr: "working", landed: "done" }[stage])) : text(t, "Not named yet", t.dim),
          stageText ? text(t, stageText, t.muted) : null))
        .child(fact(t, "Message", text(t, said ?? "None yet", said ? t.foreground : t.dim)))
        .child(sectionHeading(t, "Landing", { sample: true }))
        .child(fact(t, "State", h_flex().gap(8).items_center().child(badge(t, SAMPLE.landing.state, SAMPLE.landing.tone))
          .child(div().id("slot-pr").text_size(12.5).text_color(t.accent).cursor_pointer().child(SAMPLE.landing.label))))
        .child(sectionHeading(t, "Properties", { sample: true }))
        .children(SAMPLE.properties.map((p) => fact(t, p.name, text(t, p.value, p.link ? t.accent : t.foreground))))
        .child(sectionHeading(t, "Badges", { sample: true }))
        .child(h_flex().gap(6).flex_wrap().children(SAMPLE.badges.map((b) => badge(t, b.label, b.tone)))),
      name,
    );
  }
}
