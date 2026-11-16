// Issues: the hub's issues, in the side panel beside Files and Changes.
// A click shows one in place
// (its description, repos, and whether its track has started), with Start,
// Edit and Close. An issue's track exists only once it's started: Start makes
// its slots, one per repo, on the machine picked.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { openOverlay, notify, shared, spaces, agents, run } from "herdr";
import { SHOW } from "./layout.js";
import { hub as chosenHub, hubOf, hubs } from "./store.js";
import { machineLabel, openLink } from "./machine.js";
import { startIssue, slotOfSpace, agentMachines, presetMachine, offSync } from "./slots.js";
import { hubState, hubStatus, follow } from "./hub-state.js";
import { issuesOf, docsOf, actionsOf, approvalOf } from "./shared/derive.js";
import { lacks, reopenIssue, approvePlan, setLeash, setLead, answerFollower, openDoc, pairingNote, addLink, removeLink, addComment, editComment, removeComment, blockOn, unblockOn, moveIssue } from "./hub-issues.js";
import { setupGuide } from "./check-view.js";
import { runAction } from "./hub-profiles.js";
import { machineKey } from "./machine.js";
import { openClose } from "./close-dialog.js";
import { words, icon, iconButton, button, link, field, inputField, segmented, badge, surface, typeChip, priorityWords } from "./ui-controls.js";
import { PRIORITIES } from "./shared/shared.js";
import { panelFrame, note, warning, failure, panelSection, panelRow, slotGlyph, fileGlyph, callout, composer, messageRow } from "./ui.js";



const MOVES = [["top", "Move to the top of its priority"], ["up", "Move up"], ["down", "Move down"]];

export const openIssueDialog = (p) => openOverlay({ mod: "coordinator", kind: "dialog", width: 600, height: 0.85, props: { dialog: "issue", ...p } });

// The issues by repo, repos in order and those with none last: [[repo or null, issues]]; one on several repos is
// under each.
const byRepo = (issues) => {
  const groups = new Map();
  for (const i of issues) for (const r of i.repos.length ? i.repos : [null]) groups.set(r, [...(groups.get(r) ?? []), i]);
  return [...groups].sort(([a], [b]) => (a === null) - (b === null) || String(a).localeCompare(String(b), undefined, { sensitivity: "base" }));
};

export class IssuesView {
  constructor(_view, cx) {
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
    // The comment being edited (its `at`), its new text in a field under it.
    this.editing = null;
    this.editInput = input("comment-edit", "Comment", (cx) => this.saveEdit(cx));
    this.linkLabel = input("link-label", "Label, such as Ticket", (cx) => this.addLink(cx));
    this.linkUrl = input("link-url", "https://", (cx) => this.addLink(cx));
    this.waitInput = input("wait", "Another issue's track", (cx) => this.waitOn(cx));
    follow(cx);
  }

  // The hub's issues as this copy's State has them ([{ machine, ...issue }]), or null before it has State.
  get issues() {
    const h = hubs()[0];
    return h && hubState() ? issuesOf(hubState(), { all: true }).map((i) => ({ machine: h.machine, ...i })) : null;
  }

  // The documents of the issue shown, from State.
  get docs() {
    const i = this.shownIssue();
    return i && hubState() ? docsOf(hubState(), i.slug) : [];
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
      cx.notify();
    });
  }

  // An issue under one of its repos (`repo`): its other repos named beside its track.
  row(t, i, repo = null) {
    const started = i.state === "held";
    const id = `iv-${machineKey(i.machine)}-${repo ?? ""}-${i.slug}`;
    const hovered = this.hoveredRow === id;
    const waits = i.state !== "closed" && (i.plans ?? []).some((p) => !p.approved);
    const landed = i.slots.filter((x) => x.status === "landed").length;
    return surface(h_flex().id(id).px(8).py(5).gap(9).items_start(), t, "row", { hover: true })
      .on_hover((on, cx) => {
        if (on) this.hoveredRow = id;
        else if (this.hoveredRow === id) this.hoveredRow = null;
        cx.notify();
      })
      .on_click((_e, cx) => { this.open = { machine: i.machine, slug: i.slug }; this.error = null; cx.notify(); })
      .child(icon(t, "mods/workspace-chrome/branch.svg", { tone: started ? "foreground" : "dim" }))
      // Its whole title, wrapped; under it, one line that never wraps, so what shows on hover never moves the title.
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(words(t, i.title, { size: "body" }))
        .child(h_flex().id(`${id}-meta`).gap(6).items_center().min_w(0)
          .child(typeChip(t, i.type ?? "task"))
          .child(priorityWords(t, i.priority, PRIORITIES[i.priority] ?? String(i.priority)))
          .child(words(t, [i.slug, (repo ? i.repos.filter((r) => r !== repo) : i.repos).map((r) => `with ${r}`).join(", "), started && i.slots.length ? `${landed}/${i.slots.length} landed` : null].filter(Boolean).join(" · "), { truncate: true, grow: true, size: "tiny", tone: "dim" }))
          // Its place among the open ones of its priority, on hover: the order they're started in.
          .when(hovered && i.state === "open", (el) => el.children(MOVES.map(([w, tip]) => iconButton(t, `iv-move-${i.slug}-${w}`, `mods/coordinator/move-${w}.svg`, tip, (cx) => this.act(cx, "move", () => moveIssue(i.slug, w))))))))
      .when(waits, (el) => el.child(badge(t, "Plan waits", "warning", { tooltip: "A plan waits for your approval" })))
      .when(!waits && (i.blocked ?? []).length > 0, (el) => el.child(badge(t, "Blocked", "warning", { tooltip: `Waits on ${(i.blocked ?? []).join(", ")}` })))
      .when(!waits && started, (el) => el.child(badge(t, "Held", "info")))
      .when(i.state === "closed", (el) => el.child(badge(t, i.closed?.how === "landed" ? "Landed" : "Closed", i.closed?.how === "landed" ? "success" : "neutral")));
  }

  list(t) {
    const q = this.filter.value().trim().toLowerCase();
    const one = chosenHub();
    const all = one ? [one] : [];
    const out = [];
    if (all.length === 0) out.push(note(t, "No hub yet. In Coordinator's Settings, switch on a machine as a hub; its issues show here."));
    else if (this.issues === null) out.push(note(t, hubStatus().updating ? "Updating the hub to this mod's version…" : "Reading issues…"));
    else
      for (const h of all) {
        const mine = this.issues
          .filter((i) => machineKey(i.machine) === machineKey(h.machine))
          .filter((i) => (this.closed ? i.state === "closed" : i.state !== "closed"))
          .filter((i) => !q || `${i.slug} ${i.title}`.toLowerCase().includes(q));
        const missing = lacks(h.machine);
        // Out of reach or behind, it keeps showing what it last had, saying so.
        if (!h.online || hubStatus().behind) out.push(note(t, `${machineLabel(h.machine)} isn't answering; these are its issues as last heard.`));
        else if (hubStatus().updating) out.push(note(t, "Updating the hub to this mod's version; these are its issues as last heard."));
        if (h.online && missing.length)
          out.push(v_flex().w_full().min_w(0).px(8).py(6).gap(8)
            .child(div().w_full().child(words(t, `${machineLabel(h.machine)} isn't set up yet, so its issues can't be read. Do this there first:`)))
            .child(setupGuide(t, h.machine, { only: (p) => p.id === "node" || p.id === "reach" })));
        else if (mine.length === 0) out.push(note(t, q ? "No issue matches." : this.closed ? "No closed issues." : "No open issues. New issue makes one."));
        else out.push(...byRepo(mine).flatMap(([repo, issues]) => [panelSection(t, repo ?? "No repo"), ...issues.map((i) => this.row(t, i, repo))]));
      }
    return v_flex().flex_1().min_h(0)
      .child(h_flex().px(10).pt(8).pb(4).gap(8).items_center()
        .child(inputField(t, "iv-filter", this.filter))
        .child(link(t, "iv-state", this.closed ? "Open" : "Closed", (_e, cx) => { this.closed = !this.closed; cx.notify(); })))
      .child(v_flex().id("iv-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(out));
  }

  comment(cx) {
    const i = this.shownIssue();
    const words = this.commentInput.value().trim();
    if (!i || !words) return;
    this.act(cx, "comment", async () => {
      await addComment(i.slug, words);
      this.commentInput.set_value("");
    });
  }

  startEdit(cx, c) {
    this.editing = c?.at ?? null;
    if (c) this.editInput.set_value(c.text);
    cx.notify();
  }

  saveEdit(cx) {
    const i = this.shownIssue();
    const words = this.editInput.value().trim();
    const at = this.editing;
    if (!i || !at || !words) return;
    this.act(cx, "comment-edit", async () => {
      await editComment(i.slug, at, words);
      this.editing = null;
    });
  }

  addLink(cx) {
    const i = this.shownIssue();
    const label = this.linkLabel.value().trim();
    const url = this.linkUrl.value().trim();
    if (!i || !label || !url) return;
    this.act(cx, "link", async () => {
      await addLink(i.slug, label, url);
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
      await blockOn(i.slug, other);
      this.waitInput.set_value("");
      this.adding = null;
    });
  }

  // An issue's actions: those its repos' profiles give (the repos' own and the user's), as the hub's State has them.
  actionsOf(i) {
    return i.repos.length && hubState() ? actionsOf(hubState(), i.repos) : [];
  }

  // The slot's space, on whichever machine it runs, when this app shows it: a click on its row goes to its agent.
  goTo(i, repo) {
    const space = spaces().find((s) => slotOfSpace(s)?.repo === repo && slotOfSpace(s)?.track === i.slug);
    if (!space) return false;
    const a = agents().find((x) => x.space === space.id);
    if (a) run("pane.focus", { pane: a.pane });
    else run("space.select", { id: space.id });
    return true;
  }

  // The slots to start: those never started on the machine picked, each stopped one on its own machine.
  async start(i, hub) {
    const development = hub?.development ?? "~/Development";
    const fresh = i.slots.filter((x) => x.status === "not started").map((x) => x.repo);
    const said = [];
    if (fresh.length) said.push(await startIssue(development, { ...i, repos: fresh }, { on: this.on ?? presetMachine(hub, fresh) }));
    for (const x of i.slots.filter((x) => x.status === "stopped" || x.status === "failed")) said.push(await startIssue(development, { ...i, repos: [x.repo] }, { on: x.machine }));
    return said.join(", ");
  }

  // Each slot's status is the hub's (derive.js, from its State): stopped when started with no agent running.
  detail(t, i) {
    const hub = hubOf(i.machine);
    const live = i.state !== "closed";
    const toStart = i.slots.filter((x) => ["not started", "stopped", "failed"].includes(x.status)).map((x) => x.repo);
    // Where the slots never started go: the machine picked, else the preset for them.
    const fresh = i.slots.filter((x) => x.status === "not started").map((x) => x.repo);
    const on = this.on ?? presetMachine(hub, fresh);
    const offsync = live && fresh.length ? offSync(fresh, on) : null;
    const landed = i.slots.filter((x) => x.status === "landed").length;
    const docs = this.docs ?? [];
    const waiting = (i.plans ?? []).filter((p) => !p.approved);
    const blocked = i.blocked ?? [];
    const open = (name, version) => (cx) => this.act(cx, "open", async () => {
      const note = pairingNote(await openDoc(i.slug, name, version));
      if (note) notify(note);
    });
    const openPlan = (p) => (p.doc ? open(p.target) : () => openLink(p.target));
    const when = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const meta = [i.slug, i.type ?? "task", PRIORITIES[i.priority], i.slots.length ? `${landed} of ${i.slots.length} landed` : null].filter(Boolean).join(" · ");
    const leash = i.leash ?? "gated";

    const body = v_flex().id("iv-detail").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(10).pb(12)
      .child(words(t, meta, { size: "meta", tone: "dim" }))
      // What waits on the user comes first: a plan to approve, then what blocks the issue.
      .children(live ? waiting.map((p, n) => callout(t, `iv-waits-${n}`, `A plan waits for your approval: ${p.name}. Open it to read it; Approve lets the agent build it.`, [
        button(t, `iv-plan-open-${n}`, "Open", openPlan(p)),
        button(t, `iv-plan-approve-${n}`, this.busy === "approve" ? "Approving…" : "Approve", (cx) => this.act(cx, "approve", () => approvePlan(i.slug, p.name)), { kind: "primary" }),
      ])) : [])
      // A lead's ask to bring another repo on, its slot following the lead on the lead's machine.
      .children(live ? (i.follower_requests ?? []).map((r, n) => callout(t, `iv-follow-${n}`, `${r.by} asks to bring ${r.repo} onto it, following its lead.`, [
        button(t, `iv-follow-no-${n}`, "Decline", (cx) => this.act(cx, "follower", () => answerFollower(i.slug, r.repo, false))),
        button(t, `iv-follow-yes-${n}`, this.busy === "follower" ? "Starting…" : "Approve", (cx) => this.act(cx, "follower", async () => {
          const after = await answerFollower(i.slug, r.repo, true);
          const leadOn = after.slots.find((x) => x.lead)?.machine ?? null;
          notify({ title: `${r.repo} follows on ${i.slug}`, body: await startIssue(hub?.development ?? "~/Development", { ...after, repos: [r.repo] }, { on: leadOn ?? presetMachine(hub, [r.repo]) }), level: "info" });
        }), { kind: "primary" }),
      ])) : [])
      .when(live && blocked.length > 0, (el) => el.child(callout(t, "iv-blocked", `Waits on ${blocked.join(", ")}: it starts once ${blocked.length > 1 ? "they have" : "that has"} landed.`)))
      .when(live && (toStart.length > 0 || this.actionsOf(i).length > 0), (el) => el.child(h_flex().pt(10).gap(8).flex_wrap()
        .when(toStart.length > 0, (el) => el.child(button(t, "iv-start", this.busy === "start" ? "Starting…" : toStart.length < i.slots.length ? `Start ${toStart.join(", ")}` : "Start",
          (cx) => this.act(cx, "start", async () => notify({ title: `${i.slug} started`, body: await this.start(i, hub), level: "info" })), { kind: "primary" })))
        .when(fresh.length > 0 && agentMachines(hub).length > 1, (el) => el.child(segmented(t, "iv-on", agentMachines(hub).map((m) => [m, m]), on, (v, cx) => { this.on = v; cx.notify(); })))
        .children(this.actionsOf(i).map((a, n) => button(t, `iv-action-${n}`, a.label, (cx) => this.act(cx, "action", async () => {
          await runAction(hub?.development ?? "~/Development", i, a);
          notify({ title: `${a.label} on ${i.slug}`, body: a.task, level: "info" });
        }))))))
      .when(Boolean(offsync), (el) => el.child(warning(t, offsync)))
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)))

      .child(panelSection(t, "Slots", live ? link(t, "iv-leash", leash === "gated" ? "Gated" : "Free", (_e, cx) => this.act(cx, "leash", () => setLeash(i.slug, leash === "gated" ? "free" : "gated"))) : null))
      .when(live, (el) => el.child(div().px(2).pb(4).child(words(t, leash === "gated" ? "Gated: agents plan first and wait for your approval, and ask before landing." : "Free: agents plan as they see fit, and land when done.", { size: "meta", tone: "dim" }))))
      .children(i.slots.length ? i.slots.map((x) => panelRow(t, `iv-slot-${x.repo}`, {
        glyph: slotGlyph(t, x.status),
        name: x.repo,
        detail: [x.status === "landed" ? `landed${x.landed?.note ? ` · ${x.landed.note}` : ""}` : x.status === "not started" ? "not started" : x.status === "stopped" ? "stopped" : x.status === "failed" ? `start failed: ${x.failed.why}` : x.stage?.name ? `${x.stage.name.replace(/_/g, " ")}${x.stage.text ? `: ${x.stage.text}` : ""}` : "working", x.machine].filter(Boolean).join(" · "),
        right: [
          x.lead && badge(t, "Lead", "info", { tooltip: "Its agent directs the issue's other slots, and can bring another repo onto it." }),
          live && i.slots.length > 1 && link(t, `iv-lead-${x.repo}`, x.lead ? "No lead" : "Make lead", (_e, cx) => { cx.stop_propagation(); this.act(cx, "lead", () => setLead(i.slug, x.lead ? null : x.repo)); }),
        ],
        onClick: x.status !== "not started" ? () => this.goTo(i, x.repo) : null,
      })) : [note(t, "No repos yet: Edit adds them.")])

      .when(i.body.trim().length > 0, (el) => el.child(panelSection(t, "Description")).child(div().px(2).child(TextView.markdown(`iv-body-${machineKey(i.machine)}-${i.slug}`, i.body))))

      .when((i.plans ?? []).length > 0 || docs.length > 0, (el) => el.child(panelSection(t, "Documents"))
        .children((i.plans ?? []).map((p, n) => panelRow(t, `iv-plan-${n}`, {
          glyph: fileGlyph(t),
          name: p.name,
          detail: "plan",
          right: badge(t, approvalOf(p) ?? "Waiting for you", p.approved ? "success" : "warning"),
          onClick: openPlan(p),
        })))
        .children(docs.filter((d) => !(i.plans ?? []).some((p) => p.doc && p.target === d.name)).map((d, n) => panelRow(t, `iv-doc-open-${n}`, {
          glyph: fileGlyph(t),
          name: d.title,
          detail: `version ${d.versions.at(-1)?.n ?? 1}`,
          onClick: open(d.name),
        }))))

      .child(panelSection(t, "Links", link(t, "iv-link-new", this.adding === "link" ? "Cancel" : "Add link", (_e, cx) => { this.adding = this.adding === "link" ? null : "link"; cx.notify(); })))
      .children((i.links ?? []).map((l, n) => panelRow(t, `iv-link-${n}`, {
        glyph: icon(t, "mods/workspace-chrome/chevron-right.svg", { size: "tiny" }),
        name: l.label,
        detail: l.url,
        right: link(t, `iv-link-drop-${n}`, "Remove", (_e, cx) => { cx.stop_propagation(); this.act(cx, "link", () => removeLink(i.slug, l.url)); }),
        onClick: () => openLink(l.url),
      })))
      .when(!(i.links ?? []).length && this.adding !== "link", (el) => el.child(note(t, "None: a ticket or a page about it goes here.")))
      .when(this.adding === "link", (el) => el.child(h_flex().pt(4).gap(8).items_center()
        .child(field(t, Input.new(this.linkLabel), this.focused === "link-label").w(120))
        .child(field(t, Input.new(this.linkUrl), this.focused === "link-url").flex_1())
        .child(button(t, "iv-link-add", "Add", (cx) => this.addLink(cx)))))

      .child(panelSection(t, "Waits on", link(t, "iv-wait-new", this.adding === "wait" ? "Cancel" : "Wait on…", (_e, cx) => { this.adding = this.adding === "wait" ? null : "wait"; cx.notify(); })))
      .children((i.blocked_by ?? []).map((d, n) => panelRow(t, `iv-wait-${n}`, {
        glyph: slotGlyph(t, blocked.includes(d) ? "working" : "landed"),
        name: d,
        detail: blocked.includes(d) ? "not landed yet" : "landed",
        right: link(t, `iv-unblock-${n}`, "Drop", (_e, cx) => this.act(cx, "unblock", () => unblockOn(i.slug, d))),
      })))
      .when(!(i.blocked_by ?? []).length && this.adding !== "wait", (el) => el.child(note(t, "Nothing: it can start any time.")))
      .when(this.adding === "wait", (el) => el.child(h_flex().pt(4).gap(8).items_center()
        .child(field(t, Input.new(this.waitInput), this.focused === "wait").flex_1())
        .child(button(t, "iv-wait", "Wait on", (cx) => this.waitOn(cx)))))

      .child(panelSection(t, "Comments"))
      .when(!(i.comments ?? []).length, (el) => el.child(note(t, "None yet. Yours are told to its working agents.")))
      // Each comment's Edit and Remove on hover; one being edited has its field under it.
      .children((i.comments ?? []).map((c, n) => {
        const id = `iv-comment-${n}`;
        const editing = this.editing === c.at;
        return v_flex().id(id).w_full().min_w(0)
          .on_hover((on, cx) => {
            if (on) this.hoveredComment = id;
            else if (this.hoveredComment === id) this.hoveredComment = null;
            cx.notify();
          })
          .child(messageRow(t, c.by === "the user" ? "You" : c.by, c.edited ? `${when(c.at)} · edited` : when(c.at), c.text, {
            extra: this.hoveredComment === id && !editing ? h_flex().gap(8).items_center()
              .child(link(t, `${id}-edit`, "Edit", (_e, cx) => this.startEdit(cx, c)))
              .child(link(t, `${id}-remove`, "Remove", (_e, cx) => this.act(cx, "comment-remove", () => removeComment(i.slug, c.at)))) : null,
          }))
          .when(editing, (el) => el.child(h_flex().pt(4).pb(6).gap(8).items_center()
            .child(field(t, Input.new(this.editInput), this.focused === "comment-edit").flex_1())
            .child(link(t, `${id}-cancel`, "Cancel", (_e, cx) => this.startEdit(cx, null)))
            .child(button(t, `${id}-save`, this.busy === "comment-edit" ? "Saving…" : "Save", (cx) => this.saveEdit(cx), { kind: "primary" }))));
      }));

    return v_flex().flex_1().min_h(0)
      .child(body)
      .child(composer(t, "iv-comment", this.commentInput, this.focused === "comment", this.busy === "comment" ? "Sending…" : "Comment", (cx) => this.comment(cx), { enabled: Boolean(this.commentInput.value().trim()) }));
  }


  // An issue asked to be shown (a track's heading) or the list (the Issues button), taken as it's drawn: Herdr draws
  // every view again the moment one is asked, so it shows at once.
  watch() {
    const asked = shared(SHOW);
    if (asked && asked.at !== this.asked) {
      this.asked = asked.at;
      this.open = asked.list ? null : { machine: asked.machine ?? null, slug: asked.slug };
      this.error = null;
    }
  }

  shownIssue() {
    const o = this.open;
    return o ? (this.issues ?? []).find((x) => machineKey(x.machine) === machineKey(o.machine) && x.slug === o.slug) ?? null : null;
  }

  render(t) {
    this.watch();
    const i = this.shownIssue();
    const state = i && (i.state === "closed" ? [i.closed?.how === "landed" ? "Landed" : "Closed", i.closed?.how === "landed" ? "success" : "neutral"] : i.state === "held" ? ["Held", "info"] : ["Open", "neutral"]);
    return panelFrame(t, "issues", i ? i.title : "Issues", i ? this.detail(t, i) : this.list(t), {
      back: i ? (cx) => { this.open = null; this.error = null; this.adding = null; this.editing = null; cx.notify(); } : null,
      right: i
        ? h_flex().gap(10).items_center()
          .child(badge(t, ...state, { tooltip: i.closed?.note ?? undefined }))
          .child(link(t, "iv-edit", "Edit", () => openIssueDialog({ hub: machineKey(i.machine), slug: i.slug })))
          .child(i.state === "closed"
            ? link(t, "iv-state", "Reopen", (_e, cx) => this.act(cx, "state", () => reopenIssue(i.slug)))
            : link(t, "iv-state", "Close", () => openClose({ slug: i.slug })))
        : chosenHub() ? link(t, "iv-new", "New issue", () => openIssueDialog({})) : null,
    });
  }
}
