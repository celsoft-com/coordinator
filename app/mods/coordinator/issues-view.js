// Issues: every hub's issues, in the side panel beside Files and Changes,
// under each hub's name when there are several. A click shows one in place
// (its description, repos, and whether its track has started), with Start,
// Edit and Close. An issue's track exists only once it's started: Start makes
// its slots on its hub, one per repo.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { openOverlay, notify, shared, spaces, agents, run } from "herdr";
import { panelShown, SHOW } from "./layout.js";
import { hubs, hubOf } from "./store.js";
import { changeStamps } from "./hub.js";
import { machineLabel, openLink } from "./machine.js";
import { hubHeader, panelFrame, link, note, smallButton, badge, text, field, panelSection, panelRow, slotGlyph, callout, composer, segmented } from "./ui.js";
import { startIssue, slotOfSpace, agentMachines, presetMachine } from "./slots.js";
import { readHubIssues, lacks, closeIssue, reopenIssue, listDocs, approvePlan, setLeash, setLead, answerFollower, openDoc, addLink, removeLink, addComment, blockOn, unblockOn, moveIssue } from "./hub-issues.js";
import { setupGuide } from "./check-view.js";
import { actionsFor, runAction } from "./hub-profiles.js";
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
    // The issue's own fields: a comment, a link (label, URL), and an issue it waits on; each submits on Enter.
    this.focused = null;
    const input = (id, placeholder, submit) => {
      const s = InputState.new({ placeholder });
      s.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
      s.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; cx.notify(); });
      s.on("submit", (_e, cx) => submit(cx));
      s.on("change", (_e, cx) => cx.notify());
      return s;
    };
    this.commentInput = input("comment", "Comment", (cx) => this.comment(cx));
    this.linkLabel = input("link-label", "Label, such as Ticket", (cx) => this.addLink(cx));
    this.linkUrl = input("link-url", "https://", (cx) => this.addLink(cx));
    this.waitInput = input("wait", "Another issue's track", (cx) => this.waitOn(cx));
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
    const id = `iv-${machineKey(i.machine)}-${i.slug}`;
    const hovered = this.hoveredRow === id;
    const waits = i.state !== "closed" && (i.plans ?? []).some((p) => !p.approved);
    const landed = i.slots.filter((x) => x.status === "landed").length;
    return h_flex().id(id).px(8).py(5).gap(9).items_center().rounded(8).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_hover((on, cx) => {
        if (on) this.hoveredRow = id;
        else if (this.hoveredRow === id) this.hoveredRow = null;
        cx.notify();
      })
      .on_click((_e, cx) => { this.open = { machine: i.machine, slug: i.slug }; this.error = null; cx.notify(); })
      .child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(started ? t.foreground : t.dim))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_color(t.foreground).child(i.title))
        .child(div().truncate().text_size(11).text_color(t.dim).child([i.slug, i.repos.join(", "), started && i.slots.length ? `${landed}/${i.slots.length} landed` : null].filter(Boolean).join(" · "))))
      // Its place among the open ones, on hover: the order they're started in.
      .when(hovered && i.state === "open", (el) => el.children(["top", "up", "down"].map((w) => link(t, `iv-move-${i.slug}-${w}`, w === "top" ? "Top" : w === "up" ? "Up" : "Down", (_e, cx) => {
        cx.stop_propagation();
        this.act(cx, "move", () => moveIssue(i.machine, i.slug, w));
      }, { size: 11 }))))
      .when(waits, (el) => el.child(badge(t, "Plan waits", "warning", { tooltip: "A plan waits for your approval" })))
      .when(!waits && (i.blocked ?? []).length > 0, (el) => el.child(badge(t, "Blocked", "warning", { tooltip: `Waits on ${(i.blocked ?? []).join(", ")}` })))
      .when(!waits && started, (el) => el.child(badge(t, "Held", "info")))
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

  comment(cx) {
    const i = this.shownIssue();
    const words = this.commentInput.value().trim();
    if (!i || !words) return;
    this.act(cx, "comment", async () => {
      await addComment(i.machine, i.slug, words);
      this.commentInput.set_value("");
    });
  }

  addLink(cx) {
    const i = this.shownIssue();
    const label = this.linkLabel.value().trim();
    const url = this.linkUrl.value().trim();
    if (!i || !label || !url) return;
    this.act(cx, "link", async () => {
      await addLink(i.machine, i.slug, label, url);
      this.linkLabel.set_value("");
      this.linkUrl.set_value("");
      this.adding = null;
    });
  }

  waitOn(cx) {
    const i = this.shownIssue();
    const other = this.waitInput.value().trim();
    if (!i || !other) return;
    this.act(cx, "wait", async () => {
      await blockOn(i.machine, i.slug, other);
      this.waitInput.set_value("");
      this.adding = null;
    });
  }

  // An issue's documents, read when it's opened (and again when its hub says something changed).
  readDocs(cx, i) {
    const k = `${machineKey(i.machine)}|${i.slug}|${this.seen ?? ""}`;
    if (this.docsKey === k) return;
    this.docsKey = k;
    cx.spawn(async (cx) => {
      [this.docs, this.actions] = await Promise.all([listDocs(i.machine, i.slug), i.repos.length ? actionsFor(i.machine, i.repos) : []]);
      cx.notify();
    });
  }

  // The slot's space on its hub, when it has one: a click on its row goes to its agent.
  goTo(i, repo) {
    const space = spaces().find((s) => machineKey(s.machine) === machineKey(i.machine) && slotOfSpace(s)?.repo === repo && slotOfSpace(s)?.track === i.slug);
    if (!space) return false;
    const a = agents().find((x) => x.space === space.id);
    if (a) run("pane.focus", { pane: a.pane });
    else run("space.select", { id: space.id });
    return true;
  }

  detail(t, i) {
    const hub = hubOf(i.machine);
    const live = i.state !== "closed";
    const toStart = i.slots.filter((x) => x.status === "not started").map((x) => x.repo);
    const landed = i.slots.filter((x) => x.status === "landed").length;
    const docs = this.docs ?? [];
    const waiting = (i.plans ?? []).filter((p) => !p.approved);
    const blocked = i.blocked ?? [];
    const open = (name, version) => (cx) => this.act(cx, "open", () => openDoc(i.machine, i.slug, name, version));
    const openPlan = (p) => (p.doc ? open(p.target) : () => openLink(p.target));
    const when = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const meta = [i.slug, i.type ?? "task", hubs().length > 1 ? machineLabel(i.machine) : null, i.slots.length ? `${landed} of ${i.slots.length} landed` : null].filter(Boolean).join(" · ");
    const leash = i.leash ?? "gated";

    const body = v_flex().id("iv-detail").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(10).pb(12)
      .child(div().text_size(11.5).text_color(t.dim).child(meta))
      // What waits on the user comes first: a plan to approve, then what blocks the issue.
      .children(live ? waiting.map((p, n) => callout(t, `iv-waits-${n}`, `${p.name} waits for your approval.`, [
        smallButton(t, `iv-plan-open-${n}`, "Open", openPlan(p)),
        smallButton(t, `iv-plan-approve-${n}`, this.busy === "approve" ? "Approving…" : "Approve", (cx) => this.act(cx, "approve", () => approvePlan(i.machine, i.slug, p.name)), { strong: true }),
      ])) : [])
      // A lead's ask to bring another repo on, its slot following the lead on the lead's machine.
      .children(live ? (i.follower_requests ?? []).map((r, n) => callout(t, `iv-follow-${n}`, `${r.by} asks to bring ${r.repo} onto it, following its lead.`, [
        smallButton(t, `iv-follow-no-${n}`, "Decline", (cx) => this.act(cx, "follower", () => answerFollower(i.machine, i.slug, r.repo, false))),
        smallButton(t, `iv-follow-yes-${n}`, this.busy === "follower" ? "Starting…" : "Approve", (cx) => this.act(cx, "follower", async () => {
          const after = await answerFollower(i.machine, i.slug, r.repo, true);
          const leadOn = after.slots.find((x) => x.lead)?.machine ?? null;
          notify({ title: `${r.repo} follows on ${i.slug}`, body: await startIssue(i.machine, hub?.development ?? "~/Development", { ...after, repos: [r.repo] }, { on: leadOn ?? presetMachine(hub) }), level: "info" });
        }), { strong: true }),
      ])) : [])
      .when(live && blocked.length > 0, (el) => el.child(callout(t, "iv-blocked", `Waits on ${blocked.join(", ")}: it starts once ${blocked.length > 1 ? "they have" : "that has"} landed.`)))
      .when(live && (toStart.length > 0 || (this.actions ?? []).length > 0), (el) => el.child(h_flex().pt(10).gap(8).flex_wrap()
        .when(toStart.length > 0, (el) => el.child(smallButton(t, "iv-start", this.busy === "start" ? "Starting…" : toStart.length < i.slots.length ? `Start ${toStart.join(", ")}` : "Start",
          (cx) => this.act(cx, "start", async () => notify({ title: `${i.slug} started`, body: await startIssue(i.machine, hub?.development ?? "~/Development", { ...i, repos: toStart }, { on: this.on ?? presetMachine(hub) }), level: "info" })), { strong: true })))
        .when(toStart.length > 0 && agentMachines(hub).length > 1, (el) => el.child(segmented(t, "iv-on", agentMachines(hub).map((m) => [m, m]), this.on ?? presetMachine(hub), (v, cx) => { this.on = v; cx.notify(); })))
        .children((this.actions ?? []).map((a, n) => smallButton(t, `iv-action-${n}`, a.label, (cx) => this.act(cx, "action", async () => {
          await runAction(i.machine, hub?.development ?? "~/Development", i, a);
          notify({ title: `${a.label} on ${i.slug}`, body: a.task, level: "info" });
        }))))))
      .when(Boolean(this.error), (el) => el.child(div().pt(8).text_size(12).text_color(t.blocked).child(this.error)))

      .child(panelSection(t, "Slots", live ? link(t, "iv-leash", leash === "gated" ? "Gated" : "Free", (_e, cx) => this.act(cx, "leash", () => setLeash(i.machine, i.slug, leash === "gated" ? "free" : "gated")), { size: 11.5 }) : null))
      .when(live, (el) => el.child(div().px(2).pb(4).text_size(11.5).text_color(t.dim).child(leash === "gated" ? "Gated: agents plan first and wait for your approval, and ask before landing." : "Free: agents plan as they see fit, and land when done.")))
      .children(i.slots.length ? i.slots.map((x) => panelRow(t, `iv-slot-${x.repo}`, {
        glyph: slotGlyph(t, x.status),
        name: x.repo,
        detail: [x.status === "landed" ? `landed${x.landed?.note ? ` · ${x.landed.note}` : ""}` : x.status === "not started" ? "not started" : x.stage?.name ? `${x.stage.name.replace(/_/g, " ")}${x.stage.text ? `: ${x.stage.text}` : ""}` : "working", x.machine].filter(Boolean).join(" · "),
        right: [
          x.lead && badge(t, "Lead", "info", { tooltip: "Its agent directs the issue's other slots, and can bring another repo onto it." }),
          live && i.slots.length > 1 && link(t, `iv-lead-${x.repo}`, x.lead ? "No lead" : "Make lead", (_e, cx) => { cx.stop_propagation(); this.act(cx, "lead", () => setLead(i.machine, i.slug, x.lead ? null : x.repo)); }, { size: 11 }),
        ],
        onClick: x.status !== "not started" ? () => this.goTo(i, x.repo) : null,
      })) : [note(t, "No repos yet: Edit adds them.")])

      .when(i.body.trim().length > 0, (el) => el.child(panelSection(t, "Description")).child(div().px(2).child(TextView.markdown(`iv-body-${machineKey(i.machine)}-${i.slug}`, i.body))))

      .when((i.plans ?? []).length > 0 || docs.length > 0, (el) => el.child(panelSection(t, "Documents"))
        .children((i.plans ?? []).map((p, n) => panelRow(t, `iv-plan-${n}`, {
          glyph: svg("mods/files/file.svg").size(12).text_color(t.muted),
          name: p.name,
          detail: "plan",
          right: badge(t, p.approved ? `Approved${p.approved.version ? ` · v${p.approved.version}` : ""}` : "Waiting for you", p.approved ? "success" : "warning"),
          onClick: openPlan(p),
        })))
        .children(docs.filter((d) => !(i.plans ?? []).some((p) => p.doc && p.target === d.name)).map((d, n) => panelRow(t, `iv-doc-open-${n}`, {
          glyph: svg("mods/files/file.svg").size(12).text_color(t.muted),
          name: d.title,
          detail: `version ${d.versions.at(-1)?.n ?? 1}`,
          onClick: open(d.name),
        }))))

      .child(panelSection(t, "Links", link(t, "iv-link-new", this.adding === "link" ? "Cancel" : "Add link", (_e, cx) => { this.adding = this.adding === "link" ? null : "link"; cx.notify(); }, { size: 11.5 })))
      .children((i.links ?? []).map((l, n) => panelRow(t, `iv-link-${n}`, {
        glyph: svg("mods/workspace-chrome/chevron-right.svg").size(11).text_color(t.muted),
        name: l.label,
        detail: l.url,
        right: link(t, `iv-link-drop-${n}`, "Remove", (_e, cx) => { cx.stop_propagation(); this.act(cx, "link", () => removeLink(i.machine, i.slug, l.url)); }, { size: 11 }),
        onClick: () => openLink(l.url),
      })))
      .when(!(i.links ?? []).length && this.adding !== "link", (el) => el.child(note(t, "None: a ticket or a page about it goes here.")))
      .when(this.adding === "link", (el) => el.child(h_flex().pt(4).gap(8).items_center()
        .child(field(t, Input.new(this.linkLabel), this.focused === "link-label").w(120))
        .child(field(t, Input.new(this.linkUrl), this.focused === "link-url").flex_1())
        .child(smallButton(t, "iv-link-add", "Add", (cx) => this.addLink(cx)))))

      .child(panelSection(t, "Waits on", link(t, "iv-wait-new", this.adding === "wait" ? "Cancel" : "Wait on…", (_e, cx) => { this.adding = this.adding === "wait" ? null : "wait"; cx.notify(); }, { size: 11.5 })))
      .children((i.blocked_by ?? []).map((d, n) => panelRow(t, `iv-wait-${n}`, {
        glyph: slotGlyph(t, blocked.includes(d) ? "working" : "landed"),
        name: d,
        detail: blocked.includes(d) ? "not landed yet" : "landed",
        right: link(t, `iv-unblock-${n}`, "Drop", (_e, cx) => this.act(cx, "unblock", () => unblockOn(i.machine, i.slug, d)), { size: 11 }),
      })))
      .when(!(i.blocked_by ?? []).length && this.adding !== "wait", (el) => el.child(note(t, "Nothing: it can start any time.")))
      .when(this.adding === "wait", (el) => el.child(h_flex().pt(4).gap(8).items_center()
        .child(field(t, Input.new(this.waitInput), this.focused === "wait").flex_1())
        .child(smallButton(t, "iv-wait", "Wait on", (cx) => this.waitOn(cx)))))

      .child(panelSection(t, "Comments"))
      .when(!(i.comments ?? []).length, (el) => el.child(note(t, "None yet. Yours are told to its working agents.")))
      .children((i.comments ?? []).map((c) => v_flex().w_full().min_w(0).px(2).py(5).gap(2)
        .child(h_flex().gap(8)
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.muted).child(c.by === "the user" ? "You" : c.by))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(when(c.at))))
        .child(text(t, c.text))));

    return v_flex().flex_1().min_h(0)
      .child(body)
      .child(composer(t, "iv-comment", this.commentInput, this.focused === "comment", this.busy === "comment" ? "Sending…" : "Comment", (cx) => this.comment(cx), { enabled: Boolean(this.commentInput.value().trim()) }));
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
    const state = i && (i.state === "closed" ? [i.closed?.how === "landed" ? "Landed" : "Closed", i.closed?.how === "landed" ? "success" : "neutral"] : i.state === "held" ? ["Held", "info"] : ["Open", "neutral"]);
    return panelFrame(t, "issues", i ? i.title : "Issues", i ? this.detail(t, i) : this.list(t), {
      back: i ? (cx) => { this.open = null; this.error = null; this.adding = null; cx.notify(); } : null,
      right: i
        ? h_flex().gap(10).items_center()
          .child(badge(t, ...state, { tooltip: i.closed?.note ?? undefined }))
          .child(link(t, "iv-edit", "Edit", () => openIssueDialog({ hub: machineKey(i.machine), slug: i.slug }), { size: 11.5 }))
          .child(link(t, "iv-state", i.state === "closed" ? "Reopen" : "Close", (_e, cx) => this.act(cx, "state", () => (i.state === "closed" ? reopenIssue : closeIssue)(i.machine, i.slug)), { size: 11.5 }))
        : hubs().length > 0 ? link(t, "iv-new", "New issue", () => openIssueDialog({})) : null,
    });
  }
}
