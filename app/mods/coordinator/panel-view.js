// The Coordinator panel in the sidebar: its header (the hub's setup and memory notes, New group, Repos, the Features'
// buttons, Settings), the
// console first (stopped or running, started and focused from its row), the Error Watcher's slot, the default group
// (always, holding every slot not put in another), then every other group of the hub's, empty or not (each heading its slots, in its
// icon's color, with what it works on and its + for a new slot), and each slot's row (its agent's icon, its repo, the
// machine it runs on and its worktree's branch, a crown on its icon when it leads, its agent's glyph,
// and no action). Everything it shows comes from Herdr
// live, and from the hub's State as its Events arrive. Nothing here runs on a timer: notices come from State changing,
// and the hub is kept working (upkeep.js) when the app loads and when the hub chosen, or whether it's reached, changes,
// and as State changes while a machine switched on isn't brought under it and Herdr's reach of it, or the hub, changed.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { terminals, run } from "herdr";
import { LABEL, parseSlot } from "./shared/shared.js";
import { lacks } from "./hub-issues.js";
import { PAIRING_ASKED } from "./commands.js";
import { newForUser, lastSeenTimes } from "./hub-messages.js";
import { hubState, hubStatus, follow } from "./hub-state.js";
import { issuesOf, groupsOf, inboxOf, waitingOf, throttleOf, githubMissing } from "./shared/derive.js";
import { DEFAULT_GROUP, slotGroupOf } from "./shared/shared.js";
import { openGroup } from "./group-dialog.js";
import { shownGroups, moveSlotTo, orderGroup } from "./hub-groups.js";
import { openMoveGroup } from "./move-group-dialog.js";
import { upkeep, bringDue } from "./upkeep.js";
import { herdrNow, agentMachines, selected, pick, dropMovedPick } from "./slots.js";
import { THROTTLE_NOTE } from "./hub-throttle.js";
import { followSettings, hub } from "./store.js";
import { machineKey, machineLabel } from "./machine.js";
import { checksOf } from "./check.js";
import { openCheck } from "./check-view.js";
import { ensureLayout, showSlot, followSlot, openSettings, PANELS, panelShown, showPanel } from "./layout.js";
import { openIssue, issueOverlay } from "./feature-issue.js";
import { stageNotices, post } from "./notices.js";
import { headerButtons, featureNotices } from "./features.js";
import { openStart, openNewSlot } from "./start-dialog.js";
import { openConsole, consoleSpace, keepConsole } from "./console.js";
import { settings } from "./store.js";
import { ROW } from "./ui-scale.js";
import { words, link, iconButton, badge, surface, icon, noteIcon } from "./ui-controls.js";
import { note, agentStatus, agentGlyph, programIcon, crowned, groupHeader, groupLabel, tabBarIcon, sidebarHeader, slotGlyph, slotName } from "./ui.js";
import { guarded, reportError } from "./errors.js";
import { ensureIcons, iconsWanted } from "./icons.js";

// Landing's own stages, shown as a badge.

// Runs a slot action, telling the user when it fails.
// Which machines are short of memory, and what that means there.
const memoryTip = (th) => {
  const short = Object.entries(th?.machines ?? {}).filter(([, m]) => m.level !== "ok");
  const where = short.length ? short.map(([name, m]) => `${name || "the hub"} (${m.level === "hard" ? "nearly out" : "short"})`).join(", ") : "a machine";
  return th?.level === "hard" ? `Memory is nearly out on ${where}: working agents there are asked to stop at a safe point; new starts there are held.` : `Memory is short on ${where}: new starts there are held, and idle agents closed, until it's clear.`;
};
const stuckTip = (s) => `${s.checkout}${s.machine ? ` on ${s.machine}` : ""} isn't up to origin/${s.base}: ${s.why}. It's retried each minute.`;
// The groups folded in the panel, by id: this computer's own, kept in the mod's localStorage as Herdr's Spaces keeps
// its folded machines, so it holds across restarts.
const FOLDED = "groups.folded";
// How long Herdr's tab bar holds the side panel it restores as focus moves to a space, in ms.
const TAB_BAR_RESTORE = 1000;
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
    // A slot's row pressed and dragged (its address), and the group heading it's over: dropped there, it moves there.
    this.pressed = null;
    this.over = null;
    followSettings(cx, (cx) => this.onHubs(cx));
    follow(cx, (cx) => this.onState(cx));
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

  // State changed: a plan newly waiting, a Feature's notice newly due (features.js), a message newly to the user and a
  // hub page newly asking for a pairing code each told once (none for what was there when State first came); groups' icons unpacked to be drawn.
  onState(cx) {
    if (hub() && hubState()) {
      const asked = hubState().pairingAsked ?? null;
      if (this.askedSeen !== undefined && asked && asked !== this.askedSeen) post(PAIRING_ASKED);
      this.askedSeen = asked;
      const waiting = this.issues.filter((i) => i.state !== "closed").flatMap((i) => (i.plans ?? []).filter((p) => !p.approved).map((p) => [`${i.id}|${p.name}`, i, p]));
      if (this.plansSeen)
        for (const [k, i, p] of waiting)
          if (!this.plansSeen.has(k)) post({ title: `${i.slug}: ${p.name} waits for you`, body: `${i.title}. Open it to read and approve it.`, level: "info", action: { overlay: issueOverlay({ repo: i.repo, slug: i.slug }) } });
      this.plansSeen = new Set(waiting.map(([k]) => k));
      const told = featureNotices(hubState());
      if (this.featureSeen) for (const { key, ...n } of told) if (!this.featureSeen.has(key)) post({ level: "info", ...n });
      this.featureSeen = new Set(told.map((n) => n.key));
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
      const keys = Object.values(hubState().groups ?? {}).map((g) => g.icon).filter(Boolean);
      if (iconsWanted(keys))
        cx.spawn(async (cx) => {
          try {
            if (await ensureIcons(keys)) cx.notify();
          } catch (e) {
            reportError("group icons", e);
          }
        });
    }
    // A machine switched on but not brought under the hub yet, tried again as Herdr's reach of it, or the hub, changes.
    const due = bringDue(hubState(), hub());
    if (due !== this.bringSeen && (!due || this.keep(cx, hub()))) this.bringSeen = due;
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
    if (this.checking.has(machineKey(h.machine))) return false;
    this.checking.add(machineKey(h.machine));
    cx.spawn(async (cx) => {
      await upkeep(h);
      this.checking.delete(machineKey(h.machine));
      cx.notify();
    });
    return true;
  }

  // The hub's notes for the panel's header: out of reach, its setup notes, a GitHub account lacking a scope
  // Coordinator needs (opening Settings, GitHub), the worst memory level on the machines agents run on (which
  // machine in its tooltip), and a main checkout a landing couldn't bring up to its default branch (a warning icon,
  // which and why in its tooltip; it goes once the hub's retry brings it up).
  hubNotes(t, h) {
    if (!h) return [];
    const problems = checksOf(h.machine)?.problems ?? [];
    const errors = problems.filter((p) => p.level === "error").length;
    const setup = !h.online ? null : errors ? "Needs setup" : problems.length ? `${problems.length} note${problems.length > 1 ? "s" : ""}` : null;
    const lacking = h.online ? githubMissing(hubState()) : [];
    const th = this.throttle;
    const memory = h.online && THROTTLE_NOTE[th?.level];
    const stuck = h.online ? Object.values(hubState()?.stuck ?? {}) : [];
    return [
      memory && badge(t, memory[0], memory[1], { id: "hub-memory", tooltip: memoryTip(th) }),
      stuck.length > 0 && noteIcon(t, "hub-stuck", "mods/coordinator/checkout-behind.svg", ["Checkout behind", ...stuck.map(stuckTip)].join("\n")),
      !h.online && words(t, "Out of reach", { fixed: true, size: "meta", tone: "blocked" }),
      setup && link(t, "hub-check", setup, () => openCheck(h.machine)),
      lacking.length > 0 && link(t, "hub-github", "GitHub access", () => openSettings("github")),
    ];
  }

  // A space in this app's Herdr that isn't one of the hub's slots (under Other): focused on a click.
  otherRow(t, { s, a, repo }, labels) {
    const l = a ? labels.get(a.address) ?? {} : {};
    const second = l[LABEL.message];
    return surface(h_flex().id(`s-${s.id}`).pl(8).pr(8).h(second ? ROW.slotTwoLines : ROW.slot).flex_none().items_center().gap(9), t, "row", { selected: s.active, hover: true })
      .on_click(guarded("click a panel row", () => {
        if (a) run("pane.focus", { pane: a.pane });
        else run("space.select", { id: s.id });
      }))
      .child(programIcon(t, a?.program))
      .child(v_flex().flex_1().min_w(0)
        .child(words(t, repo, { size: "body", truncate: true, tone: s.active || (s.status && s.status !== "idle") ? "foreground" : "muted" }))
        .when(Boolean(second), (el) => el.child(words(t, second, { truncate: true, size: "tiny", tone: "dim" }))))
      .when(Boolean(s.status), (el) => el.child(agentStatus(t, s.status)));
  }

  // The console, first in the list whether or not it runs: stopped, a placeholder whose click starts it (its space and
  // its Claude, carrying its last conversation on); running, focused on a click. Never shut down from Coordinator: the
  // user closes its Claude themselves.
  consoleRow(t, now) {
    const { space, agent } = consoleSpace(now);
    const start = () => act("Couldn't start the console", () => openConsole());
    return surface(h_flex().id("console").px(8).h(ROW.slot).flex_none().items_center().gap(9), t, "row", { selected: Boolean(space?.active), hover: true })
      .on_click(guarded("click a slot row", () => (agent ? run("pane.focus", { pane: agent.pane }) : start())))
      .child(icon(t, "mods/coordinator/console.svg", { size: "row", tone: agent ? "foreground" : "dim" }))
      .child(words(t, "Console", { size: "body", grow: true, truncate: true, tone: agent ? "foreground" : "muted" }))
      .when(!agent, (el) => el.child(words(t, "stopped", { fixed: true, size: "tiny", tone: "dim" })))
      .when(Boolean(agent), (el) => el.child(agentStatus(t, space?.status || "idle")));
  }

  // A repo of a group whose slot isn't started yet: dim, its worktree's name beside it; a click opens where it's
  // started, the open issue of the group it's on, else Start an agent, preset to the group.
  unstartedRow(t, group, repo, slot, issues) {
    const id = `ns-${group.id}-${repo}`;
    const issue = group.issues.filter((i) => i.state !== "closed").map((i) => issues.get(i.id)).find((i) => i?.repo === repo) ?? null;
    return surface(h_flex().id(id).pl(31).pr(8).h(ROW.slot).flex_none().items_center().gap(9), t, "row", { onClick: () => (issue ? openIssue({ repo, slug: issue.slug }) : openStart(repo, null, group.name)) })
      .child(div().w(16).flex_none().flex().justify_center().child(slotGlyph(t, "not started")))
      .child(div().flex_1().min_w(0).child(slotName(t, repo, parseSlot(slot)?.group, { tone: "dim", worktreeTone: "muted" })))
      .child(words(t, "not started", { fixed: true, size: "tiny", tone: "dim" }));
  }

  // A slot the hub manages, as its State has it: its repo and its worktree's name (its address after the @, what the
  // user knows it by) on its first line, and the machine it runs on on its second, with its branch when that isn't
  // the worktree's name, a gold crown on its icon when it leads its group, its unread messages, and its agent's live glyph
  // while one runs (the hub reads it from herdr-core on its machine), else its slot's glyph at its start; never a
  // status chip or word, which only the Slot view shows; no action on it, which the Slot view and its group's
  // settings have; a click selects it (`select`).
  hubSlotRow(t, { h, x, local, inbox, group = null }) {
    const state = hubState() ?? {};
    const id = `hs-${x.slot}`;
    const agent = state.agents?.[x.slot] ?? null;
    const unread = inbox[x.slot]?.unread ?? 0;
    const leads = Boolean(group && group.lead === x.slot);
    const chosen = this.selection?.name === x.slot;
    const tone = chosen || (agent && agent.status !== "idle") ? "foreground" : "muted";
    const worktree = parseSlot(x.slot)?.group ?? null;
    return surface(h_flex().id(id).pl(31).pr(8).h(ROW.slotTwoLines).flex_none().items_center().gap(9), t, "row", { selected: chosen, hover: true })
      .on_click(guarded("click a panel row", () => this.select(x.slot, local)))
      .on_mouse_down("left", () => this.press(x.slot))
      .on_mouse_move((_e, cx) => this.dragOver(null, cx))
      .on_mouse_down("right", () => openMoveGroup(x.slot))
      .child(crowned(t, `crown-${id}`, agent ? programIcon(t, local?.agent?.program) : div().w(16).flex_none().flex().justify_center().child(slotGlyph(t, x.status)), leads ? `It leads ${group.name}: its other slots follow it.` : null))
      .child(v_flex().flex_1().min_w(0)
        .child(slotName(t, x.repo, worktree, { tone, worktreeTone: "accent" }))
        .child(h_flex().gap(6).min_w(0)
          .when(Boolean(x.machine), (el) => el.child(words(t, machineLabel(x.machine, h), { truncate: true, size: "tiny", tone: "dim" })))
          .when(Boolean(x.branch) && x.branch !== worktree, (el) => el.child(words(t, x.branch, { truncate: true, size: "tiny", tone: "dim" })))))
      .when(unread > 0, (el) => el.child(badge(t, `${unread} new`, "info", { id: `unread-${id}`, tooltip: "Messages for you, in the bell; cleared as its Slot view opens" })))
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
    return surface(h_flex().id("watcher").px(8).h(ROW.slot).flex_none().items_center().gap(9), t, "row", { selected: this.selection?.name === slot, hover: true })
      .on_click(guarded("click a slot row", () => this.select(slot, local)))
      .child(icon(t, "mods/coordinator/watcher.svg", { size: "row", tone: on ? "foreground" : "dim" }))
      .child(words(t, "Error watcher", { size: "body", grow: true, truncate: true, tone: on ? "foreground" : "muted" }))
      .child(on ? agentStatus(t, agent?.status ?? "idle") : words(t, "stopped", { fixed: true, size: "tiny", tone: "dim" }));
  }

  // A slot's row clicked: its agent or space focused when this app shows one, else the slot picked, the sidebar's
  // selection either way (`slots.js` `selected`), and the Slot view opened on it.
  select(slot, local) {
    pick(local?.space ? null : slot);
    if (local?.agent) run("pane.focus", { pane: local.agent.pane });
    else if (local?.space) run("space.select", { id: local.space.id });
    showSlot();
  }

  // A slot's row dragged onto a group's heading, as Herdr's Spaces drags a space: pressed, the heading it's over marked,
  // and released there, moved into that group (running or not); released anywhere else, nothing.
  press(slot) {
    this.pressed = slot;
    this.over = null;
  }

  dragOver(id, cx) {
    if (!this.pressed || this.over === id) return;
    this.over = id;
    cx.notify();
  }

  // A group's heading dragged onto another's: it goes just before that one in the panel's order.
  pressGroup(id) {
    this.pressed = { group: id };
    this.over = null;
  }

  drop(id, cx) {
    const pressed = this.pressed;
    this.release(cx);
    if (!pressed || !id) return;
    if (pressed.group) {
      if (pressed.group !== id) orderGroup(pressed.group, id);
    } else if (slotGroupOf(hubState() ?? {}, pressed) !== id) moveSlotTo(pressed, id);
  }

  release(cx) {
    if (!this.pressed) return;
    this.pressed = null;
    this.over = null;
    cx.notify();
  }

  // A group's heading clicked: its slots hidden, or shown again.
  fold(id, cx) {
    if (!this.folded.delete(id)) this.folded.add(id);
    localStorage.setItem(FOLDED, JSON.stringify([...this.folded]));
    cx?.notify();
  }

  // The panel's list under the hub: every group in the order the user dragged their headings into (the default group
  // first until moved), the default group heading its started slots (its loose groups'), every other group in the hub's State, at work or not (one with nothing in it shows its heading and its +), each heading its lead, then its started
  // slots and its repos not started yet (none while it's folded; its heading's click folds and unfolds it, its gear
  // opens its settings, its + makes a slot in it); then the spaces in this app's Herdr that aren't the hub's slots,
  // under Other.
  hubRows(t, h, labels, now) {
    const state = hubState() ?? {};
    const issues = new Map(this.issues.map((i) => [i.id, i]));
    const { inbox } = this.mail;
    const on = new Set(agentMachines(h).map((m) => machineKey(m)));
    const all = groupsOf(state);
    const started = (g) => g.slots.filter((x) => x.status !== "not started");
    const hubSlots = new Set(all.flatMap((g) => started(g).map((x) => x.slot)));
    // The Error Watcher's group has its row below the console's (watcherRow), never here; loose groups show in the
    // default group (shownGroups).
    const groups = shownGroups(state);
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
      const open = g.issues.filter((i) => i.state !== "closed").map((i) => issues.get(i.id)).filter(Boolean);
      const waits = open.some((i) => (i.plans ?? []).some((p) => !p.approved));
      const working = g.id === DEFAULT_GROUP ? [] : open.map((i) => i.title);
      return groupHeader(t, `gr-${g.id}`, g.name, working.length ? `${working[0]}${working.length > 1 ? ` +${working.length - 1}` : ""}` : null, (cx) => this.fold(g.id, cx), [
        waits && badge(t, "Plan waits", "warning", { id: `gr-waits-${g.id}`, tooltip: "A plan waits for your approval: open its issue" }),
        h.online && iconButton(t, `gr-new-${g.id}`, "mods/workspace-chrome/plus.svg", `New slot in ${g.name}`, () => openNewSlot(g.id)),
        iconButton(t, `gr-settings-${g.id}`, "mods/coordinator/gear.svg", `${g.name}'s settings`, () => openGroup(g.id)),
      ], { color: g.color, icon: g.icon, folded: this.folded.has(g.id), dropping: Boolean(this.pressed) && this.over === g.id })
        .on_mouse_down("left", () => this.pressGroup(g.id))
        .on_mouse_move((_e, cx) => this.dragOver(g.id, cx))
        .on_mouse_up("left", (_e, cx) => this.drop(g.id, cx));
    };
    // Every group in the order the user dragged them into (the default group first until moved).
    for (const g of groups) {
      rows.push(header(g));
      if (this.folded.has(g.id)) continue;
      // Its lead first, whatever its status, then its started slots, then those not started (none in the default group).
      // A slot with a record (moved in, or started once) is its own row, its worktree's name telling it from others of its repo.
      const listed = [...started(g), ...(g.id === DEFAULT_GROUP ? [] : g.slots.filter((x) => x.status === "not started"))];
      for (const x of [...listed.filter((x) => x.slot === g.lead), ...listed.filter((x) => x.slot !== g.lead)]) {
        rows.push(x.status !== "not started" || state.slots?.[x.slot] ? this.hubSlotRow(t, { h, x, local: now.slots.get(x.slot) ?? null, inbox, group: g }) : this.unstartedRow(t, g, x.repo, x.slot, issues));
      }
    }
    if (others.length) {
      rows.push(groupLabel(t, "Other"));
      for (const x of others) rows.push(this.otherRow(t, x, labels));
    }
    return rows;
  }

  // The Slot view follows the sidebar's selection (`slots.js` `selected`; Herdr draws again whenever focus or its shared
  // notes change): a slot the hub's State has opens in it, anything else (nothing, the console, a space that isn't a
  // slot, a slot State doesn't have) closes it. Acted on only as the selection changes, and not before this copy has
  // State. Herdr's tab bar remembers the side panel per space and, as focus moves to a space, restores that space's
  // (closed if it never had one) in a draw after this one, holding its restore for a second (`tabs`, `sheet-tabs`
  // `syncPanel`): for that second the Slot view opened on a slot is shown again over it.
  followSelection(now) {
    dropMovedPick();
    this.selection = selected(now);
    const state = hubState();
    if (!state) return;
    const name = this.selection?.name ?? null;
    const slot = name && state.slots?.[name] ? name : null;
    if (slot !== this.following) {
      this.following = slot;
      this.holding = slot ? Date.now() + TAB_BAR_RESTORE : 0;
      return followSlot(slot);
    }
    if (slot && Date.now() < this.holding && !panelShown("slot")) showSlot();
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
        h?.online && tabBarIcon(t, "co-group", "mods/workspace-chrome/plus.svg", "New group", false, () => openGroup()),
        ...PANELS.filter((p) => p.button === "sidebar").map((p) => tabBarIcon(t, `co-${p.id}`, p.icon, p.title, panelShown(p.id), () => showPanel(p.id))),
        ...(h ? headerButtons(t) : []),
        tabBarIcon(t, "co-settings", "mods/coordinator/gear.svg", "Settings", false, () => openSettings()),
      ]))
      .when(!h, (el) => el.child(div().px(16).child(note(t, "No hub yet. In Settings, switch on a machine as a hub: Coordinator works there."))))
      .child(v_flex().id("co-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().on_mouse_up("left", (_e, cx) => this.release(cx)).child(this.consoleRow(t, now)).children([this.watcherRow(t, h, now)].filter(Boolean)).children(rows));
  }
}
