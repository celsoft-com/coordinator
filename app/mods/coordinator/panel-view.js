// The Coordinator panel in the sidebar: its header (the hub's setup and memory notes, New group, Settings), the
// console first (stopped or running, started and shut down from its row), the Error Watcher's slot, the default group
// (always, holding every slot not put in another), then the hub's other groups at work (each heading its slots, in its
// icon's color, with what it works on and its + for a new slot), and each slot's row (its agent's icon, its repo, the
// machine it runs on and its worktree's branch, Lead when it leads, stage and status; Resume, and Lead or No lead, on
// hover). Everything it shows comes from Herdr
// live, and from the hub's State as its Events arrive. Nothing here runs on a timer: notices come from State changing,
// and the hub is kept working (upkeep.js) when the app loads and when the hub chosen, or whether it's reached, changes.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { terminals, run, focused } from "herdr";
import { LABEL } from "./shared/shared.js";
import { lacks } from "./hub-issues.js";
import { PAIRING_ASKED } from "./commands.js";
import { newForUser, lastSeenTimes } from "./hub-messages.js";
import { hubState, hubStatus, follow } from "./hub-state.js";
import { issuesOf, groupsOf, inboxOf, waitingOf, throttleOf, githubMissing } from "./shared/derive.js";
import { DEFAULT_GROUP } from "./shared/shared.js";
import { setLead } from "./hub-groups.js";
import { openGroup } from "./group-dialog.js";
import { upkeep } from "./upkeep.js";
import { resume, startIssue, herdrNow, agentMachines } from "./slots.js";
import { THROTTLE_NOTE } from "./hub-throttle.js";
import { followSettings, hub } from "./store.js";
import { machineKey, machineLabel } from "./machine.js";
import { checksOf } from "./check.js";
import { openCheck } from "./check-view.js";
import { ensureLayout, showIssues, showSlot, followSlot, openSettings } from "./layout.js";
import { stageNotices, post } from "./notices.js";
import { openInZed } from "./zed.js";
import { openTakeOn, openStart, openNewSlot } from "./start-dialog.js";
import { openConsole, shutDownConsole, consoleSpace, keepConsole } from "./console.js";
import { settings } from "./store.js";
import { ROW } from "./ui-scale.js";
import { words, link, iconButton, badge, surface, icon } from "./ui-controls.js";
import { note, agentStatus, agentGlyph, programIcon, groupHeader, groupLabel, tabBarButton, sidebarHeader, slotGlyph } from "./ui.js";
import { guarded } from "./errors.js";

// Landing's own stages, shown as a badge.

// Runs a slot action, telling the user when it fails.
// Which machines are short of memory, and what that means there.
const memoryTip = (th) => {
  const short = Object.entries(th?.machines ?? {}).filter(([, m]) => m.level !== "ok");
  const where = short.length ? short.map(([name, m]) => `${name || "the hub"} (${m.level === "hard" ? "nearly out" : "short"})`).join(", ") : "a machine";
  return th?.level === "hard" ? `Memory is nearly out on ${where}: working agents there are asked to stop at a safe point; new starts there are held.` : `Memory is short on ${where}: new starts there are held, and idle agents closed, until it's clear.`;
};
// The groups folded in the panel, by id: this computer's own, kept in the mod's localStorage as Herdr's Spaces keeps
// its folded machines, so it holds across restarts.
const FOLDED = "groups.folded";
const readFolded = () => {
  try {
    const ids = JSON.parse(localStorage.getItem(FOLDED) ?? "[]");
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    return new Set();
  }
};
const act = (title, work) => work().catch((e) => post({ title, body: String(e?.message ?? e), level: "error" }));

export class PanelView {
  constructor(_view, cx) {
    ensureLayout();
    this.mailSeen = undefined;
    this.stages = {};
    this.hovered = null;
    this.checking = new Set();
    this.folded = readFolded();
    followSettings(cx, (cx) => this.onHubs(cx));
    follow(cx, () => this.onState());
    this.keepConsole();
  }

  // The console kept on the hub's address (console.js), as the mod loads and as State changes.
  keepConsole() {
    keepConsole().catch((e) => post({ title: "Couldn't restart the console", body: String(e?.message ?? e), level: "error" }));
  }

  // The hub as Settings has it: newly chosen or newly reached, kept working.
  onHubs(cx) {
    const h = hub();
    const now = h?.online ? machineKey(h.machine) : null;
    if (now !== null && now !== this.reached) this.keep(cx, h);
    this.reached = now;
  }

  // The hub's State as this copy has it, as the panel draws it: its issues, the user's messages and the slots whose
  // messages wait, and its throttle.
  get issues() {
    return hub() && hubState() ? issuesOf(hubState(), { all: true }) : [];
  }
  get mail() {
    return hub() && hubState() ? { inbox: inboxOf(hubState()), waiting: waitingOf(hubState()) } : { inbox: {}, waiting: {} };
  }
  get throttle() {
    return hub() && hubState() ? throttleOf(hubState()) : null;
  }

  // State changed: a plan newly waiting, a message newly to the user and a hub page newly asking for a pairing code
  // each told once (none for what was there when State first came).
  onState() {
    if (hub() && hubState()) {
      const asked = hubState().pairingAsked ?? null;
      if (this.askedSeen !== undefined && asked && asked !== this.askedSeen) post(PAIRING_ASKED);
      this.askedSeen = asked;
      const waiting = this.issues.filter((i) => i.state !== "closed").flatMap((i) => (i.plans ?? []).filter((p) => !p.approved).map((p) => [`${i.slug}|${p.name}`, i, p]));
      if (this.plansSeen)
        for (const [k, i, p] of waiting)
          if (!this.plansSeen.has(k)) post({ title: `${i.slug}: ${p.name} waits for you`, body: `${i.title}. Open it in Issues to read and approve it.`, level: "info", action: { name: "layout.select", args: { stack: "panel-body", child: "issues" } } });
      this.plansSeen = new Set(waiting.map(([k]) => k));
    }
    const { next, notes } = stageNotices(this.stages, this.agentStages());
    this.stages = next;
    for (const n of notes) post(n);
    if (hub() && hubState()) {
      const { inbox } = this.mail;
      if (this.mailSeen !== undefined)
        for (const n of newForUser(this.mailSeen, inbox))
          post({ title: `From ${n.slot}`, body: n.message.message, level: "info", action: { name: "layout.select", args: { stack: "panel-body", child: "slot" } } });
      this.mailSeen = lastSeenTimes(inbox);
    }
    this.keepConsole();
  }

  // Each slot's agent as the hub has it, with its stage from the slot's record, and its pane here when this app shows it.
  agentStages() {
    const state = hubState();
    if (!state) return [];
    const { slots } = herdrNow();
    return Object.entries(state.agents ?? {}).map(([slot, a]) => ({ address: a.address, slot, stage: state.slots?.[slot]?.stage?.name ?? null, pane: slots.get(slot)?.agent?.pane ?? null }));
  }

  // A hub kept working (upkeep.js), one at a time each.
  keep(cx, h) {
    if (this.checking.has(machineKey(h.machine))) return;
    this.checking.add(machineKey(h.machine));
    cx.spawn(async (cx) => {
      await upkeep(h);
      this.checking.delete(machineKey(h.machine));
      cx.notify();
    });
  }

  // The hub's notes for the panel's header: out of reach, its setup notes, a GitHub account lacking a scope
  // Coordinator needs (opening Settings, GitHub), and the worst memory level on the machines agents run on (which
  // machine in its tooltip).
  hubNotes(t, h) {
    if (!h) return [];
    const problems = checksOf(h.machine)?.problems ?? [];
    const errors = problems.filter((p) => p.level === "error").length;
    const setup = !h.online ? null : errors ? "Needs setup" : problems.length ? `${problems.length} note${problems.length > 1 ? "s" : ""}` : null;
    const lacking = h.online ? githubMissing(hubState()) : [];
    const th = this.throttle;
    const memory = h.online && THROTTLE_NOTE[th?.level];
    return [
      memory && badge(t, memory[0], memory[1], { id: "hub-memory", tooltip: memoryTip(th) }),
      !h.online && words(t, "Out of reach", { fixed: true, size: "meta", tone: "blocked" }),
      setup && link(t, "hub-check", setup, () => openCheck(h.machine)),
      lacking.length > 0 && link(t, "hub-github", "GitHub access", () => openSettings("github")),
    ];
  }

  // A space in this app's Herdr that isn't one of the hub's slots (under Other): focused on a click; Take it on and Zed
  // on hover.
  otherRow(t, { s, a, repo, place }, labels) {
    const l = a ? labels.get(a.address) ?? {} : {};
    const hovered = this.hovered === s.id;
    const second = l[LABEL.message];
    return surface(h_flex().id(`s-${s.id}`).pl(8).pr(8).h(second ? ROW.slotTwoLines : ROW.slot).flex_none().items_center().gap(9), t, "row", { selected: s.active, hover: true })
      .on_click(guarded("click a panel row", () => {
        if (a) run("pane.focus", { pane: a.pane });
        else run("space.select", { id: s.id });
      }))
      .on_hover((on, cx) => {
        if (on) this.hovered = s.id;
        else if (this.hovered === s.id) this.hovered = null;
        cx.notify();
      })
      .child(programIcon(t, a?.program))
      .child(v_flex().flex_1().min_w(0)
        .child(words(t, repo, { size: "body", truncate: true, tone: s.active || (s.status && s.status !== "idle") ? "foreground" : "muted" }))
        .when(Boolean(second), (el) => el.child(words(t, second, { truncate: true, size: "tiny", tone: "dim" }))))
      // Taken on as a slot from here: its dialog says whether it can be, and why not.
      .when(hovered && Boolean(place), (el) => el.child(link(t, `take-${s.id}`, "Take it on", (_e, cx) => {
        cx.stop_propagation();
        openTakeOn({ space: s.id });
      })))
      .when(hovered && Boolean(place), (el) => el.child(link(t, `zed-${s.id}`, "Zed", (_e, cx) => {
        cx.stop_propagation();
        const cwd = s.active ? focused()?.cwd : null;
        act(`Couldn't open ${repo} in Zed`, () => openInZed(s.machine ?? null, cwd || place));
      })))
      .when(Boolean(s.status), (el) => el.child(agentStatus(t, s.status)));
  }

  // The console, first in the list whether or not it runs: stopped, a placeholder that starts it (its space and its
  // Claude, carrying its last conversation on); running, focused on a click and shut down from here (its Claude and
  // space closed), back to the placeholder.
  consoleRow(t, now) {
    const { space, agent } = consoleSpace(now);
    const hovered = this.hovered === "console";
    const start = () => act("Couldn't start the console", () => openConsole());
    return surface(h_flex().id("console").px(8).h(ROW.slot).flex_none().items_center().gap(9), t, "row", { selected: Boolean(space?.active), hover: true })
      .on_click(guarded("click a slot row", () => (agent ? run("pane.focus", { pane: agent.pane }) : start())))
      .on_hover((on, cx) => {
        if (on) this.hovered = "console";
        else if (this.hovered === "console") this.hovered = null;
        cx.notify();
      })
      .child(icon(t, "mods/coordinator/console.svg", { size: "row", tone: agent ? "foreground" : "dim" }))
      .child(words(t, "Console", { size: "body", grow: true, truncate: true, tone: agent ? "foreground" : "muted" }))
      .when(hovered && !agent, (el) => el.child(link(t, "console-start", "Start", (_e, cx) => {
        cx.stop_propagation();
        start();
      })))
      .when(hovered && Boolean(space), (el) => el.child(link(t, "console-shut", "Shut down", (_e, cx) => {
        cx.stop_propagation();
        shutDownConsole();
      })))
      .when(!hovered && !agent, (el) => el.child(words(t, "stopped", { fixed: true, size: "tiny", tone: "dim" })))
      .when(!hovered && Boolean(agent), (el) => el.child(agentStatus(t, space?.status || "idle")));
  }

  // A repo of a group whose slot isn't started yet: dim, with Start on hover (an open issue of the group it's on, else
  // Start an agent, preset to the group).
  unstartedRow(t, h, group, repo, issues) {
    const id = `ns-${group.id}-${repo}`;
    const issue = group.issues.filter((i) => i.state === "open").map((i) => issues.get(i.slug)).find((i) => i?.repos.includes(repo)) ?? null;
    return surface(h_flex().id(id).pl(31).pr(8).h(ROW.slot).flex_none().items_center().gap(9), t, "row", { hover: true })
      .on_hover((on, cx) => {
        if (on) this.hovered = id;
        else if (this.hovered === id) this.hovered = null;
        cx.notify();
      })
      .child(div().w(16).flex_none().flex().justify_center().child(slotGlyph(t, "not started")))
      .child(words(t, repo, { size: "body", grow: true, truncate: true, tone: "dim" }))
      .when(this.hovered === id, (el) => el.child(link(t, `start-${id}`, "Start", (_e, cx) => {
        cx.stop_propagation();
        if (!issue) return openStart(repo, null, group.name);
        act(`Couldn't start ${repo}@${group.id}`, () => startIssue(h.development, { ...issue, repos: [repo] }));
      })))
      .when(this.hovered !== id, (el) => el.child(words(t, "not started", { fixed: true, size: "tiny", tone: "dim" })));
  }

  // A slot the hub manages, as its State has it: its repo on its first line and the machine it runs on and its
  // worktree's branch on its second, Lead when it leads its group, its unread messages, and its agent's live glyph
  // while one runs (the hub reads it from herdr-core on its machine), else its slot's glyph at its start; never a
  // status chip or word, which only the Slot view shows; a click focuses its agent or space when this app shows them,
  // and opens its Slot view; on hover, Resume when no agent runs, and Lead or No lead in a group of more than one
  // slot (`group`).
  hubSlotRow(t, { h, x, local, inbox, group = null }) {
    const state = hubState() ?? {};
    const id = `hs-${x.slot}`;
    const agent = state.agents?.[x.slot] ?? null;
    const unread = inbox[x.slot]?.unread ?? 0;
    const hovered = this.hovered === id;
    const resumable = !agent && (x.status === "stopped" || x.status === "failed");
    const leads = Boolean(group && group.lead === x.slot);
    const many = group && group.slots.filter((y) => y.status !== "not started").length > 1;
    const tone = local?.space?.active || (agent && agent.status !== "idle") ? "foreground" : "muted";
    return surface(h_flex().id(id).pl(31).pr(8).h(ROW.slotTwoLines).flex_none().items_center().gap(9), t, "row", { selected: Boolean(local?.space?.active), hover: true })
      .on_click(guarded("click a panel row", () => {
        if (local?.agent) run("pane.focus", { pane: local.agent.pane });
        else if (local?.space) run("space.select", { id: local.space.id });
        if (local) showSlot();
      }))
      .on_hover((on, cx) => {
        if (on) this.hovered = id;
        else if (this.hovered === id) this.hovered = null;
        cx.notify();
      })
      .child(agent ? programIcon(t, local?.agent?.program) : div().w(16).flex_none().flex().justify_center().child(slotGlyph(t, x.status)))
      .child(v_flex().flex_1().min_w(0)
        .child(words(t, x.repo, { size: "body", truncate: true, tone }))
        .child(h_flex().gap(6).min_w(0)
          .when(Boolean(x.machine), (el) => el.child(words(t, machineLabel(x.machine, h), { truncate: true, size: "tiny", tone: "dim" })))
          .when(Boolean(x.branch), (el) => el.child(words(t, x.branch, { truncate: true, size: "tiny", tone: "dim" })))))
      .when(hovered && resumable, (el) => el.child(link(t, `resume-${id}`, "Resume", (_e, cx) => {
        cx.stop_propagation();
        act(`Couldn't resume ${x.slot}`, () => resume(null, { repo: x.repo, group: x.group }));
      })))
      .when(hovered && Boolean(many), (el) => el.child(link(t, `lead-${id}`, leads ? "No lead" : "Lead", (_e, cx) => {
        cx.stop_propagation();
        act(`Couldn't change ${group.name}'s lead`, () => setLead(group.id, leads ? null : x.slot));
      }, { tooltip: leads ? "Its group's slots work as peers" : "The rest of its group follow it" })))
      .when(leads, (el) => el.child(badge(t, "Lead", "info", { id: `lead-badge-${id}`, tooltip: `It leads ${group.name}: its other slots follow it.` })))
      .when(unread > 0, (el) => el.child(badge(t, `${unread} new`, "info", { id: `unread-${id}`, tooltip: "Messages for you: open its Slot view" })))
      .when(Boolean(agent), (el) => el.child(agentGlyph(t, agent.status)));
  }

  // The Error Watcher (hub/watcher.js), directly below the console's row once the hub has started its slot: one line as
  // the console's, a Coordinator system rather than a slot. Its agent's status while one runs, the watching dot while
  // only its Watcher's tab does (its space open), else stopped; a click focuses its agent, or its space, and opens its
  // Slot view.
  watcherRow(t, h, now) {
    const state = hubState() ?? {};
    const slot = state.errorWatch?.slot;
    if (!h || !slot || !state.slots?.[slot]?.machine) return null;
    const local = now.slots.get(slot) ?? null;
    const agent = state.agents?.[slot] ?? null;
    const on = Boolean(agent || local?.space);
    return surface(h_flex().id("watcher").px(8).h(ROW.slot).flex_none().items_center().gap(9), t, "row", { selected: Boolean(local?.space?.active), hover: true })
      .on_click(guarded("click a slot row", () => {
        if (local?.agent) run("pane.focus", { pane: local.agent.pane });
        else if (local?.space) run("space.select", { id: local.space.id });
        if (local) showSlot();
      }))
      .child(icon(t, "mods/coordinator/watcher.svg", { size: "row", tone: on ? "foreground" : "dim" }))
      .child(words(t, "Error watcher", { size: "body", grow: true, truncate: true, tone: on ? "foreground" : "muted" }))
      .child(on ? agentStatus(t, agent?.status ?? "idle") : words(t, "stopped", { fixed: true, size: "tiny", tone: "dim" }));
  }

  // A group's heading clicked: its slots hidden, or shown again.
  fold(id, cx) {
    if (!this.folded.delete(id)) this.folded.add(id);
    localStorage.setItem(FOLDED, JSON.stringify([...this.folded]));
    cx?.notify();
  }

  // The panel's list under the hub: the default group always, first, heading its started slots (its loose groups'),
  // then its other groups at work from the hub's State (a slot started or an open issue), each heading its started
  // slots and its repos not started yet (none while it's folded; its heading's click folds and unfolds it, its gear
  // opens its settings, its + makes a slot in it); then the spaces in this app's Herdr that aren't the hub's slots,
  // under Other.
  hubRows(t, h, labels, now) {
    const state = hubState() ?? {};
    const issues = new Map(this.issues.map((i) => [i.slug, i]));
    const { inbox } = this.mail;
    const on = new Set(agentMachines(h).map((m) => machineKey(m)));
    const all = groupsOf(state, { live: true });
    const started = (g) => g.slots.filter((x) => x.status !== "not started");
    const hubSlots = new Set(all.flatMap((g) => started(g).map((x) => x.slot)));
    // The Error Watcher's group has its row below the console's (watcherRow), never here; loose groups show in the
    // default group.
    const watcher = state.errorWatch?.slot ?? null;
    const groups = all.filter((g) => g.id !== DEFAULT_GROUP && !g.loose && !g.slots.some((x) => x.slot === watcher));
    const home = groupsOf(state).find((g) => g.id === DEFAULT_GROUP);
    // This app's spaces that aren't the hub's slots, on the machines agents run on (the console has its own row).
    const own = consoleSpace(now).space?.id;
    const others = now.spaces
      .filter(({ s }) => s.id !== own && (on.has(machineKey(s.machine)) || machineKey(s.machine) === machineKey(h.machine)))
      .filter(({ slot }) => !slot || !hubSlots.has(slot))
      .map(({ s, place }) => ({ s, place, a: now.agents.find((a) => a.space === s.id), repo: s.name }))
      .sort((x, y) => x.repo.localeCompare(y.repo));
    const rows = [];
    // No State yet: nothing to tell its slots from other spaces by, so neither is listed until it comes.
    if (!hubState() && h.online) return [note(t, hubStatus().updating ? "Updating the hub to this mod's version…" : "Reading the hub…")];
    const header = (g) => {
      const open = g.issues.filter((i) => i.state === "open").map((i) => issues.get(i.slug)).filter(Boolean);
      const waits = open.some((i) => (i.plans ?? []).some((p) => !p.approved));
      const working = g.id === DEFAULT_GROUP ? [] : open.map((i) => i.title);
      return groupHeader(t, `gr-${g.id}`, g.name, working.length ? `${working[0]}${working.length > 1 ? ` +${working.length - 1}` : ""}` : null, (cx) => this.fold(g.id, cx), [
        waits && badge(t, "Plan waits", "warning", { id: `gr-waits-${g.id}`, tooltip: "A plan waits for your approval: open its issue" }),
        h.online && iconButton(t, `gr-new-${g.id}`, "mods/workspace-chrome/plus.svg", `New slot in ${g.name}`, () => openNewSlot(g.id)),
        iconButton(t, `gr-settings-${g.id}`, "mods/coordinator/gear.svg", `${g.name}'s settings`, () => openGroup(g.id)),
      ], { color: g.color, folded: this.folded.has(g.id) });
    };
    if (home) {
      rows.push(header(home));
      if (!this.folded.has(home.id)) for (const x of started(home)) rows.push(this.hubSlotRow(t, { h, x, local: now.slots.get(x.slot) ?? null, inbox, group: home }));
    }
    for (const g of groups) {
      rows.push(header(g));
      if (this.folded.has(g.id)) continue;
      for (const x of started(g)) rows.push(this.hubSlotRow(t, { h, x, local: now.slots.get(x.slot) ?? null, inbox, group: g }));
      for (const y of g.slots.filter((x) => x.status === "not started")) rows.push(this.unstartedRow(t, h, g, y.repo, issues));
    }
    if (others.length) {
      rows.push(groupLabel(t, "Other"));
      for (const x of others) rows.push(this.otherRow(t, x, labels));
    }
    return rows;
  }

  // The Slot view follows the sidebar's selection, the focused space (Herdr draws again whenever focus moves): a slot
  // the hub's State has opens in it, anything else (nothing, the console, a space that isn't a slot, a slot State
  // doesn't have) closes it. Acted on only as the selection changes, and not before this copy has State.
  followSelection(now) {
    const state = hubState();
    if (!state) return;
    const f = focused();
    const name = f ? now.spaces.find(({ s }) => s.id === f.space)?.slot ?? null : null;
    const slot = name && state.slots?.[name] ? name : null;
    if (slot === this.following) return;
    this.following = slot;
    followSlot(slot);
  }

  render(t) {
    const labels = new Map(terminals().map((x) => [x.address, x.labels ?? {}]));
    const h = hub();
    const now = herdrNow();
    this.followSelection(now);
    const rows = h ? this.hubRows(t, h, labels, now) : [];
    return surface(v_flex().size_full().min_h(0), t, "chrome")
      .child(sidebarHeader(t, "Coordinator", [
        ...this.hubNotes(t, h),
        h?.online && iconButton(t, "co-group", "mods/workspace-chrome/plus.svg", "New group", () => openGroup()),
        tabBarButton(t, "co-settings", "mods/coordinator/gear.svg", "Settings", false, () => openSettings()),
      ]))
      .when(!h, (el) => el.child(div().px(16).child(note(t, "No hub yet. In Settings, switch on a machine as a hub: Coordinator works there."))))
      .child(v_flex().id("co-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().child(this.consoleRow(t, now)).children([this.watcherRow(t, h, now)].filter(Boolean)).children(rows));
  }
}
