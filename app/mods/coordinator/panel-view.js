// The Coordinator panel in the sidebar: the console first (stopped or running, started and shut down from its
// row), the hub (a band, with its setup notes and a new space there),
// its started tracks (each heading its slots, with its issue's title), and each slot's row (its agent's icon,
// repo, latest message, stage and status; Resume on hover). Everything it shows comes from Herdr
// live, and from the hub's issues, read when the hub says they changed. A watch loop does what drawing mustn't:
// reading, keeping hubs working, and telling the user when a stage moves on.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, spaces, terminals, run, notify, focused } from "herdr";
import { LABEL } from "./shared.js";
import { lacks } from "./hub-issues.js";
import { newForUser, lastSeenTimes } from "./hub-messages.js";
import { hubState, follow } from "./hub-state.js";
import { issuesOf, inboxOf, waitingOf, throttleOf } from "./derive.js";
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
import { openConsole, shutDownConsole, consoleSpace } from "./console.js";
import { settings } from "./store.js";
import { ROW } from "./ui-scale.js";
import { words, link, iconButton, badge, surface, icon } from "./ui-controls.js";
import { hubHeader, note, stageBadge, agentStatus, programIcon, trackHeader, groupLabel, tabBarButton, sidebarHeader, slotGlyph } from "./ui.js";

const WATCH_MS = 1000;
// Hubs say when issues change (a label on their server's terminal); this look is for a hub whose server isn't running.
const KEEP_MS = 10 * 60_000;
// Landing's own stages, shown as a badge; an agent's own word goes on its row's second line.
const LANDING_STAGES = ["landing", "pr", "landed"];
// The hub's GitHub accounts and how its machines have them, read for Settings.
const GITHUB_MS = 60_000;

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
    this.resumed = {};
    this.stages = {};
    this.hovered = null;
    this.checking = new Set();
    followSettings(cx);
    follow(cx, () => this.onState());
    cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
    cx.timer.every(KEEP_MS, (cx) => this.keepAll(cx));
    this.watch(cx);
    this.keepAll(cx);
  }

  // A hub never checked (check it), a stage moved on (say so).
  watch(cx) {
    for (const h of hubs()) if (h.online && !checksOf(h.machine)) this.keep(cx, h);
    const { next, notes } = stageNotices(this.stages, this.agentStages());
    this.stages = next;
    for (const n of notes) notify(n);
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
  // when State first came), slots whose messages wait brought back, and the throttle's ready ones brought back.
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
    const mail = this.mail;
    if (this.mailSeen !== undefined)
      for (const n of newForUser(this.mailSeen, mail))
        notify({ title: `From ${n.slot}`, body: n.message.message, level: "info", action: { name: "layout.select", args: { stack: "panel-body", child: "slot" } } });
    this.mailSeen = lastSeenTimes(mail);
    this.bringBack(mail);
    this.bringThrottled();
  }

  agentStages() {
    const labels = new Map(terminals().map((x) => [x.address, x.labels ?? {}]));
    return agents().flatMap((a) => {
      const space = spaces().find((s) => s.id === a.space);
      const slot = space ? slotOfSpace(space) : null;
      return slot ? [{ address: a.address, pane: a.pane, slot: `${slot.repo}@${slot.track}`, stage: labels.get(a.address)?.[LABEL.stage] ?? null }] : [];
    });
  }

  bringBack(mail) {
    const all = agents();
    for (const [key, m] of Object.entries(mail))
      for (const [slotName, count] of Object.entries(m.waiting ?? {})) {
        // Kept on the hub (key), for a slot on whichever machine it runs on.
        const space = spaces().find((s) => slotOfSpace(s) && `${slotOfSpace(s).repo}@${slotOfSpace(s).track}` === slotName);
        if ((space && all.some((a) => a.space === space.id)) || this.resumed[`${key}|${slotName}`] === count) continue;
        if (space) {
          this.resumed[`${key}|${slotName}`] = count;
          act(`Couldn't bring ${slotName} back`, () => resume(space, slotOfSpace(space), hubs().find((h) => machineKey(h.machine) === key)?.machine ?? null));
          continue;
        }
        // Not started yet: a slot on one of the hub's issues (a lead brought its repo on), started to read it.
        const [repo, track] = slotName.split("@");
        const issue = (this.issues[key] ?? []).find((i) => i.slug === track && i.repos.includes(repo) && i.state !== "closed");
        const hub = hubs().find((h) => machineKey(h.machine) === key);
        if (!issue || !hub) continue;
        this.resumed[`${key}|${slotName}`] = count;
        act(`Couldn't start ${slotName}`, () => startIssue(hub.machine, hub.development, { ...issue, repos: [repo] }));
      }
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

  keepAll(cx) {
    for (const h of hubs().filter((h) => h.online)) this.keep(cx, h);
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

  slotRow(t, { s, h, many, slot, a, repo }, labels) {
    const l = a ? labels.get(a.address) ?? {} : {};
    // Messages live on the hub, whatever machine the slot is on.
    const unread = slot ? this.mail[machineKey(h.machine)]?.inbox?.[`${slot.repo}@${slot.track}`]?.unread ?? 0 : 0;
    const hovered = this.hovered === s.id;
    // Its second line: what its agent says it's doing, else the latest message.
    const stage = l[LABEL.stage];
    const doing = stage && !LANDING_STAGES.includes(stage) ? `${stage.replace(/_/g, " ")}${l[LABEL.stageText] ? `: ${l[LABEL.stageText]}` : ""}` : null;
    const second = doing ?? l[LABEL.message];
    return surface(h_flex().id(`s-${s.id}`).pl(slot ? 31 : 8).pr(8).h(second ? ROW.slotTwoLines : ROW.slot).flex_none().items_center().gap(9), t, "row", { selected: s.active, hover: true })
      .on_click(() => {
        if (a) run("pane.focus", { pane: a.pane });
        else run("space.select", { id: s.id });
        // A slot opens its own view, as a track opens its issue.
        if (slot) showSlot();
      })
      .on_hover((on, cx) => {
        if (on) this.hovered = s.id;
        else if (this.hovered === s.id) this.hovered = null;
        cx.notify();
      })
      .child(programIcon(t, a?.program))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).min_w(0)
          .child(words(t, repo, { size: "body", truncate: true, tone: s.active || (s.status && s.status !== "idle") ? "foreground" : "muted" }))
          // Its machine, when agents run on more than one.
          .when(many && Boolean(slot), (el) => el.child(words(t, machineLabel(s.machine), { fixed: true, size: "tiny", tone: "dim" }))))
        .when(Boolean(second), (el) => el.child(words(t, second, { truncate: true, size: "tiny", tone: "dim" }))))
      .when(hovered && Boolean(slot) && !a, (el) => el.child(link(t, `resume-${s.id}`, "Resume", (_e, cx) => {
        cx.stop_propagation();
        act(`Couldn't resume ${repo}`, () => resume(s, slot, h.machine));
      })))
      // A space that isn't a slot is taken on as one from here: its dialog says whether it can be, and why not.
      .when(hovered && !slot && Boolean(placeOf(s)), (el) => el.child(link(t, `take-${s.id}`, "Take it on", (_e, cx) => {
        cx.stop_propagation();
        openTakeOn({ space: s.id });
      })))
      // A space that isn't a slot opens in Zed from here; a slot's Zed and Remove are in its Slot view, away from clicks
      // meant for the row.
      .when(hovered && !slot && Boolean(placeOf(s)), (el) => el.child(link(t, `zed-${s.id}`, "Zed", (_e, cx) => {
        cx.stop_propagation();
        const cwd = s.active ? focused()?.cwd : null;
        act(`Couldn't open ${repo} in Zed`, () => openInZed(s.machine ?? null, cwd || placeOf(s)));
      })))
      .when(unread > 0, (el) => el.child(badge(t, `${unread} new`, "info", { id: `unread-${s.id}`, tooltip: "Messages for you: open its Slot view" })))
      .when(LANDING_STAGES.includes(stage), (el) => el.child(stageBadge(t, stage, { id: `stage-${s.id}` })))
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

  // A hub's spaces as the panel lists them: its started tracks, each with its slots, then the rest.
  hubRows(t, h, first, labels) {
    const all = agents();
    const issues = new Map((this.issues[machineKey(h.machine)] ?? []).map((i) => [i.slug, i]));
    // Every slot on the machines agents run on, wherever it is; other spaces on those machines under Other.
    const on = new Set(agentMachines(h).map((m) => machineKey(m)));
    const many = on.size > 1;
    // The console has its own row, first.
    const own = consoleSpace().space?.id;
    const list = spaces()
      .filter((s) => s.id !== own && (on.has(machineKey(s.machine)) || machineKey(s.machine) === machineKey(h.machine)))
      .map((s) => {
        const slot = slotOfSpace(s);
        return { s, h, many, slot, a: all.find((a) => a.space === s.id), track: slot?.track ?? null, repo: slot?.repo ?? s.name };
      })
      .sort((x, y) => (x.track === null) - (y.track === null) || (x.track ?? "").localeCompare(y.track ?? "") || x.repo.localeCompare(y.repo));
    const rows = [this.hubHeading(t, h, first)];
    if (list.length === 0 && h.online) rows.push(note(t, "Nothing started. Start an issue from Issues."));
    let last;
    for (const x of list) {
      if (x.track !== last) {
        const issue = x.track && issues.get(x.track);
        if (x.track === null) rows.push(groupLabel(t, "Other"));
        else {
          const waits = issue && issue.state !== "closed" && (issue.plans ?? []).some((p) => !p.approved);
          const landed = issue ? issue.slots.filter((y) => y.status === "landed").length : 0;
          rows.push(trackHeader(t, `tr-${machineKey(h.machine)}-${x.track}`, x.track, issue?.title, issue ? () => showIssues({ machine: h.machine, slug: x.track }) : null, [
            waits && badge(t, "Plan waits", "warning", { id: `tr-waits-${x.track}`, tooltip: "A plan waits for your approval: open the issue" }),
            !waits && issue && issue.slots.length > 1 && words(t, `${landed}/${issue.slots.length}`, { fixed: true, size: "tiny", tone: "dim" }),
          ]));
        }
      }
      last = x.track;
      rows.push(this.slotRow(t, x, labels));
      // After a track's last space, its issue's repos not started yet, to start from here.
      const next = list[list.indexOf(x) + 1];
      const issue = x.track && issues.get(x.track);
      if (issue && next?.track !== x.track)
        for (const y of issue.slots.filter((y) => y.status === "not started" && !list.some((z) => z.track === x.track && z.repo === y.repo)))
          rows.push(this.unstartedRow(t, h, issue, y.repo));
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
