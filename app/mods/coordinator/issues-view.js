// Issues: every hub's issues, in the side panel beside Files and Changes,
// under each hub's name when there are several. A click shows one in place
// (its description, repos, and whether its track has started), with Start,
// Edit and Close. An issue's track exists only once it's started: Start makes
// its slots on its hub, one per repo.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { openOverlay, notify, shared } from "herdr";
import { panelShown, SHOW } from "./layout.js";
import { hubs, hubOf } from "./store.js";
import { changeStamps } from "./hub.js";
import { machineLabel, openLink } from "./machine.js";
import { hubHeader, panelFrame, link, note, smallButton, badge, sectionHeading, fact, text, segmented } from "./ui.js";
import { startIssue } from "./slots.js";
import { readHubIssues, lacks, closeIssue, reopenIssue, listDocs, approvePlan, setLeash, openDoc } from "./hub-issues.js";
import { setupGuide } from "./check-view.js";
import { machineKey } from "./machine.js";

// Hubs say when issues change (changeStamps); this look is for a hub whose server isn't running.
const EVERY_MS = 60_000;
const WATCH_MS = 500;


export const openIssueDialog = (p) => openOverlay({ mod: "coordinator", kind: "dialog", width: 600, height: 0.85, props: { dialog: "issue", ...p } });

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
    cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
    this.read(cx);
  }

  read(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      const { issues, errors } = await readHubIssues();
      if (JSON.stringify([issues, errors]) !== JSON.stringify([this.issues, this.errors])) {
        this.issues = issues;
        this.errors = errors;
        cx.notify();
      }
      this.reading = false;
    });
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

  row(t, i) {
    const started = i.state === "held";
    return h_flex().id(`iv-${machineKey(i.machine)}-${i.slug}`).px(8).py(5).gap(9).items_center().rounded(8).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.open = { machine: i.machine, slug: i.slug }; this.error = null; cx.notify(); })
      .child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(started ? t.foreground : t.dim))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_color(t.foreground).child(i.title))
        .child(div().truncate().text_size(11).text_color(t.dim).child(`${i.slug}${i.repos.length ? ` · ${i.repos.join(", ")}` : ""}`)))
      .when(started, (el) => el.child(badge(t, "Held", "info")))
      .when(i.state === "closed", (el) => el.child(badge(t, i.closed?.how === "landed" ? "Landed" : "Closed", i.closed?.how === "landed" ? "success" : "neutral")));
  }

  list(t) {
    const q = this.filter.value().trim().toLowerCase();
    const all = hubs();
    const several = all.length > 1;
    const out = [];
    if (all.length === 0) out.push(note(t, "No hub yet. In Coordinator's Settings, switch on a machine as a hub; its issues show here."));
    else if (this.issues === null) out.push(note(t, "Reading issues…"));
    else
      for (const h of all) {
        const mine = this.issues
          .filter((i) => machineKey(i.machine) === machineKey(h.machine))
          .filter((i) => (this.closed ? i.state === "closed" : i.state !== "closed"))
          .filter((i) => !q || `${i.slug} ${i.title}`.toLowerCase().includes(q));
        if (several) out.push(hubHeader(t, h.machine, [!h.online && div().text_size(11.5).text_color(t.blocked).child("Out of reach")], { first: out.length === 0 }));
        const error = this.errors[machineKey(h.machine)];
        const missing = lacks(h.machine);
        if (!h.online) out.push(note(t, `${machineLabel(h.machine)} is out of reach; its issues show again when it's back.`));
        else if (missing.length)
          out.push(v_flex().w_full().min_w(0).px(8).py(6).gap(8)
            .child(div().w_full().min_w(0).text_size(12.5).line_height("18px").text_color(t.foreground).child(`${machineLabel(h.machine)} isn't set up yet, so its issues can't be read. Do this there first:`))
            .child(setupGuide(t, h.machine, { only: (p) => p.id === "node" || p.id === "reach" })));
        else if (error) out.push(note(t, `Couldn't read ${machineLabel(h.machine)}'s issues: ${error}`, t.blocked));
        else if (mine.length === 0) out.push(note(t, q ? "No issue matches." : this.closed ? "No closed issues." : "No open issues. New issue makes one."));
        else out.push(...mine.map((i) => this.row(t, i)));
      }
    return v_flex().flex_1().min_h(0)
      .child(h_flex().px(10).pt(8).pb(4).gap(8).items_center()
        .child(div().flex_1().h(28).px(8).flex().items_center().rounded(7).bg(t.surface).border_1().border_color(t.border).text_size(12.5).child(Input.new(this.filter)))
        .child(link(t, "iv-state", this.closed ? "Open" : "Closed", (_e, cx) => { this.closed = !this.closed; cx.notify(); })))
      .child(v_flex().id("iv-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(out));
  }

  // An issue's documents, read when it's opened (and again when its hub says something changed).
  readDocs(cx, i) {
    const k = `${machineKey(i.machine)}|${i.slug}|${this.seen ?? ""}`;
    if (this.docsKey === k) return;
    this.docsKey = k;
    cx.spawn(async (cx) => {
      this.docs = await listDocs(i.machine, i.slug);
      cx.notify();
    });
  }

  detail(t, i) {
    const hub = hubOf(i.machine);
    const toStart = i.slots.filter((x) => x.status === "not started").map((x) => x.repo);
    const where = hubs().length > 1 ? ` on ${machineLabel(i.machine)}` : "";
    const state = i.state === "closed" ? (i.closed?.how === "landed" ? "Landed" : "Closed") : i.state === "held" ? "Held" : "Open";
    const SLOT = { working: ["Working", "info"], landed: ["Landed", "success"], "not started": ["Not started", "neutral"] };
    const docs = this.docs ?? [];
    const open = (name, version) => (cx) => this.act(cx, "open", () => openDoc(i.machine, i.slug, name, version));
    return v_flex().flex_1().min_h(0)
      .child(v_flex().id("iv-detail").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(i.title))
        .child(div().pt(2).pb(8).text_size(11.5).text_color(t.dim).child(`Track ${i.slug}${where} · ${state} · ${i.type ?? "task"}${i.closed?.note && i.closed.how !== "landed" ? ` · ${i.closed.note}` : ""}`))
        .child(sectionHeading(t, "Slots"))
        .children(i.slots.length ? i.slots.map((x) => fact(t, x.repo, h_flex().gap(8).items_center()
          .child(badge(t, ...SLOT[x.status]))
          .when(Boolean(x.landed?.note), (el) => el.child(div().min_w(0).truncate().text_size(12).text_color(t.dim).child(x.landed?.note ?? ""))))) : [note(t, "No repos yet: Edit adds them.")])
        .child(div().pt(10).child(sectionHeading(t, "Leash")))
        .child(fact(t, "Agents", segmented(t, "iv-leash", [["gated", "Gated"], ["free", "Free"]], i.leash ?? "gated", (v, cx) => this.act(cx, "leash", () => setLeash(i.machine, i.slug, v))),
          text(t, (i.leash ?? "gated") === "gated" ? "They plan first and wait for your approval, and ask before landing." : "They plan as they see fit, and land when done.", t.dim)))
        .child(div().pt(10).child(sectionHeading(t, "Plans")))
        .children((i.plans ?? []).length ? i.plans.map((p, n) => fact(t, p.name, h_flex().gap(8).items_center().flex_wrap()
          .child(badge(t, p.approved ? `Approved${p.approved.version ? ` · v${p.approved.version}` : ""}` : "Waiting for you", p.approved ? "success" : "warning"))
          .child(smallButton(t, `iv-plan-open-${n}`, "Open", p.doc ? open(p.target) : () => openLink(p.target)))
          .when(!p.approved && i.state !== "closed", (el) => el.child(smallButton(t, `iv-plan-approve-${n}`, "Approve", (cx) => this.act(cx, "approve", () => approvePlan(i.machine, i.slug, p.name)), { strong: true }))))) : [note(t, "None yet. Agents record theirs with coord plan.")])
        .child(div().pt(10).child(sectionHeading(t, "Documents")))
        .children(docs.length ? docs.map((d, n) => fact(t, d.title, h_flex().gap(8).items_center()
          .child(text(t, `${d.name} · version ${d.versions.at(-1)?.n ?? 1}`, t.dim))
          .child(smallButton(t, `iv-doc-open-${n}`, "Open", open(d.name))))) : [note(t, "None yet. Agents publish them with coord doc publish.")])
        .child(div().pt(10).child(sectionHeading(t, "Description")))
        .child(i.body.trim() ? TextView.markdown(`iv-body-${machineKey(i.machine)}-${i.slug}`, i.body) : note(t, "No description.")))
      .child(h_flex().px(14).py(10).gap(8).items_center().border_t(1).border_color(t.border)
        .when(i.state !== "closed" && toStart.length > 0, (el) => el.child(smallButton(t, "iv-start", this.busy === "start" ? "Starting…" : toStart.length < i.slots.length ? `Start ${toStart.join(", ")}` : "Start",
          (cx) => this.act(cx, "start", async () => notify({ title: `${i.slug} started`, body: await startIssue(i.machine, hub?.development ?? "~/Development", { ...i, repos: toStart }), level: "info" })), { strong: true })))
        .child(smallButton(t, "iv-edit", "Edit", () => openIssueDialog({ hub: machineKey(i.machine), slug: i.slug })))
        .child(smallButton(t, "iv-state", i.state === "closed" ? "Reopen" : "Close issue",
          (cx) => this.act(cx, "state", () => (i.state === "closed" ? reopenIssue : closeIssue)(i.machine, i.slug))))
        .when(Boolean(this.error), (el) => el.child(div().flex_1().min_w(0).text_size(11.5).text_color(t.blocked).child(this.error))));
  }


  // Reads at once when the hubs change (one switched on, back in reach, set up, its issues changed) or the view is opened again.
  freshen(cx, shown) {
    const stamps = changeStamps();
    const now = JSON.stringify(hubs().map((h) => [machineKey(h.machine), h.online, lacks(h.machine).length, stamps[machineKey(h.machine)] ?? ""]));
    if (now !== this.seen || (shown && !this.shown)) {
      this.seen = now;
      this.read(cx);
    }
    this.shown = shown;
  }

  // What changed since the last look: an issue asked to be shown (from a track's heading), the hubs, or the view
  // opened again; each read at once.
  watch(cx) {
    const asked = shared(SHOW);
    if (asked && asked.at !== this.asked) {
      this.asked = asked.at;
      this.open = { machine: asked.machine ?? null, slug: asked.slug };
      cx.notify();
    }
    this.freshen(cx, panelShown("issues"));
    const i = this.shownIssue();
    if (i) this.readDocs(cx, i);
  }

  shownIssue() {
    const o = this.open;
    return o ? (this.issues ?? []).find((x) => machineKey(x.machine) === machineKey(o.machine) && x.slug === o.slug) ?? null : null;
  }

  render(t) {
    const i = this.shownIssue();
    return panelFrame(t, "issues", "Issues", i ? this.detail(t, i) : this.list(t), {
      back: i ? (cx) => { this.open = null; this.error = null; cx.notify(); } : null,
      right: hubs().length > 0 ? link(t, "iv-new", "New issue", () => openIssueDialog({})) : null,
    });
  }
}
