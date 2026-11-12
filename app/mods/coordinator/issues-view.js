// Issues: every hub's issues, in the side panel beside Files and Changes,
// under each hub's name when there are several. A click shows one in place
// (its description, repos, and whether its track has started), with Start,
// Edit and Close. An issue's track exists only once it's started: Start makes
// its slots on its hub, one per repo.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { openOverlay, notify, layout } from "herdr";
import { hubs, hubOf } from "./store.js";
import { machineLabel, changeStamps } from "./hub.js";
import { coordJson } from "./install.js";
import { startIssue } from "./slots.js";
import { checksOf } from "./check.js";
import { setupGuide } from "./check-view.js";

// Hubs say when issues change (changeStamps); this look is for a hub whose server isn't running.
const EVERY_MS = 60_000;

function find(node, id) {
  if (node?.id === id) return node;
  for (const c of node?.children ?? []) {
    const f = find(c, id);
    if (f) return f;
  }
  return null;
}
const issuesOpen = () => {
  const panel = find(layout(), "panel");
  return Boolean(panel && !panel.hidden && find(layout(), "panel-body")?.active === "issues");
};
const key = (machine) => machine ?? "";

export const openIssueDialog = (p) => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height: 660, props: { dialog: "issue", ...p } });

export class IssuesView {
  constructor(_view, cx) {
    this.issues = null; // [{ machine, ...issue }]
    this.errors = {}; // by hub
    this.open = null; // { machine, slug }
    this.closed = false;
    this.error = null;
    this.busy = null;
    this.filter = InputState.new({ placeholder: "Filter issues" });
    this.filter.on("change", (_e, cx) => cx.notify());
    cx.timer.every(EVERY_MS, (cx) => this.read(cx));
    this.read(cx);
  }

  read(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      const next = [];
      const errors = {};
      for (const h of hubs().filter((h) => h.online && this.unready(h).length === 0)) {
        try {
          for (const i of await coordJson(h.machine, "issue", "ls", "--all")) next.push({ machine: h.machine, ...i });
        } catch (e) {
          errors[key(h.machine)] = String(e?.message ?? e);
        }
      }
      if (JSON.stringify([next, errors]) !== JSON.stringify([this.issues, this.errors])) {
        this.issues = next;
        this.errors = errors;
        cx.notify();
      }
      this.reading = false;
    });
  }

  // What a hub lacks before its issues can be read (Node, or being reachable), from its latest check.
  unready(h) {
    return (checksOf(h.machine)?.problems ?? []).filter((p) => p.id === "node" || p.id === "reach");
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

  note(t, text, tone = t.dim) {
    return div().w_full().min_w(0).px(8).py(6).text_size(12).line_height("17px").text_color(tone).child(text);
  }

  row(t, i) {
    const started = i.state === "held";
    return h_flex().id(`iv-${key(i.machine)}-${i.slug}`).px(8).py(5).gap(9).items_center().rounded(8).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.open = { machine: i.machine, slug: i.slug }; this.error = null; cx.notify(); })
      .child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(started ? t.foreground : t.dim))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_color(t.foreground).child(i.title))
        .child(div().truncate().text_size(11).text_color(t.dim).child(`${i.slug}${i.repos.length ? ` · ${i.repos.join(", ")}` : ""}`)))
      .when(started, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.working).child("Held")))
      .when(i.state === "closed", (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(i.closed?.how === "landed" ? "Landed" : "Closed")));
  }

  list(t) {
    const q = this.filter.value().trim().toLowerCase();
    const all = hubs();
    const several = all.length > 1;
    const out = [];
    if (all.length === 0) out.push(this.note(t, "No hub yet. In Coordinator's Settings, switch on a machine as a hub; its issues show here."));
    else if (this.issues === null) out.push(this.note(t, "Reading issues…"));
    else
      for (const h of all) {
        const mine = this.issues
          .filter((i) => key(i.machine) === key(h.machine))
          .filter((i) => (this.closed ? i.state === "closed" : i.state !== "closed"))
          .filter((i) => !q || `${i.slug} ${i.title}`.toLowerCase().includes(q));
        if (several)
          out.push(h_flex().px(8).pt(8).h(28).gap(7).items_center().text_size(11).text_color(t.dim)
            .child(svg(`mods/workspace-chrome/${h.machine ? "server" : "monitor"}.svg`).size(13).flex_none())
            .child(div().truncate().child(machineLabel(h.machine))));
        const error = this.errors[key(h.machine)];
        const lacks = this.unready(h);
        if (!h.online) out.push(this.note(t, `${machineLabel(h.machine)} is out of reach; its issues show again when it's back.`));
        else if (lacks.length)
          out.push(v_flex().w_full().min_w(0).px(8).py(6).gap(8)
            .child(div().w_full().min_w(0).text_size(12.5).line_height("18px").text_color(t.foreground).child(`${machineLabel(h.machine)} isn't set up yet, so its issues can't be read. Do this there first:`))
            .child(setupGuide(t, h.machine, { only: (p) => p.id === "node" || p.id === "reach" })));
        else if (error) out.push(this.note(t, `Couldn't read ${machineLabel(h.machine)}'s issues: ${error}`, t.blocked));
        else if (mine.length === 0) out.push(this.note(t, q ? "No issue matches." : this.closed ? "No closed issues." : "No open issues. New issue makes one."));
        else out.push(...mine.map((i) => this.row(t, i)));
      }
    return v_flex().flex_1().min_h(0)
      .child(h_flex().px(10).pt(8).pb(4).gap(8).items_center()
        .child(div().flex_1().h(28).px(8).flex().items_center().rounded(7).bg(t.surface).border_1().border_color(t.border).text_size(12.5).child(Input.new(this.filter)))
        .child(this.link(t, "iv-state", this.closed ? "Open" : "Closed", (_e, cx) => { this.closed = !this.closed; cx.notify(); })))
      .child(v_flex().id("iv-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(out));
  }

  detail(t, i) {
    const hub = hubOf(i.machine);
    const toStart = i.slots.filter((x) => x.status === "not started").map((x) => x.repo);
    const where = hubs().length > 1 ? ` on ${machineLabel(i.machine)}` : "";
    const state = i.state === "closed" ? (i.closed?.how === "landed" ? "Landed" : "Closed") : i.state === "held" ? "Held" : "Open";
    const tone = { working: t.working, landed: t.ansi2, "not started": t.dim };
    return v_flex().flex_1().min_h(0)
      .child(v_flex().id("iv-detail").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(8)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(i.title))
        .child(div().text_size(11.5).text_color(t.dim).child(`Track ${i.slug}${where} · ${state}${i.closed?.note && i.closed.how !== "landed" ? `: ${i.closed.note}` : ""}`))
        // Each repo's slot on the track, with its status.
        .child(v_flex().gap(2)
          .when(i.slots.length === 0, (el) => el.child(div().text_size(12).text_color(t.dim).child("No repos yet: Edit adds them.")))
          .children(i.slots.map((x) => h_flex().gap(8).items_center()
            .child(div().size(7).flex_none().rounded(4).bg(tone[x.status] ?? t.dim))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(x.slot))
            .child(div().flex_none().text_size(11.5).text_color(t.dim).child(x.status === "landed" ? `landed${x.landed?.note ? ` · ${x.landed.note}` : ""}` : x.status)))))
        .child(i.body.trim() ? TextView.markdown(`iv-body-${key(i.machine)}-${i.slug}`, i.body) : div().text_size(12).text_color(t.dim).child("No description.")))
      .child(h_flex().px(14).py(10).gap(8).items_center().border_t(1).border_color(t.border)
        .when(i.state !== "closed" && toStart.length > 0, (el) => el.child(this.button(t, "iv-start", this.busy === "start" ? "Starting…" : toStart.length < i.slots.length ? `Start ${toStart.join(", ")}` : "Start", true,
          (cx) => this.act(cx, "start", async () => notify({ title: `${i.slug} started`, body: await startIssue(i.machine, hub?.development ?? "~/Development", { ...i, repos: toStart }), level: "info" })))))
        .child(this.button(t, "iv-edit", "Edit", false, () => openIssueDialog({ hub: key(i.machine), slug: i.slug })))
        .child(this.button(t, "iv-state", i.state === "closed" ? "Reopen" : "Close issue", false,
          (cx) => this.act(cx, "state", () => coordJson(i.machine, "issue", i.state === "closed" ? "reopen" : "close", i.slug))))
        .when(Boolean(this.error), (el) => el.child(div().flex_1().min_w(0).text_size(11.5).text_color(t.blocked).child(this.error))));
  }

  // Reads at once when the hubs change (one switched on, back in reach, set up, its issues changed) or the view is opened again.
  freshen(cx, shown) {
    const stamps = changeStamps();
    const now = JSON.stringify(hubs().map((h) => [key(h.machine), h.online, this.unready(h).length, stamps[key(h.machine)] ?? ""]));
    if (now !== this.seen || (shown && !this.shown)) {
      this.seen = now;
      this.read(cx);
    }
    this.shown = shown;
  }

  render(t, cx) {
    if (cx) this.freshen(cx, issuesOpen());
    const o = this.open;
    const i = o ? (this.issues ?? []).find((x) => key(x.machine) === key(o.machine) && x.slug === o.slug) : null;
    return v_flex().id("issues").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(i), (el) => el.child(div().id("iv-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.open = null; this.error = null; cx.notify(); }).child("←")))
        .child(div().font_semibold().child("Issues"))
        .child(div().flex_1())
        .when(hubs().length > 0, (el) => el.child(this.link(t, "iv-new", "New issue", () => openIssueDialog({})))))
      .child(i ? this.detail(t, i) : this.list(t));
  }
}
