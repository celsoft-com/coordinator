// Slot: the focused space's slot, in the side panel beside Files and Changes, following focus as they do: its
// track, repo, machine, agent and stage; its messages (the user's marked seen while it shows) with a box to
// message its agent; its landing; and the properties and badges anyone set on it.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { focused, spaces, agents, terminals, notify } from "herdr";
import { slotOf, LABEL, sender } from "./shared.js";
import { machineLabel, machineKey, openLink } from "./machine.js";
import { serverLabels } from "./hub.js";
import { slotRecord } from "./slots.js";
import { slotMessages, sendToSlot, markSeen, adoptAgent } from "./hub-messages.js";
import { SecretsEditor } from "./secrets-view.js";
import { panelFrame, sectionHeading, fact, text, badge, stageBadge, field, smallButton, note } from "./ui.js";

const WATCH_MS = 500;
const time = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const LANDING = { landing: ["Landing", "info"], pr: ["PR open", "info"], landed: ["Landed", "success"], closed: ["PR closed", "neutral"] };


export class SlotView {
  constructor(_view, cx) {
    this.key = null;
    this.record = null;
    this.messages = null;
    this.error = null;
    this.sending = false;
    this.draft = InputState.new({ placeholder: "Message its agent" });
    this.draft.on("submit", (_e, cx) => this.send(cx));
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
    const slot = space ? slotOf(space.folder) : null;
    return slot ? { space, slot, name: `${slot.repo}@${slot.track}` } : null;
  }

  // Reads the slot again when focus moves to another, or its hub says something changed.
  watch(cx) {
    const c = this.current();
    const server = c ? serverLabels()[machineKey(c.space.machine)] ?? {} : {};
    const key = c ? JSON.stringify([c.space.id, server[LABEL.changed], server[LABEL.inbox], server[LABEL.pending], this.sent]) : null;
    if (key === this.key) return;
    this.key = key;
    if (!c) return cx.notify();
    const machine = c.space.machine ?? null;
    // Its secrets read once per slot, so values being typed aren't cleared by a message arriving.
    if (this.secrets.target !== c.name) this.secrets.load(cx, machine, c.name);
    cx.spawn(async (cx) => {
      const [record, messages] = await Promise.all([slotRecord(machine, c.name), slotMessages(machine, c.name).catch(() => null)]);
      if (this.current()?.name !== c.name) return;
      this.record = record;
      this.messages = messages;
      if ((messages ?? []).some((m) => m.to === "user")) await markSeen(machine, c.name).catch(() => null);
      cx.notify();
    });
  }

  // Tells a hand-started Claude it's the slot's agent, as an agent started here is told.
  adopt(cx, c, a) {
    if (this.adopting) return;
    this.adopting = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await adoptAgent(c.space.machine ?? null, a.address);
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
    if (!l) return [note(t, "Not landed yet.")];
    const [label, tone] = LANDING[l.state] ?? [l.state, "neutral"];
    const target = l.url ?? null;
    return [
      fact(t, "State", h_flex().gap(8).items_center().child(badge(t, label, tone))
        .when(Boolean(l.more), (el) => el.child(text(t, "a piece of the work", t.dim)))),
      fact(t, l.method === "pr" ? "Pull request" : "Commit", target
        ? div().id("slot-landing-link").text_size(12.5).text_color(t.accent).cursor_pointer().on_click(() => openLink(target)).child(target.replace(/^https:\/\/github\.com\//, ""))
        : text(t, l.commit ?? l.note ?? "")),
      fact(t, "When", text(t, time(l.at), t.muted)),
    ];
  }

  render(t) {
    const c = this.current();
    const frame = (body, title) =>
      panelFrame(t, "slot", "Slot", v_flex().id("slot-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(12).child(body), {
        right: title ? div().min_w(0).truncate().text_size(12).text_color(t.dim).child(title) : null,
      });
    if (!c) return frame(note(t, "The focused space isn't a slot: open an agent's space to see its slot."));
    const a = agents().find((x) => x.space === c.space.id);
    const labels = a ? terminals().find((x) => x.address === a.address)?.labels ?? {} : {};
    const stage = labels[LABEL.stage];
    const agentState = !a ? "No agent running" : { working: "Working", blocked: "Needs you", done: "Done", idle: "Idle" }[a.status] ?? a.status;
    const r = this.record ?? { properties: [], badges: [] };
    return frame(
      v_flex()
        .child(sectionHeading(t, "Slot"))
        .child(fact(t, "Track", h_flex().gap(6).items_center().child(svg("mods/workspace-chrome/branch.svg").size(12).text_color(t.foreground)).child(text(t, c.slot.track))))
        .child(fact(t, "Repo", text(t, c.slot.repo)))
        .child(fact(t, "Machine", text(t, machineLabel(c.space.machine))))
        .child(fact(t, "Agent", text(t, agentState, a ? t.foreground : t.dim)))
        // A Claude started here by hand (Herdr's + menu) works as the slot's agent, but knows nothing of Coordinator until told.
        .when(Boolean(a) && !labels[LABEL.briefed], (el) => el.child(fact(t, "", h_flex().gap(8).items_center()
          .child(text(t, "Started outside Coordinator", t.dim))
          .child(smallButton(t, "slot-adopt", this.adopting ? "Telling it…" : "Take it on", (cx) => this.adopt(cx, c, a))))))
        .child(fact(t, "Stage", stage ? h_flex().child(stageBadge(t, stage)) : text(t, "Not named yet", t.dim), labels[LABEL.stageText] ? text(t, labels[LABEL.stageText], t.muted) : null))
        .child(div().pt(10).child(sectionHeading(t, "Messages")))
        .child(v_flex().children(this.messages === null ? [note(t, "Reading messages…")] : this.messages.length ? this.messages.map((m) => this.messageRow(t, m, c.name)) : [note(t, "No messages yet.")]))
        .child(h_flex().pt(6).gap(8).items_center()
          .child(field(t, Input.new(this.draft), this.focusedDraft).flex_1())
          .child(smallButton(t, "slot-send", this.sending ? "Sending…" : "Send", (cx) => this.send(cx))))
        .when(Boolean(this.error), (el) => el.child(div().pt(6).text_size(12).text_color(t.blocked).child(this.error)))
        .child(div().pt(10).child(sectionHeading(t, "Landing")))
        .children(this.landing(t))
        .child(div().pt(10).child(this.secrets.render(t)))
        .child(div().pt(10).child(sectionHeading(t, "Properties")))
        .children(r.properties.length ? r.properties.map((p) => fact(t, p.name, p.link
          ? div().id(`slot-prop-${p.name}`).text_size(12.5).text_color(t.accent).cursor_pointer().on_click(() => openLink(p.link)).child(p.value)
          : text(t, p.value))) : [note(t, "None. Anyone sets one with coord slot property.")])
        .child(div().pt(10).child(sectionHeading(t, "Badges")))
        .child(r.badges.length ? h_flex().gap(6).flex_wrap().children(r.badges.map((b) => badge(t, b.label, b.tone))) : note(t, "None. Anyone sets one with coord slot badge.")),
      c.name,
    );
  }
}
