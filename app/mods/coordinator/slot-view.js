// Slot: the focused space's slot, in the side panel beside Files and Changes,
// following focus as they do: its track and issue, stage, agent, latest
// message, landing, and its own properties and badges.
// MOCKUP: landing, properties and badges are sample values until the look is approved.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { focused, spaces, agents, terminals } from "herdr";
import { slotOf } from "./shared.js";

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

  heading(t, text, sample) {
    return h_flex().pt(14).pb(6).gap(8).items_center()
      .child(div().text_size(11).font_semibold().text_color(t.dim).child(text.toUpperCase()))
      .when(sample, (el) => el.child(div().px(5).rounded(4).bg(t.dim + "26").text_size(10).text_color(t.dim).child("Sample")));
  }

  // One fact: its name on the left, its value on the right, as Files lists a file's details.
  row(t, name, value, extra) {
    return h_flex().w_full().py(5).gap(12).items_start()
      .child(div().w(90).flex_none().text_size(12).text_color(t.dim).child(name))
      .child(v_flex().flex_1().min_w(0).gap(2).child(value).when(Boolean(extra), (el) => el.child(extra)));
  }

  text(t, s, color = t.foreground) {
    return div().min_w(0).text_size(12.5).line_height("18px").text_color(color).child(s);
  }

  chip(t, label, tone) {
    const color = tone ? t[tone] : t.muted;
    return div().flex_none().px(6).h(18).rounded(5).bg((tone ? t[tone] : t.dim) + "26").text_size(10.5).font_semibold().text_color(color).flex().items_center().child(label);
  }

  render(t, _cx) {
    const f = focused();
    const space = f ? spaces().find((s) => s.id === f.space) : null;
    const slot = space ? slotOf(space.folder) : null;
    const frame = (body, title) =>
      v_flex().id("slot").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
        .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
          .child(div().font_semibold().child("Slot"))
          .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(title ?? "")))
        .child(v_flex().id("slot-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).pb(14).child(body));
    if (!slot) return frame(div().pt(14).text_size(12.5).text_color(t.dim).child("The focused space isn't a slot: open an agent's space to see its slot."));
    const a = agents().find((x) => x.space === space.id);
    const labels = a ? terminals().find((x) => x.address === a.address)?.labels ?? {} : {};
    const stage = labels["coord.stage"];
    const stageText = labels["coord.stage_text"];
    const said = labels["coord.msg"];
    const name = `${slot.repo}@${slot.track}`;
    const agentState = !a ? "No agent running" : { working: "Working", blocked: "Needs you", done: "Done", idle: "Idle" }[a.status] ?? a.status;
    return frame(
      v_flex()
        .child(this.heading(t, "Slot"))
        .child(this.row(t, "Track", h_flex().gap(6).items_center().child(svg("mods/workspace-chrome/branch.svg").size(12).text_color(t.foreground)).child(this.text(t, slot.track))))
        .child(this.row(t, "Repo", this.text(t, slot.repo)))
        .child(this.row(t, "Machine", this.text(t, space.machine ?? "this computer")))
        .child(this.row(t, "Agent", this.text(t, agentState, a ? t.foreground : t.dim)))
        .child(this.row(t, "Stage", stage ? h_flex().child(this.chip(t, stage === "pr" ? "PR open" : human(stage), { landing: "working", pr: "working", landed: "done" }[stage])) : this.text(t, "Not named yet", t.dim),
          stageText ? this.text(t, stageText, t.muted) : null))
        .child(this.row(t, "Message", this.text(t, said ?? "None yet", said ? t.foreground : t.dim)))
        .child(this.heading(t, "Landing", true))
        .child(this.row(t, "State", h_flex().gap(8).items_center().child(this.chip(t, SAMPLE.landing.state, SAMPLE.landing.tone))
          .child(div().id("slot-pr").text_size(12.5).text_color(t.accent).cursor_pointer().child(SAMPLE.landing.label))))
        .child(this.heading(t, "Properties", true))
        .children(SAMPLE.properties.map((p) => this.row(t, p.name, this.text(t, p.value, p.link ? t.accent : t.foreground))))
        .child(this.heading(t, "Badges", true))
        .child(h_flex().gap(6).flex_wrap().children(SAMPLE.badges.map((b) => this.chip(t, b.label, b.tone)))),
      name,
    );
  }
}
