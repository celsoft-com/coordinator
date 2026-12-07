// Slot: the sidebar's selected slot (`slots.js` `selected`), in the side panel beside Files and Changes: its
// group, the issue it works on, its branch, repo, machine, agent and stage; its messages (the user's marked seen while it shows) with a box to
// message its agent; the user's own task list for it; its landing; and the properties and badges anyone set on it.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { focused, agents, terminals } from "herdr";
import { LABEL, sender, ordinal, slotGroupOf } from "./shared/shared.js";
import { machineLabel, openLink } from "./machine.js";
import { placeOf, adopt, resume, selected } from "./slots.js";
import { hubState, follow } from "./hub-state.js";
import { slotRecordOf, messagesOf, issueOf, inboxOf, actionsOf, approvalOf, queueOf } from "./shared/derive.js";
import { openClose } from "./close-dialog.js";
import { openGroup } from "./group-dialog.js";
import { openMoveGroup } from "./move-group-dialog.js";
import { slotButtons } from "./features.js";
import { openInZed } from "./zed.js";
import { briefed } from "./install.js";
import { sendToSlot, markSeen } from "./hub-messages.js";
import { addTask, changeTask, removeTask, moveTask } from "./hub-tasks.js";
import { approvePlan, approveLanding, updatePr, openDoc } from "./hub-issues.js";
import { SecretsEditor } from "./secrets-view.js";
import { words, icon, button, link, badge, inputField } from "./ui-controls.js";
import { panelFrame, note, failure, stageBadge, agentStatus, panelSection, panelRow, slotGlyph, fileGlyph, callout, composer, messageRow, taskRow, iconAction } from "./ui.js";
import { post } from "./notices.js";
import { openIssue } from "./feature-issue.js";
import { reportError } from "./errors.js";

const WATCH_MS = 500;
const time = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const LANDING = { landing: ["Landing", "info"], pr: ["PR open", "info"], landed: ["Landed", "success"], closed: ["PR closed", "neutral"], waiting: ["Waiting", "warning"], rebase: ["Your turn: rebase", "warning"], lost: ["Turn lost", "neutral"] };


export class SlotView {
  constructor(_view, cx) {
    this.key = null;
    this.error = null;
    this.sending = false;
    this.draft = InputState.new({ placeholder: "Message its agent" });
    this.draft.on("submit", (_e, cx) => this.send(cx));
    this.draft.on("change", (_e, cx) => cx.notify());
    this.focusedDraft = false;
    this.secrets = new SecretsEditor("slot-secrets");
    this.draft.on("focus", (_e, cx) => { this.focusedDraft = true; cx.notify(); });
    this.draft.on("blur", (_e, cx) => { this.focusedDraft = false; cx.notify(); });
    // The task list's box adding a task, and the one box editing a task in place (`editing`: its slot and id).
    this.newTask = InputState.new({ placeholder: "Add a task" });
    this.newTask.on("submit", (_e, cx) => this.addTask(cx));
    this.newTask.on("change", (_e, cx) => cx.notify());
    this.newTask.on("focus", (_e, cx) => { this.focusedTask = true; cx.notify(); });
    this.newTask.on("blur", (_e, cx) => { this.focusedTask = false; cx.notify(); });
    this.editing = null;
    this.editTask = InputState.new({});
    this.editTask.on("submit", (_e, cx) => this.saveTask(cx));
    this.editTask.on("focus", (_e, cx) => { this.focusedEdit = true; cx.notify(); });
    this.editTask.on("blur", (_e, cx) => { this.focusedEdit = false; this.saveTask(cx); });
    follow(cx, () => this.watch(cx));
    cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
    this.watch(cx);
  }

  // What the hub's State says of the focused slot (this copy's own, kept current from the hub's Events): its record,
  // its last messages and its issue; null before this copy has State.
  get record() {
    const c = this.current();
    return c && hubState() ? slotRecordOf(hubState(), c.name) : null;
  }
  get messages() {
    const c = this.current();
    return c && hubState() ? messagesOf(hubState(), { slot: c.name, limit: 30 }) : null;
  }
  get issue() {
    const c = this.current();
    const slug = c && hubState() ? hubState().slots?.[c.name]?.issue : null;
    return slug ? issueOf(hubState(), slug) : null;
  }

  // The sidebar's selected slot: { space, slot, name } (space null when this app has none for it), or null.
  current() {
    return selected();
  }

  // When focus moves to another slot: its error cleared, its secrets read; and its messages to the user marked
  // seen whenever any are unread.
  watch(cx) {
    const c = this.current();
    const unread = c && hubState() ? inboxOf(hubState())[c.name]?.unread ?? 0 : 0;
    // Asked once for what's unread now (State brings the answer), never again for the same.
    const marking = c && unread ? `${c.name}|${hubState().seq}` : null;
    if (marking && marking !== this.marked) {
      this.marked = marking;
      markSeen(c.name).catch(() => null);
    }
    const key = c?.name ?? null;
    if (key === this.key) return;
    this.key = key;
    // An error is about the slot it happened on.
    if (c?.name !== this.errorOn) this.error = null;
    this.errorOn = c?.name ?? null;
    this.editing = null;
    if (!c) return cx.notify();
    // Its secrets read once per slot, so values being typed aren't cleared by a message arriving.
    if (this.secrets.target !== c.name) this.secrets.load(cx, c.name);
    cx.notify();
  }

  // The plans its agent made on its issue (they're the issue's, made by this slot): Open, and Approve while one waits.
  plans(t, c) {
    const slug = this.issue?.id;
    const mine = (this.issue?.plans ?? []).filter((p) => p.by === c.name);
    const open = (p) => (p.doc ? () => openDoc(slug, p.target).catch((e) => this.fail(e)) : () => openLink(p.target));
    const approve = (p) => (cx) => {
      if (this.approving) return;
      this.approving = p.name;
      cx.notify();
      cx.spawn(async (cx) => {
        await approvePlan(slug, p.name).catch((e) => this.fail(e));
        this.approving = null;
        cx.notify();
      });
    };
    const live = this.issue?.state !== "closed";
    return {
      waiting: live ? mine.filter((p) => !p.approved).map((p, n) => callout(t, `slot-plan-waits-${n}`, `A plan waits for your approval: ${p.name}. Open it to read it; Approve lets the agent build it.`, [
        button(t, `slot-plan-open-${n}`, "Open", open(p)),
        button(t, `slot-plan-approve-${n}`, this.approving === p.name ? "Approving…" : "Approve", approve(p), { kind: "primary" }),
      ])) : [],
      rows: mine.map((p, n) => panelRow(t, `slot-plan-${n}`, {
        glyph: fileGlyph(t),
        name: p.name,
        detail: "plan",
        right: badge(t, approvalOf(p) ?? "Waiting for you", p.approved ? "success" : "warning"),
        onClick: open(p),
      })),
    };
  }

  // The user's own tasks for the slot, from its record: each with its number, text and trash (a task done is removed).
  tasks(t, c) {
    const items = this.record?.tasks?.items ?? [];
    return items.map((x) => {
      const editing = this.editing?.slot === c.name && this.editing.id === x.id;
      return taskRow(t, `slot-task-${x.id}`, {
        number: `T${x.id}`,
        text: x.text,
        editing: editing ? this.editTask : null,
        focused: this.focusedEdit,
        onEdit: (cx) => this.editStart(cx, c, x),
        onCancel: (cx) => { this.editing = null; cx.notify(); },
        onRemove: (cx) => this.taskAction(cx, () => removeTask(c.name, x.id)),
        dropping: Boolean(this.dragging) && this.dragging !== x.id && this.over === x.id,
        onPress: () => { this.dragging = x.id; this.over = null; },
        onOver: (cx) => this.dragOver(x.id, cx),
        onDrop: (cx) => this.drop(cx, c, x.id),
      });
    });
  }

  // A task dragged onto another, as a group's heading is in the panel: pressed, the one it's over marked, and released
  // there, it takes that one's place; released anywhere else, nothing.
  dragOver(id, cx) {
    if (!this.dragging || this.over === id) return;
    this.over = id;
    cx.notify();
  }

  drop(cx, c, id) {
    const from = this.dragging;
    this.release(cx);
    if (from && from !== id) this.taskAction(cx, () => moveTask(c.name, from, id));
  }

  release(cx) {
    if (!this.dragging) return;
    this.dragging = null;
    this.over = null;
    cx.notify();
  }

  // A change to the task list asked of the hub; what it did comes back as State's Events.
  taskAction(cx, ask) {
    this.error = null;
    cx.spawn(async (cx) => {
      await ask().catch((e) => this.fail(e));
      cx.notify();
    });
  }

  addTask(cx) {
    const c = this.current();
    const text = this.newTask.value().trim();
    if (!c || !text) return;
    this.newTask.set_value("");
    cx.notify();
    this.taskAction(cx, () => addTask(c.name, text));
  }

  // A task's text edited in place: its box holding its text, with the keyboard.
  editStart(cx, c, task) {
    this.editing = { slot: c.name, id: task.id, text: task.text };
    this.editTask.set_value(task.text);
    this.editTask.focus();
    cx.notify();
  }

  // The edit kept (Enter, or leaving the box): empty or unchanged text keeps what it had.
  saveTask(cx) {
    const e = this.editing;
    if (!e) return;
    this.editing = null;
    const text = this.editTask.value().trim();
    cx.notify();
    if (text && text !== e.text) this.taskAction(cx, () => changeTask(e.slot, e.id, text));
  }

  actionsRow(t, c) {
    const actions = hubState() ? actionsOf(hubState(), [c.slot.repo]) : [];
    if (!actions.length) return null;
    return h_flex().pt(8).gap(6).items_center().flex_wrap()
      .children(actions.map((x, n) => button(t, `slot-action-${n}`, this.acting === x.label ? `${x.label}…` : x.label, (cx) => this.runAction(cx, c, x))));
  }

  // An action's task told to the slot's agent; with none running, kept for it, and the hub starts its agent (as for
  // any message kept for a slot), opening with it.
  runAction(cx, c, action) {
    if (this.acting) return;
    this.acting = action.label;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await sendToSlot(c.name, `${action.label}: ${action.task}`);
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("slot view", e);
      }
      this.acting = null;
      cx.notify();
    });
  }

  fail(e) {
    this.error = String(e?.message ?? e);
    reportError("slot view", e);
  }

  // Its agent started again on its machine, by the hub.
  resume(cx, c) {
    if (this.resuming) return;
    this.resuming = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await resume(null, c.slot);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.resuming = false;
      cx.notify();
    });
  }

  // Its agent restarted, or a hand-started Claude taken on: its conversation carries on in a new tab as the slot's
  // agent, on the latest code, with the bus and its profiles.
  adopt(cx, c, a, done = "taken on") {
    if (this.adopting) return;
    this.adopting = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await adopt(c.space, c.slot, a);
        post({ title: `${c.name} ${done}`, body: "Its conversation carries on as the slot's agent, with the bus and its profiles.", level: "info" });
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("slot view", e);
      }
      this.adopting = false;
      cx.notify();
    });
  }

  send(cx) {
    const c = this.current();
    const message = this.draft.value().trim();
    if (!c || !message) return;
    this.tell(cx, c, message, () => this.draft.set_value(""));
  }

  // The user's words to the slot's agent: typed in, or kept for its next agent, which the hub starts with them.
  tell(cx, c, message, sent = () => null) {
    if (this.sending) return;
    this.sending = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const m = await sendToSlot(c.name, message);
        sent();
        if (m.state === "queued")
          post(m.wake?.how
            ? { title: `${m.wake.how === "resume" ? "Resuming" : "Starting"} ${c.name}`, body: `It had no agent running: the hub is ${m.wake.how === "resume" ? "resuming" : "starting"} it on ${m.wake.on}, and its agent opens with your message; you're told if it fails to start.`, level: "info" }
            : { title: `Kept for ${c.name}`, body: `It has no agent running: kept for its next one${m.wake?.why ? `; ${m.wake.why}` : ""}.`, level: "info" });
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("slot view", e);
      }
      this.sending = false;
      cx.notify();
    });
  }

  // The Tasks header's buttons: the agent told to work its top task, or all of them in order.
  tasksButtons(t, c) {
    const items = this.record?.tasks?.items ?? [];
    if (!items.length) return null;
    const top = items[0];
    return h_flex().gap(6).items_center()
      .child(button(t, "slot-tasks-next", "Work next", (cx) => this.tell(cx, c, `Work on your next task, T${top.id}: ${top.text}. Remove it from your task list once it's done.`), { kind: "quiet", disabled: this.sending, tooltip: `Tell its agent to work T${top.id}` }))
      .child(button(t, "slot-tasks-all", "Work all", (cx) => this.tell(cx, c, `Work through every task in your task list, top to bottom, starting with T${top.id}: ${top.text}. Remove each once it's done, and carry on until the list is empty.`), { kind: "quiet", disabled: this.sending, tooltip: "Tell its agent to work through every task" }));
  }

  messageRow(t, m, mine) {
    const out = m.from?.slot === mine;
    const who = out ? `To ${m.to === "user" ? "you" : m.to}` : `From ${sender(m.from) === "the user" ? "you" : sender(m.from)}`;
    return messageRow(t, who + (m.about ? ` · about ${m.about}` : ""), time(m.at), m.message, {
      strong: m.to === "user",
      extra: m.state === "queued" ? badge(t, "Waiting", "warning", { tooltip: "Kept for its next agent" }) : m.state === "held" ? badge(t, "Held", "warning", { tooltip: "Its agent takes it once the prompt it's on closes" }) : null,
    });
  }

  // Its agent asked to land (its Landing Ask): what it would land, and Land, which has the hub land that commit.
  landAsk(t, c) {
    const a = this.record?.ask;
    if (!a || this.issue?.state === "closed") return null;
    const land = (cx) => {
      if (this.landing_) return;
      this.landing_ = true;
      cx.notify();
      cx.spawn(async (cx) => {
        await approveLanding(c.name).catch((e) => this.fail(e));
        this.landing_ = false;
        cx.notify();
      });
    };
    return callout(t, "slot-land-ask", `Its work waits for your word to land${a.more ? " (a piece of the work)" : ""}: ${String(a.summary).replace(/\.?$/, ".")} Land lands it as its repo's settings say, at ${String(a.commit).slice(0, 7)}.`, [
      button(t, "slot-land", this.landing_ ? "Landing…" : "Land", land, { kind: "primary" }),
    ]);
  }

  // Its landing: how it went, where it stands in its repo's Landing Queue, or its PR behind its base.
  landing(t, c) {
    const l = this.record?.landing;
    if (!l) return null;
    const q = queueOf(hubState(), c.name);
    const behind = hubState()?.landings?.[c.name]?.behind ? hubState().landings[c.name].base : null;
    const [label, tone] = q?.place ? [`Waiting ${ordinal(q.place)}`, "warning"] : q?.step === "rebase" ? LANDING.rebase : behind ? [`Behind ${behind}`, "warning"] : LANDING[l.state] ?? [l.state, "neutral"];
    const target = l.url ?? null;
    return panelRow(t, "slot-landing-link", {
      glyph: slotGlyph(t, l.state === "landed" ? "landed" : "working"),
      name: target ? target.replace(/^https:\/\/github\.com\//, "") : l.commit ?? l.note ?? "",
      detail: [q?.behind ? `behind ${q.behind}` : null, l.more ? "a piece of the work" : null, time(l.at)].filter(Boolean).join(" · "),
      right: badge(t, label, tone),
      onClick: target ? () => openLink(target) : null,
    });
  }

  // Its landing PR is behind its base: why that matters, and Update PR, which brings it up to date on GitHub's side.
  prBehind(t, c) {
    const l = hubState()?.landings?.[c.name];
    if (!l?.behind) return null;
    const update = (cx) => {
      if (this.updating) return;
      this.updating = true;
      cx.notify();
      cx.spawn(async (cx) => {
        const r = await updatePr(c.name).catch((e) => this.fail(e));
        if (r?.conflict) post({ title: `${c.name}'s PR conflicts with ${l.base}`, body: "Its agent is asked to rebase it; it will need review again.", level: "warning" });
        this.updating = false;
        cx.notify();
      });
    };
    return callout(t, "slot-pr-behind", `Other work has landed on ${l.base} since this PR was last updated. GitHub needs it up to date before it can merge.`, [
      button(t, "slot-update-pr", this.updating ? "Updating…" : "Update PR", update, {
        tooltip: `Brings this PR up to date with ${l.base} on GitHub. A clean update usually keeps its approval. If it conflicts, its agent rebases it and the PR needs review again.`,
      }),
    ]);
  }

  render(t) {
    const c = this.current();
    if (!c) return panelFrame(t, "slot", "Slot", v_flex().p(14).child(note(t, "Select a slot in the sidebar to see it here.")));
    const a = c.space ? agents().find((x) => x.space === c.space.id) : null;
    const term = a ? terminals().find((x) => x.address === a.address) : null;
    const labels = term?.labels ?? {};
    const stage = labels[LABEL.stage];
    // Its agent as the hub has it (read from herdr-core on its machine), not this app's own Herdr.
    const running = hubState()?.agents?.[c.name] ?? null;
    // A Claude in its space the hub doesn't count as its agent: messages to the slot wait, and nothing is typed in.
    const uncounted = Boolean(a) && !running;
    const agentState = uncounted ? "Not the hub's" : !running ? "No agent" :{ working: "Working", blocked: "Needs you", done: "Done", idle: "Idle" }[running.status] ?? running.status;
    const r = this.record ?? { properties: [], badges: [] };
    // Started, with no agent running: Resume starts one on its machine. The Error Watcher's slot is the hub's, never
    // closed from here.
    const resumable = !running && !a && Boolean(r.machine);
    const watcher = hubState()?.errorWatch?.slot === c.name;
    const landing = this.landing(t, c);
    const behind = this.prBehind(t, c);
    const plans = this.plans(t, c);
    const ask = this.landAsk(t, c);
    const issue = this.issue;
    const toIssue = () => openIssue({ repo: c.slot.repo, slug: issue?.slug });
    // The group it works in: the one the user moved it to, else its own (the default group for a loose one).
    const gid = slotGroupOf(hubState(), c.name);
    const body = v_flex().id("slot-body").flex_1().min_h(0).overflow_y_scrollbar().px(12).pt(10).pb(12)
      // Its group (opening it), its branch and machine; then the title of the issue it works on, opening its details.
      .child(h_flex().gap(6).items_center()
        .child(icon(t, "mods/coordinator/group.svg", { tone: hubState()?.groups?.[gid]?.color ?? "dim" }))
        .child(link(t, "slot-group", hubState()?.groups?.[gid]?.name ?? gid, () => openGroup(gid), { tone: "dim", tooltip: "Open its group" }))
        .child(words(t, [r.branch, machineLabel(c.space?.machine ?? r.machine)].filter(Boolean).map((x) => `· ${x}`).join(" "), { grow: true, truncate: true, size: "meta", tone: "dim" })))
      .when(Boolean(issue?.title), (el) => el.child(link(t, "slot-issue-title", issue?.title ?? "", toIssue, { size: "small", truncate: true, tooltip: "Open its issue" })))
      // Its buttons, icons named by their tooltips: Resume (an agent started on its machine), Restart its agent (its
      // conversation carried on as the slot's agent, on the latest code, bus and profiles), Zed on its machine (where its
      // focused terminal is, else its worktree), Move to group (the groups to move it into), and Close (the Close
      // Prompt), each where it applies.
      .child(h_flex().pt(8).gap(6).items_center()
        .when(resumable, (el) => el.child(iconAction(t, "slot-resume", "mods/coordinator/resume.svg", this.resuming ? "Resuming…" : "Resume", (cx) => this.resume(cx, c), { kind: "primary" })))
        .when(Boolean(a), (el) => el.child(iconAction(t, "slot-restart", "mods/coordinator/restart.svg", this.adopting ? "Restarting…" : "Restart", (cx) => this.adopt(cx, c, a, "restarted"))))
        .when(Boolean(c.space && placeOf(c.space)), (el) => el.child(iconAction(t, "slot-zed", "mods/coordinator/code.svg", "Open in Zed", () => {
          const cwd = c.space.active ? focused()?.cwd : null;
          openInZed(c.space.machine ?? null, cwd || placeOf(c.space)).catch((e) => post({ title: `Couldn't open ${c.name} in Zed`, body: String(e?.message ?? e), level: "error" }));
        })))
        .when(!watcher, (el) => el.child(iconAction(t, "slot-move-group", "mods/coordinator/take.svg", "Move to group", () => openMoveGroup(c.name))))
        .when(Boolean(c.space) && !watcher, (el) => el.child(iconAction(t, "slot-close", "mods/workspace-chrome/x.svg", "Close", () => openClose({ space: c.space.id }))))
        // What the features plugged into the mod add (features.js).
        .children(slotButtons(t, { name: c.name, repo: c.slot.repo, group: c.slot.group })))
      // Its actions (from the profiles on for its repo), each telling its agent the action's task.
      .when(Boolean(this.actionsRow(t, c)), (el) => el.child(this.actionsRow(t, c)))
      // What its agent is at: the stage it named, and what it said it's doing; then the slot's badges.
      .when(Boolean(stage) || r.badges.length > 0, (el) => el.child(h_flex().pt(8).gap(6).flex_wrap().items_center()
        .when(Boolean(stage), (el) => el.child(stageBadge(t, stage ?? "")))
        .when(Boolean(labels[LABEL.stageText]), (el) => el.child(words(t, labels[LABEL.stageText] ?? "", { size: "small", tone: "muted" })))
        .children(r.badges.map((b) => badge(t, b.label, b.tone)))))
      // Its last start ended before Claude came up (the hub's record), until the next start.
      .when(!running && Boolean(r.failed), (el) => el.child(callout(t, "slot-failed", `Its last start on ${machineLabel(r.failed?.machine)} failed: ${r.failed?.why}`)))
      // A Claude started here by hand (Herdr's + menu) works as the slot's agent, but knows nothing of Coordinator until told.
      .when(uncounted, (el) => el.child(callout(t, "slot-uncounted", "Claude runs in this space, but the hub doesn't count it as this slot's agent, so messages to it wait for its next agent and nothing is typed in. Taking it on restarts it as the slot's agent, carrying on its conversation.", [
        button(t, "slot-adopt", this.adopting ? "Taking it on…" : "Take it on", (cx) => this.adopt(cx, c, a), { kind: "primary" }),
      ])))
      .when(Boolean(a) && !uncounted && !briefed(term), (el) => el.child(callout(t, "slot-adopted", "Its agent was started outside Coordinator, so it has no bus, profiles' skills or setup. Taking it on restarts it as the slot's agent, carrying on its conversation.", [
        button(t, "slot-adopt", this.adopting ? "Taking it on…" : "Take it on", (cx) => this.adopt(cx, c, a), { kind: "primary" }),
      ])))
      .children(plans.waiting)
      .when(Boolean(ask), (el) => el.child(ask))
      .child(panelSection(t, "Tasks", this.tasksButtons(t, c)))
      .child(v_flex().id("slot-tasks").w_full().on_mouse_up("left", (_e, cx) => this.release(cx)).children(this.tasks(t, c)))
      .child(h_flex().pt(4).child(inputField(t, "slot-task-new", this.newTask, { focused: this.focusedTask })))
      .when(plans.rows.length > 0, (el) => el.child(panelSection(t, "Plans")).children(plans.rows))
      .when(Boolean(landing), (el) => el.child(panelSection(t, "Landing")).child(landing))
      .when(Boolean(behind), (el) => el.child(behind))
      .when(r.properties.length > 0, (el) => el.child(panelSection(t, "Properties"))
        .children(r.properties.map((p) => panelRow(t, `slot-prop-${p.name}`, { name: p.name, detail: p.value, onClick: p.link ? () => openLink(p.link) : null }))))
      .child(panelSection(t, "Messages"))
      .children(this.messages === null ? [note(t, "Reading messages…")] : this.messages.length ? this.messages.map((m) => this.messageRow(t, m, c.name)) : [note(t, a ? "None yet. Yours are typed into its agent." : "None yet. Yours are kept for its next agent, which starts to read them.")])
      .child(panelSection(t, "Secrets", link(t, "slot-secrets-toggle", this.showSecrets ? "Hide" : "Show", (_e, cx) => { this.showSecrets = !this.showSecrets; cx.notify(); })))
      .when(Boolean(this.showSecrets), (el) => el.child(this.secrets.render(t, { heading: false })))
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)));
    return panelFrame(t, "slot", c.name, v_flex().flex_1().min_h(0)
      .child(body)
      .child(composer(t, "slot-send", this.draft, this.focusedDraft, this.sending ? "Sending…" : "Send", (cx) => this.send(cx), { enabled: Boolean(this.draft.value().trim()) })), {
      right: h_flex().gap(6).items_center()
        .when(Boolean(a), (el) => el.child(agentStatus(t, a?.status)))
        .child(words(t, agentState, { size: "meta", tone: a ? "muted" : "dim" })),
    });
  }
}
