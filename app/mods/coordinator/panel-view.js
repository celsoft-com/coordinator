// The Coordinator panel in the sidebar: the console first (stopped or running, started and shut down from its
// row), the hub (a band, with its setup notes and a new space there),
// its started tracks (each heading its slots, with its issue's title), and each slot's row (its agent's icon,
// repo, latest message, stage and status; Resume on hover). Everything it shows comes from Herdr
// live, and from the hub's State as its Events arrive. Nothing here runs on a timer: notices come from State changing,
// and the hub is kept working (upkeep.js) when the app loads and when the hub chosen, or whether it's reached, changes.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, spaces, terminals, run, notify, focused } from "herdr";
import { LABEL } from "./shared/shared.js";
import { lacks } from "./hub-issues.js";
import { newForUser, lastSeenTimes } from "./hub-messages.js";
import { hubState, follow } from "./hub-state.js";
import { issuesOf, inboxOf, waitingOf, throttleOf } from "./shared/derive.js";
import { upkeep } from "./upkeep.js";
import { resume, startIssue, placeOf, slotOfSpace, agentMachines } from "./slots.js";
import { broughtBack, THROTTLE_NOTE } from "./hub-throttle.js";
import { followSettings, hubs } from "./store.js";
import { machineKey, machineLabel } from "./machine.js";
import { checksOf } from "./check.js";
import { openCheck } from "./check-view.js";
import { ensureLayout, showIssues, showSlot, openSettings } from "./layout.js";
import { stageNotices } from "./notices.js";
import { openInZed } from "./zed.js";
import { openTakeOn } from "./start-dialog.js";
import { openConsole, shutDownConsole, consoleSpace, tellConsole as tellTheConsole } from "./console.js";
import { settings } from "./store.js";
import { ROW } from "./ui-scale.js";
import { words, link, iconButton, badge, surface, icon } from "./ui-controls.js";
import { hubHeader, note, stageBadge, agentStatus, programIcon, trackHeader, groupLabel, tabBarButton, sidebarHeader, slotGlyph } from "./ui.js";

// Landing's own stages, shown as a badge; an agent's own word goes on its row's second line.
const LANDING_STAGES = ["landing", "pr", "landed"];

// Runs a slot action, telling the user when it fails.
// Which machines are short of memory, and what that means there.
const memoryTip = (th) => {
  const short = Object.entries(th?.machines ?? {}).filter(([, m]) => m.level !== "ok");
  const where = short.length ? short.map(([name, m]) => `${name || "the hub"} (${m.level === "hard" ? "nearly out" : "short"})`).join(", ") : "a machine";
  return th?.level === "hard" ? `Memory is nearly out on ${where}: working agents there are asked to stop at a safe point; new starts there are held.` : `Memory is short on ${where}: new starts there are held, and idle agents closed, until it's clear.`;
};
const act = (title, work) => work().catch((e) => notify({ title, body: String(e?.message ?? e), level: "error" }));

export class PanelView {
  constructor(_view, cx) {
    ensureLayout();
    this.mailSeen = undefined;
    this.stages = {};
    this.hovered = null;
    this.checking = new Set();
    followSettings(cx, (cx) => this.onHubs(cx));
    follow(cx, () => this.onState());
    this.tellConsole();
  }

  // The console told what changed for it (console.js), as the mod loads and as State changes.
  tellConsole() {
    tellTheConsole(hubState()).catch((e) => notify({ title: "Couldn't tell the console", body: String(e?.message ?? e), level: "error" }));
  }

  // The hubs as Settings has them: one newly chosen or newly reached kept working.
  onHubs(cx) {
    const now = hubs().filter((h) => h.online).map((h) => machineKey(h.machine));
    for (const h of hubs()) if (h.online && !this.reached?.includes(machineKey(h.machine))) this.keep(cx, h);
    this.reached = now;
  }

  // The hub's State as this copy has it, by the hub's machine key, as the panel draws it: its issues, the user's
  // messages and the slots whose messages wait, and its throttles.
  get issues() {
    const h = hubs()[0];
    return h && hubState() ? { [machineKey(h.machine)]: issuesOf(hubState(), { all: true }).map((i) => ({ machine: h.machine, ...i })) } : {};
  }
  get mail() {
    const h = hubs()[0];
    return h && hubState() ? { [machineKey(h.machine)]: { inbox: inboxOf(hubState()), waiting: waitingOf(hubState()) } } : {};
  }
  get throttles() {
    const h = hubs()[0];
    return h && hubState() ? { [machineKey(h.machine)]: throttleOf(hubState()) } : {};
  }

  // State changed: a plan newly waiting and a message newly to the user each told once (none for what was there
  // when State first came), and the throttle's ready ones brought back.
  onState() {
    const issues = this.issues;
    for (const h of hubs()) {
      const key = machineKey(h.machine);
      const waiting = (issues[key] ?? []).filter((i) => i.state !== "closed").flatMap((i) => (i.plans ?? []).filter((p) => !p.approved).map((p) => [`${i.slug}|${p.name}`, i, p]));
      this.plansSeen ??= {};
      if (this.plansSeen[key])
        for (const [k, i, p] of waiting)
          if (!this.plansSeen[key].has(k)) notify({ title: `${i.slug}: ${p.name} waits for you`, body: `${i.title}. Open it in Issues to read and approve it.`, level: "info", action: { name: "layout.select", args: { stack: "panel-body", child: "issues" } } });
      this.plansSeen[key] = new Set(waiting.map(([k]) => k));
    }
    const { next, notes } = stageNotices(this.stages, this.agentStages());
    this.stages = next;
    for (const n of notes) notify(n);
    const mail = this.mail;
    if (this.mailSeen !== undefined)
      for (const n of newForUser(this.mailSeen, mail))
        notify({ title: `From ${n.slot}`, body: n.message.message, level: "info", action: { name: "layout.select", args: { stack: "panel-body", child: "slot" } } });
    this.mailSeen = lastSeenTimes(mail);
    this.bringThrottled();
    this.tellConsole();
  }

  // Each slot's agent as the hub has it, with its stage from the slot's record, and its pane here when this app shows it.
  agentStages() {
    const state = hubState();
    if (!state) return [];
    const local = agents();
    return Object.entries(state.agents ?? {}).map(([slot, a]) => ({ address: a.address, slot, stage: state.slots?.[slot]?.stage?.name ?? null, pane: this.localOf(slot, local)?.agent?.pane ?? null }));
  }

  // A hub slot's space and agent in this app's Herdr, when it shows them (to focus): { space, agent } or null.
  localOf(name, local = agents()) {
    const space = spaces().find((s) => {
      const slot = slotOfSpace(s);
      return slot && `${slot.repo}@${slot.track}` === name;
    });
    return space ? { space, agent: local.find((a) => a.space === space.id) ?? null } : null;
  }

  // The throttles' agents ready to come back, brought back here (a slot resumed, a held start run), each told back to
  // the hub once.
  bringThrottled() {
    for (const h of hubs().filter((h) => h.online)) {
      const th = this.throttles[machineKey(h.machine)];
      for (const r of th?.ready ?? []) {
        const k = `${machineKey(h.machine)}|${r.slot}|${r.at}`;
        if (this.brought?.has(k)) continue;
        (this.brought ??= new Set()).add(k);
        if (r.why === "held" && r.start) {
          const issue = (this.issues[machineKey(h.machine)] ?? []).find((i) => i.slug === r.start.issue);
          if (issue) act(`Couldn't start ${issue.slug}`, () => startIssue(h.machine, h.development, { ...issue, repos: r.start.repos?.length ? r.start.repos : issue.repos }, { admitted: true, on: r.start.on ?? null }));
        } else {
          const space = spaces().find((s) => slotOfSpace(s) && `${slotOfSpace(s).repo}@${slotOfSpace(s).track}` === r.slot);
          if (space && !agents().some((a) => a.space === space.id)) act(`Couldn't bring ${r.slot} back`, () => resume(space, slotOfSpace(space), h.machine));
        }
        broughtBack(h.machine, r.slot);
      }
    }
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

  // Its band: out of reach or setup notes, the worst memory level on the machines agents run on (which machine in
  // its tooltip), and a new space there, as Herdr's own machine heading has.
  hubHeading(t, h, first) {
    const problems = checksOf(h.machine)?.problems ?? [];
    const errors = problems.filter((p) => p.level === "error").length;
    const setup = !h.online ? null : errors ? "Needs setup" : problems.length ? `${problems.length} note${problems.length > 1 ? "s" : ""}` : null;
    const th = this.throttles[machineKey(h.machine)];
    const memory = h.online && THROTTLE_NOTE[th?.level];
    return hubHeader(t, h.machine, [
      memory && badge(t, memory[0], memory[1], { id: `hub-memory-${machineKey(h.machine)}`, tooltip: memoryTip(th) }),
      !h.online && words(t, "Out of reach", { fixed: true, size: "meta", tone: "blocked" }),
      setup && link(t, `hub-check-${machineKey(h.machine)}`, setup, () => openCheck(h.machine)),
      h.online && iconButton(t, `hub-new-${machineKey(h.machine)}`, "mods/workspace-chrome/plus.svg", `New space on ${machineLabel(h.machine)}`, () => run("space.new", { machine: h.machine ?? "" })),
    ], { first });
  }

  // A space in this app's Herdr that isn't one of the hub's slots (under Other): focused on a click; Take it on and Zed
  // on hover.
  otherRow(t, { s, a, repo }, labels) {
    const l = a ? labels.get(a.address) ?? {} : {};
    const hovered = this.hovered === s.id;
    const second = l[LABEL.message];
    return surface(h_flex().id(`s-${s.id}`).pl(8).pr(8).h(second ? ROW.slotTwoLines : ROW.slot).flex_none().items_center().gap(9), t, "row", { selected: s.active, hover: true })
      .on_click(() => {
        if (a) run("pane.focus", { pane: a.pane });
        else run("space.select", { id: s.id });
      })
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
      .when(hovered && Boolean(placeOf(s)), (el) => el.child(link(t, `take-${s.id}`, "Take it on", (_e, cx) => {
        cx.stop_propagation();
        openTakeOn({ space: s.id });
      })))
      .when(hovered && Boolean(placeOf(s)), (el) => el.child(link(t, `zed-${s.id}`, "Zed", (_e, cx) => {
        cx.stop_propagation();
        const cwd = s.active ? focused()?.cwd : null;
        act(`Couldn't open ${repo} in Zed`, () => openInZed(s.machine ?? null, cwd || placeOf(s)));
      })))
      .when(Boolean(s.status), (el) => el.child(agentStatus(t, s.status)));
  }

  // The console, first in the list whether or not it runs: stopped, a placeholder that starts it (its space and its
  // Claude, carrying its last conversation on); running, focused on a click and shut down from here (its Claude and
  // space closed), back to the placeholder.
  consoleRow(t) {
    const { space, agent } = consoleSpace();
    const hovered = this.hovered === "console";
    const start = () => act("Couldn't start the console", () => openConsole());
    return surface(h_flex().id("console").px(8).h(ROW.slot).flex_none().items_center().gap(9), t, "row", { selected: Boolean(space?.active), hover: true })
      .on_click(() => (agent ? run("pane.focus", { pane: agent.pane }) : start()))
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

  // A repo on a started issue whose slot isn't started yet: dim, with Start on hover.
  unstartedRow(t, h, issue, repo) {
    const id = `ns-${machineKey(h.machine)}-${issue.slug}-${repo}`;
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
        act(`Couldn't start ${repo}@${issue.slug}`, () => startIssue(h.machine, h.development, { ...issue, repos: [repo] }));
      })))
      .when(this.hovered !== id, (el) => el.child(words(t, "not started", { fixed: true, size: "tiny", tone: "dim" })));
  }

  // A slot the hub manages, as its State has it: its agent's status (the hub reads it from herdr-core on its
  // machine), its stage, its unread messages; a click focuses its agent or space when this app shows them, and opens
  // its Slot view; Resume on hover when no agent runs. Flat, as its track's only row: at the track's indent, its track
  // on the first line and its repo leading the second, the track's Plan waits, and its issue opened on a click when
  // no agent runs.
  hubSlotRow(t, { h, many, x, local, flat = null }, labels) {
    const state = hubState() ?? {};
    const id = `hs-${x.slot}`;
    const agent = state.agents?.[x.slot] ?? null;
    const unread = this.mail[machineKey(h.machine)]?.inbox?.[x.slot]?.unread ?? 0;
    const hovered = this.hovered === id;
    const stage = x.stage?.name;
    const doing = stage && !LANDING_STAGES.includes(stage) ? `${stage.replace(/_/g, " ")}${x.stage.text ? `: ${x.stage.text}` : ""}` : null;
    // Its second line: what its agent says it's doing, else the latest message its terminal shows here.
    const second = doing ?? (local?.agent ? labels.get(local.agent.address)?.[LABEL.message] ?? null : null);
    const status = agent ? agent.status : x.status === "landed" ? null : x.status === "failed" ? "failed" : "stopped";
    const resumable = !agent && (x.status === "stopped" || x.status === "failed");
    const tone = local?.space?.active || (agent && agent.status !== "idle") ? "foreground" : "muted";
    return surface(h_flex().id(id).pl(flat ? 8 : 31).pr(8).h(second || flat ? ROW.slotTwoLines : ROW.slot).flex_none().items_center().gap(9), t, "row", { selected: Boolean(local?.space?.active), hover: true })
      .on_click(() => {
        // Flat, with no agent running: its issue, to start it from there, as its track's heading would open.
        if (flat?.issue && !agent) return showIssues({ machine: h.machine, slug: x.track });
        if (local?.agent) run("pane.focus", { pane: local.agent.pane });
        else if (local?.space) run("space.select", { id: local.space.id });
        if (local) showSlot();
      })
      .on_hover((on, cx) => {
        if (on) this.hovered = id;
        else if (this.hovered === id) this.hovered = null;
        cx.notify();
      })
      .child(agent ? programIcon(t, local?.agent?.program) : div().w(16).flex_none().flex().justify_center().child(slotGlyph(t, x.status)))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).min_w(0)
          .child(words(t, flat ? x.track : x.repo, { size: "body", truncate: true, tone }))
          // Its machine, when agents run on more than one.
          .when(many && Boolean(x.machine), (el) => el.child(words(t, machineLabel(x.machine), { fixed: true, size: "tiny", tone: "dim" }))))
        .when(Boolean(flat), (el) => el.child(h_flex().gap(6).min_w(0)
          .child(words(t, x.repo, { fixed: true, size: "tiny", tone: "muted" }))
          .when(Boolean(second), (el) => el.child(words(t, second, { truncate: true, size: "tiny", tone: "dim" })))))
        .when(!flat && Boolean(second), (el) => el.child(words(t, second, { truncate: true, size: "tiny", tone: "dim" }))))
      .when(hovered && resumable, (el) => el.child(link(t, `resume-${id}`, "Resume", (_e, cx) => {
        cx.stop_propagation();
        act(`Couldn't resume ${x.slot}`, () => resume(null, { repo: x.repo, track: x.track }, h.machine));
      })))
      .when(Boolean(flat?.waits), (el) => el.child(badge(t, "Plan waits", "warning", { id: `tr-waits-${x.track}`, tooltip: "A plan waits for your approval: open it from here" })))
      .when(unread > 0, (el) => el.child(badge(t, `${unread} new`, "info", { id: `unread-${id}`, tooltip: "Messages for you: open its Slot view" })))
      .when(LANDING_STAGES.includes(stage), (el) => el.child(stageBadge(t, stage, { id: `stage-${id}` })))
      .when(Boolean(status) && !(hovered && status === "stopped"), (el) => el.child(status === "stopped" ? words(t, "stopped", { fixed: true, size: "tiny", tone: "dim" }) : status === "failed" ? badge(t, "start failed", "danger", { id: `failed-${id}`, tooltip: x.failed.why }) : agentStatus(t, status)));
  }

  // The panel's list under the hub: its slots from the hub's State (every started slot of an issue not closed, and
  // any slot whose agent runs), each track heading its slots and its repos not started yet, or a track with one of
  // those its slot's row alone; then the spaces in this app's Herdr that aren't the hub's slots, under Other.
  hubRows(t, h, first, labels) {
    const state = hubState() ?? {};
    const local = agents();
    const issueList = this.issues[machineKey(h.machine)] ?? [];
    const issues = new Map(issueList.map((i) => [i.slug, i]));
    const on = new Set(agentMachines(h).map((m) => machineKey(m)));
    const many = on.size > 1;
    const started = issueList.filter((i) => i.state !== "closed").flatMap((i) => i.slots.filter((x) => ["working", "stopped", "failed"].includes(x.status) || (x.status === "landed" && x.machine)));
    const names = new Set(started.map((x) => x.slot));
    // An agent running in a slot whose issue is closed (or gone) still shows, under its track.
    const extra = Object.keys(state.agents ?? {}).filter((n) => !names.has(n)).map((n) => {
      const [repo, track] = n.split("@");
      return { repo, slot: n, status: "working", machine: state.agents[n].machine, ...(state.slots?.[n]?.stage ? { stage: state.slots[n].stage } : {}) };
    });
    const slotList = [...started.map((x) => ({ ...x, track: x.slot.split("@")[1] })), ...extra.map((x) => ({ ...x, track: x.slot.split("@")[1] }))]
      .sort((a, b) => a.track.localeCompare(b.track) || a.repo.localeCompare(b.repo));
    const hubSlots = new Set(slotList.map((x) => x.slot));
    // This app's spaces that aren't the hub's slots, on the machines agents run on (the console has its own row).
    const own = consoleSpace().space?.id;
    const others = spaces()
      .filter((s) => s.id !== own && (on.has(machineKey(s.machine)) || machineKey(s.machine) === machineKey(h.machine)))
      .filter((s) => {
        const slot = slotOfSpace(s);
        return !slot || !hubSlots.has(`${slot.repo}@${slot.track}`);
      })
      .map((s) => ({ s, a: local.find((a) => a.space === s.id), repo: s.name }))
      .sort((x, y) => x.repo.localeCompare(y.repo));
    const rows = [this.hubHeading(t, h, first)];
    if (slotList.length === 0 && others.length === 0 && h.online) rows.push(note(t, "Nothing started. Start an issue from Issues."));
    let last;
    const unstarted = (issue) => (issue ? issue.slots.filter((y) => y.status === "not started") : []);
    slotList.forEach((x, n) => {
      const issue = issues.get(x.track);
      const waits = issue && issue.state !== "closed" && (issue.plans ?? []).some((p) => !p.approved);
      const flat = slotList.filter((y) => y.track === x.track).length + unstarted(issue).length === 1;
      if (flat) {
        rows.push(this.hubSlotRow(t, { h, many, x, local: this.localOf(x.slot, local), flat: { issue, waits } }, labels));
        last = x.track;
        return;
      }
      if (x.track !== last) {
        const landed = issue ? issue.slots.filter((y) => y.status === "landed").length : 0;
        rows.push(trackHeader(t, `tr-${machineKey(h.machine)}-${x.track}`, x.track, issue?.title, issue ? () => showIssues({ machine: h.machine, slug: x.track }) : null, [
          waits && badge(t, "Plan waits", "warning", { id: `tr-waits-${x.track}`, tooltip: "A plan waits for your approval: open the issue" }),
          !waits && issue && issue.slots.length > 1 && words(t, `${landed}/${issue.slots.length}`, { fixed: true, size: "tiny", tone: "dim" }),
        ]));
      }
      last = x.track;
      rows.push(this.hubSlotRow(t, { h, many, x, local: this.localOf(x.slot, local) }, labels));
      // After a track's last slot, its issue's repos not started yet, to start from here.
      if (issue && slotList[n + 1]?.track !== x.track)
        for (const y of unstarted(issue)) rows.push(this.unstartedRow(t, h, issue, y.repo));
    });
    if (others.length) {
      rows.push(groupLabel(t, "Other"));
      for (const x of others) rows.push(this.otherRow(t, x, labels));
    }
    return rows;
  }

  render(t) {
    const labels = new Map(terminals().map((x) => [x.address, x.labels ?? {}]));
    const rows = hubs().flatMap((h, i) => this.hubRows(t, h, i === 0, labels));
    return surface(v_flex().size_full().min_h(0), t, "chrome")
      .child(sidebarHeader(t, "Coordinator", [
        tabBarButton(t, "co-settings", "mods/coordinator/gear.svg", "Settings", false, () => openSettings()),
      ]))
      .when(hubs().length === 0, (el) => el.child(div().px(16).child(note(t, "No hub yet. In Settings, switch on a machine as a hub: Coordinator works there."))))
      .child(v_flex().id("co-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().child(this.consoleRow(t)).children(rows));
  }
}
