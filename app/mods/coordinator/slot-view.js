// Slot: the focused space's slot, in the side panel beside Files and Changes, following focus as they do: its
// track, repo, machine, agent and stage; its messages (the user's marked seen while it shows) with a box to
// message its agent; its landing; and the properties and badges anyone set on it.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { focused, spaces, agents, terminals, notify } from "herdr";
import { LABEL, sender } from "./shared.js";
import { machineLabel, machineKey, openLink } from "./machine.js";
import { serverLabels } from "./hub.js";
import { slotRecord, slotOfSpace, placeOf } from "./slots.js";
import { openRemove } from "./remove-dialog.js";
import { openInZed } from "./zed.js";
import { briefed } from "./install.js";
import { slotMessages, sendToSlot, markSeen, adoptAgent } from "./hub-messages.js";
import { showIssue, approvePlan, openDoc } from "./hub-issues.js";
import { SecretsEditor } from "./secrets-view.js";
import { panelFrame, text, badge, stageBadge, smallButton, note, link, panelSection, panelRow, slotGlyph, callout, composer, agentStatus } from "./ui.js";

const WATCH_MS = 500;
const time = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const LANDING = { landing: ["Landing", "info"], pr: ["PR open", "info"], landed: ["Landed", "success"], closed: ["PR closed", "neutral"] };


export class SlotView {
  constructor(_view, cx) {
    this.key = null;
    this.record = null;
    this.issue = null;
    this.messages = null;
    this.error = null;
    this.sending = false;
    this.draft = InputState.new({ placeholder: "Message its agent" });
    this.draft.on("submit", (_e, cx) => this.send(cx));
    this.draft.on("change", (_e, cx) => cx.notify());
    this.focusedDraft = false;
    this.secrets = new SecretsEditor("slot-secrets");
    this.draft.on("focus", (_e, cx) => { this.focusedDraft = true; cx.notify(); });
    this.draft.on("blur", (_e, cx) => { this.focusedDraft = false; cx.notify(); });
    cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
    this.watch(cx);
  }

  // The focused space's slot: { space, slot, name } or null.
  current() {
    const f = focused();
    const space = f ? spaces().find((s) => s.id === f.space) : null;
    const slot = space ? slotOfSpace(space) : null;
    return slot ? { space, slot, name: `${slot.repo}@${slot.track}` } : null;
  }

  // Reads the slot again when focus moves to another, or its hub says something changed.
  watch(cx) {
    const c = this.current();
    const server = c ? serverLabels()[machineKey(c.space.machine)] ?? {} : {};
    const key = c ? JSON.stringify([c.space.id, server[LABEL.changed], server[LABEL.inbox], server[LABEL.pending], this.sent]) : null;
    if (key === this.key) return;
    this.key = key;
    // An error is about the slot it happened on.
    if (c?.name !== this.errorOn) this.error = null;
    this.errorOn = c?.name ?? null;
    if (!c) return cx.notify();
    const machine = c.space.machine ?? null;
    // Its secrets read once per slot, so values being typed aren't cleared by a message arriving.
    if (this.secrets.target !== c.name) this.secrets.load(cx, machine, c.name);
    cx.spawn(async (cx) => {
      const [record, messages, issue] = await Promise.all([slotRecord(machine, c.name), slotMessages(machine, c.name).catch(() => null), showIssue(machine, c.slot.track)]);
      if (this.current()?.name !== c.name) return;
      this.record = record;
      this.issue = issue;
      this.messages = messages;
      if ((messages ?? []).some((m) => m.to === "user")) await markSeen(machine, c.name).catch(() => null);
      cx.notify();
    });
  }

  // The plans its agent made on its issue (they're the issue's, made by this slot): Open, and Approve while one waits.
  plans(t, c) {
    const machine = c.space.machine ?? null;
    const slug = c.slot.track;
    const mine = (this.issue?.plans ?? []).filter((p) => p.by === c.name);
    const open = (p) => (p.doc ? () => openDoc(machine, slug, p.target).catch((e) => this.fail(e)) : () => openLink(p.target));
    const approve = (p) => (cx) => {
      if (this.approving) return;
      this.approving = p.name;
      cx.notify();
      cx.spawn(async (cx) => {
        await approvePlan(machine, slug, p.name).then(() => (this.key = null)).catch((e) => this.fail(e));
        this.approving = null;
        cx.notify();
      });
    };
    const live = this.issue?.state !== "closed";
    return {
      waiting: live ? mine.filter((p) => !p.approved).map((p, n) => callout(t, `slot-plan-waits-${n}`, `${p.name} waits for your approval.`, [
        smallButton(t, `slot-plan-open-${n}`, "Open", open(p)),
        smallButton(t, `slot-plan-approve-${n}`, this.approving === p.name ? "Approving…" : "Approve", approve(p), { strong: true }),
      ])) : [],
      rows: mine.map((p, n) => panelRow(t, `slot-plan-${n}`, {
        glyph: svg("mods/files/file.svg").size(12).text_color(t.muted),
        name: p.name,
        detail: "plan",
        right: badge(t, p.approved ? `Approved${p.approved.version ? ` · v${p.approved.version}` : ""}` : "Waiting for you", p.approved ? "success" : "warning"),
        onClick: open(p),
      })),
    };
  }

  fail(e) {
    this.error = String(e?.message ?? e);
  }

  // Tells a hand-started Claude it's the slot's agent, as an agent started here is told.
  adopt(cx, c, a) {
    if (this.adopting) return;
    this.adopting = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await adoptAgent(c.space.machine ?? null, a.address, c.name);
        notify({ title: `${c.name} taken on`, body: "Its agent was told how to work here. Profiles' skills and setup come with its next start.", level: "info" });
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.adopting = false;
      cx.notify();
    });
  }

  send(cx) {
    const c = this.current();
    const message = this.draft.value().trim();
    if (!c || !message || this.sending) return;
    this.sending = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const m = await sendToSlot(c.space.machine ?? null, c.name, message);
        this.draft.set_value("");
        if (m.state === "queued") notify({ title: `Kept for ${c.name}`, body: "It has no agent running: its next one starts with your message.", level: "info" });
        this.sent = m.at;
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.sending = false;
      cx.notify();
    });
  }

  messageRow(t, m, mine) {
    const out = m.from?.slot === mine;
    const who = out ? `To ${m.to === "user" ? "you" : m.to}` : `From ${sender(m.from) === "the user" ? "you" : sender(m.from)}`;
    return v_flex().w_full().min_w(0).py(5).gap(2)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().text_color(m.to === "user" ? t.foreground : t.muted).child(who + (m.about ? ` · about ${m.about}` : "")))
        .when(m.state === "queued", (el) => el.child(badge(t, "Waiting", "warning", { tooltip: "Kept for its next agent" })))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(time(m.at))))
      .child(text(t, m.message));
  }

  landing(t) {
    const l = this.record?.landing;
    if (!l) return null;
    const [label, tone] = LANDING[l.state] ?? [l.state, "neutral"];
    const target = l.url ?? null;
    return panelRow(t, "slot-landing-link", {
      glyph: slotGlyph(t, l.state === "landed" ? "landed" : "working"),
      name: target ? target.replace(/^https:\/\/github\.com\//, "") : l.commit ?? l.note ?? "",
      detail: [l.more ? "a piece of the work" : null, time(l.at)].filter(Boolean).join(" · "),
      right: badge(t, label, tone),
      onClick: target ? () => openLink(target) : null,
    });
  }

  render(t) {
    const c = this.current();
    if (!c) return panelFrame(t, "slot", "Slot", v_flex().p(14).child(note(t, "The focused space isn't a slot: open an agent's space to see its slot.")));
    const a = agents().find((x) => x.space === c.space.id);
    const term = a ? terminals().find((x) => x.address === a.address) : null;
    const labels = term?.labels ?? {};
    const stage = labels[LABEL.stage];
    const agentState = !a ? "No agent" : { working: "Working", blocked: "Needs you", done: "Done", idle: "Idle" }[a.status] ?? a.status;
    const r = this.record ?? { properties: [], badges: [] };
    const landing = this.landing(t);
    const plans = this.plans(t, c);
    const body = v_flex().id("slot-body").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(10).pb(12)
      .child(h_flex().gap(6).items_center()
        .child(svg("mods/workspace-chrome/branch.svg").size(12).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(`${c.slot.track} · ${machineLabel(c.space.machine)}`)))
      // Its buttons: Zed on its machine (where its focused terminal is, else its worktree), and Remove.
      .child(h_flex().pt(8).gap(6).items_center()
        .when(Boolean(placeOf(c.space)), (el) => el.child(smallButton(t, "slot-zed", "Zed", () => {
          const cwd = c.space.active ? focused()?.cwd : null;
          openInZed(c.space.machine ?? null, cwd || placeOf(c.space)).catch((e) => notify({ title: `Couldn't open ${c.name} in Zed`, body: String(e?.message ?? e), level: "error" }));
        })))
        .child(smallButton(t, "slot-remove", "Remove", () => openRemove(c.space))))
      // What its agent is at: the stage it named, and what it said it's doing; then the slot's badges.
      .when(Boolean(stage) || r.badges.length > 0, (el) => el.child(h_flex().pt(8).gap(6).flex_wrap().items_center()
        .when(Boolean(stage), (el) => el.child(stageBadge(t, stage ?? "")))
        .when(Boolean(labels[LABEL.stageText]), (el) => el.child(div().min_w(0).text_size(12).text_color(t.muted).child(labels[LABEL.stageText] ?? "")))
        .children(r.badges.map((b) => badge(t, b.label, b.tone)))))
      // A Claude started here by hand (Herdr's + menu) works as the slot's agent, but knows nothing of Coordinator until told.
      .when(Boolean(a) && !briefed(term), (el) => el.child(callout(t, "slot-adopted", "Its agent was started outside Coordinator, so it doesn't know how to work here yet.", [
        smallButton(t, "slot-adopt", this.adopting ? "Telling it…" : "Take it on", (cx) => this.adopt(cx, c, a), { strong: true }),
      ])))
      .children(plans.waiting)
      .when(plans.rows.length > 0, (el) => el.child(panelSection(t, "Plans")).children(plans.rows))
      .when(Boolean(landing), (el) => el.child(panelSection(t, "Landing")).child(landing))
      .when(r.properties.length > 0, (el) => el.child(panelSection(t, "Properties"))
        .children(r.properties.map((p) => panelRow(t, `slot-prop-${p.name}`, { name: p.name, detail: p.value, onClick: p.link ? () => openLink(p.link) : null }))))
      .child(panelSection(t, "Messages"))
      .children(this.messages === null ? [note(t, "Reading messages…")] : this.messages.length ? this.messages.map((m) => this.messageRow(t, m, c.name)) : [note(t, a ? "None yet. Yours are typed into its agent." : "None yet. Yours are kept for its next agent, which starts to read them.")])
      .child(panelSection(t, "Secrets", link(t, "slot-secrets-toggle", this.showSecrets ? "Hide" : "Show", (_e, cx) => { this.showSecrets = !this.showSecrets; cx.notify(); }, { size: 11.5 })))
      .when(Boolean(this.showSecrets), (el) => el.child(this.secrets.render(t, { heading: false })))
      .when(Boolean(this.error), (el) => el.child(div().pt(8).text_size(12).text_color(t.blocked).child(this.error)));
    return panelFrame(t, "slot", c.name, v_flex().flex_1().min_h(0)
      .child(body)
      .child(composer(t, "slot-send", this.draft, this.focusedDraft, this.sending ? "Sending…" : "Send", (cx) => this.send(cx), { enabled: Boolean(this.draft.value().trim()) })), {
      right: h_flex().gap(6).items_center()
        .when(Boolean(a), (el) => el.child(agentStatus(t, a?.status)))
        .child(div().text_size(11.5).text_color(a ? t.muted : t.dim).child(agentState)),
    });
  }
}
