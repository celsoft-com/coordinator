// Issues: the hub's issues, in the side panel beside Files and Changes. A list,
// open ones first; a click shows one in place (its description, repos, and
// whether its track has started), with Start, Edit and Close. An issue's track
// exists only once it's started: Start makes its slots, one per repo.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { openOverlay, spaces, notify } from "herdr";
import { settings } from "./settings.js";
import { slotOf } from "./shared.js";
import { coordJson } from "./issue-dialog.js";
import { startIssue } from "./slots.js";

const EVERY_MS = 10_000;

export const openIssueDialog = (p) => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height: 640, props: { dialog: "issue", ...p } });

export class IssuesView {
  constructor(_view, cx) {
    this.issues = null;
    this.open = null;
    this.closed = false;
    this.error = null;
    this.busy = null;
    this.filter = InputState.new({ placeholder: "Filter issues" });
    this.filter.on("change", (_e, cx) => cx.notify());
    cx.timer.every(EVERY_MS, (cx) => this.read(cx));
    this.read(cx);
  }

  read(cx) {
    const hub = settings().hub;
    if (!hub || this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      try {
        const next = await coordJson(hub.machine, "issue", "ls", "--all");
        if (JSON.stringify(next) !== JSON.stringify(this.issues)) {
          this.issues = next;
          cx.notify();
        }
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e);
        cx.notify();
      }
      this.reading = false;
    });
  }

  // The repos with a slot on this issue's track on the hub: its track has started when there's one.
  slots(slug) {
    const hub = settings().hub;
    return spaces().filter((s) => (s.machine ?? null) === (hub?.machine ?? null) && slotOf(s.folder)?.track === slug).map((s) => slotOf(s.folder).repo);
  }

  act(cx, label, work) {
    if (this.busy) return;
    this.busy = label;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work();
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = null;
      this.read(cx);
      cx.notify();
    });
  }

  button(t, id, text, primary, onClick) {
    return div().id(id).h(26).px(10).flex().items_center().rounded(7).cursor_pointer().text_size(12).font_medium()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => s.opacity(0.88))
      .on_click((_e, cx) => onClick(cx))
      .child(text);
  }

  link(t, id, label, onClick) {
    return div().id(id).text_size(12).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(onClick).child(label);
  }

  list(t) {
    const q = this.filter.value().trim().toLowerCase();
    const shown = (this.issues ?? [])
      .filter((i) => (this.closed ? i.state === "closed" : i.state === "open"))
      .filter((i) => !q || `${i.slug} ${i.title}`.toLowerCase().includes(q));
    return v_flex().flex_1().min_h(0)
      .child(h_flex().px(10).pt(8).pb(4).gap(8).items_center()
        .child(div().flex_1().h(28).px(8).flex().items_center().rounded(7).bg(t.surface).border_1().border_color(t.border).text_size(12.5).child(Input.new(this.filter)))
        .child(this.link(t, "iv-state", this.closed ? "Open" : "Closed", (_e, cx) => { this.closed = !this.closed; cx.notify(); })))
      .child(v_flex().id("iv-list").flex_1().min_h(0).overflow_y_scrollbar().p(6)
        .when(this.issues === null && !this.error, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(settings().hub ? "Reading issues…" : "No hub yet: choose one in Coordinator's Settings.")))
        .when(this.issues !== null && shown.length === 0, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(q ? "No issue matches." : this.closed ? "No closed issues." : "No open issues. New issue makes one.")))
        .children(shown.map((i) => {
          const started = this.slots(i.slug).length > 0;
          return h_flex().id(`iv-${i.slug}`).px(8).py(5).gap(9).items_center().rounded(8).cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.open = i.slug; cx.notify(); })
            .child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(started ? t.foreground : t.dim))
            .child(v_flex().flex_1().min_w(0)
              .child(div().truncate().text_color(t.foreground).child(i.title))
              .child(div().truncate().text_size(11).text_color(t.dim).child(`${i.slug}${i.repos.length ? ` · ${i.repos.join(", ")}` : ""}`)))
            .when(started, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.working).child("Started")));
        })));
  }

  detail(t, i) {
    const slots = this.slots(i.slug);
    const missing = i.repos.filter((r) => !slots.includes(r));
    const hub = settings().hub;
    return v_flex().flex_1().min_h(0)
      .child(v_flex().id("iv-detail").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(8)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(i.title))
        .child(div().text_size(11.5).text_color(t.dim).child(
          `Track ${i.slug} · ${i.state === "closed" ? "closed" : slots.length ? `started: ${slots.join(", ")}` : "not started"}${i.repos.length ? ` · repos: ${i.repos.join(", ")}` : " · no repos yet"}`))
        .child(i.body.trim() ? TextView.markdown(`iv-body-${i.slug}`, i.body) : div().text_size(12).text_color(t.dim).child("No description.")))
      .child(h_flex().px(14).py(10).gap(8).items_center().border_t(1).border_color(t.border)
        .when(i.state === "open" && (slots.length === 0 || missing.length > 0), (el) => el.child(this.button(t, "iv-start", this.busy === "start" ? "Starting…" : slots.length ? `Start ${missing.join(", ")}` : "Start", true,
          (cx) => this.act(cx, "start", async () => notify({ title: `${i.slug} started`, body: await startIssue(hub.machine, settings().development, i), level: "info" })))))
        .child(this.button(t, "iv-edit", "Edit", false, () => openIssueDialog({ slug: i.slug })))
        .child(this.button(t, "iv-state", i.state === "closed" ? "Reopen" : "Close issue", false,
          (cx) => this.act(cx, "state", () => coordJson(hub.machine, "issue", i.state === "closed" ? "reopen" : "close", i.slug))))
        .when(Boolean(this.error), (el) => el.child(div().flex_1().text_size(11.5).text_color(t.blocked).child(this.error))));
  }

  render(t) {
    const i = this.open ? (this.issues ?? []).find((x) => x.slug === this.open) : null;
    return v_flex().id("issues").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(i), (el) => el.child(div().id("iv-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.open = null; cx.notify(); }).child("←")))
        .child(div().font_semibold().child("Issues"))
        .child(div().flex_1())
        .child(this.link(t, "iv-new", "New issue", () => openIssueDialog({}))))
      .child(i ? this.detail(t, i) : this.list(t))
      .when(!i && Boolean(this.error), (el) => el.child(div().px(14).pb(8).text_size(11.5).text_color(t.blocked).child(this.error)));
  }
}
