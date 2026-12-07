// An issue's details, in a popup opened from wherever an issue is named (a repo's issues, a slot's issue, a group,
// the panel, a notice): what waits on the user (a plan to approve, a follower ask, what blocks it), Start and the
// repos' actions, its slots in its group, its description, documents, links, what it waits on and its comments, with
// Edit, Close or Reopen and its place among the open ones in its header. Opened with { repo, slug }: the repo it was
// named from (an issue's first repo when it has several), since a slug is its repo's alone.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { openOverlay, closeOverlay, props, run } from "herdr";
import { hub as chosenHub } from "./store.js";
import { machineLabel, openLink } from "./machine.js";
import { startIssue, herdrNow, agentMachines, presetMachine, offSync } from "./slots.js";
import { hubState, hubStatus, follow } from "./hub-state.js";
import { issueOf, docsOf, actionsOf, approvalOf, groupOf, shownGroupOf } from "./shared/derive.js";
import { setLead, answerFollower } from "./hub-groups.js";
import { openGroup } from "./group-dialog.js";
import { openIssueDialog } from "./issue-dialog.js";
import { reopenIssue, approvePlan, setLeash, openDoc, addLink, removeLink, addComment, editComment, removeComment, blockOn, unblockOn, moveIssue } from "./hub-issues.js";
import { runAction } from "./hub-profiles.js";
import { openClose } from "./close-dialog.js";
import { words, icon, iconButton, button, link, field, segmented, badge } from "./ui-controls.js";
import { PRIORITIES } from "./shared/shared.js";
import { dialogFrame, dialogHeader, note, warning, failure, panelSection, panelRow, slotGlyph, fileGlyph, callout, composer, messageRow } from "./ui.js";
import { post } from "./notices.js";
import { reportError } from "./errors.js";

const MOVES = [["top", "Move to the top of its priority"], ["up", "Move up"], ["down", "Move down"]];

// The issue `slug` of `repo`, as State has it, or null.
export const shownIssue = (state, _repo, slug) => (state ? issueOf(state, slug) : null);

// What opens the popup, for openOverlay (a notice's action carries it too).
export const issueOverlay = ({ repo, slug }) => ({ mod: "coordinator", kind: "dialog", width: 640, height: 0.85, props: { dialog: "issue-show", repo, slug } });
export const openIssue = (at) => openOverlay(issueOverlay(at));
// An issue opened from where it was listed: under one of its repos, else its first (read from State when the list
// didn't carry them).
export const openIssueOf = (i, repo = null) => openIssue({ repo: repo ?? (i.repos ?? shownIssue(hubState(), null, i.slug)?.repos)?.[0] ?? null, slug: i.slug });

class IssuePopup {
  constructor(_view, cx) {
    follow(cx);
    const p = props() ?? {};
    this.repo = p.repo ?? null;
    this.slug = p.slug ?? null;
    this.error = null;
    this.busy = null;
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
    this.waitInput = input("wait", "Another issue's name", (cx) => this.waitOn(cx));
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  get issue() {
    return chosenHub() ? shownIssue(hubState(), this.repo, this.slug) : null;
  }

  // The documents of the issue, from State.
  get docs() {
    const i = this.issue;
    return i ? docsOf(hubState(), i.slug) : [];
  }

  close() {
    closeOverlay(props().overlay);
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
        reportError("issue popup", e);
      }
      this.busy = null;
      cx.notify();
    });
  }

  comment(cx) {
    const i = this.issue;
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
    const i = this.issue;
    const words = this.editInput.value().trim();
    const at = this.editing;
    if (!i || !at || !words) return;
    this.act(cx, "comment-edit", async () => {
      await editComment(i.slug, at, words);
      this.editing = null;
    });
  }

  addLink(cx) {
    const i = this.issue;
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
    const i = this.issue;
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
    const local = herdrNow().slots.get(`${repo}@${i.group}`);
    if (!local) return false;
    if (local.agent) run("pane.focus", { pane: local.agent.pane });
    else run("space.select", { id: local.space.id });
    return true;
  }

  // The slots to start: those never started on the machine picked, each stopped one on its own machine.
  async start(i, hub) {
    const development = hub?.development ?? "~/Development";
    const fresh = i.slots.filter((x) => x.status === "not started").map((x) => x.repo);
    const said = [];
    // No group has taken it on: Edit picks one, and starts it there.
    if (!i.group) {
      openIssueDialog({ slug: i.slug });
      return null;
    }
    if (fresh.length) said.push(await startIssue(development, { ...i, repos: fresh }, { on: this.on ?? presetMachine(hub, fresh) }));
    for (const x of i.slots.filter((x) => x.status === "stopped" || x.status === "failed")) said.push(await startIssue(development, { ...i, repos: [x.repo] }, { on: x.machine }));
    return said.join(", ");
  }

  // Each slot's status is the hub's (derive.js, from its State): stopped when started with no agent running.
  detail(t, i) {
    const hub = chosenHub();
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
    const open = (name, version) => (cx) => this.act(cx, "open", () => openDoc(i.slug, name, version));
    const openPlan = (p) => (p.doc ? open(p.target) : () => openLink(p.target));
    const when = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const meta = [i.slug, i.type ?? "task", PRIORITIES[i.priority], i.slots.length ? `${landed} of ${i.slots.length} landed` : null].filter(Boolean).join(" · ");
    const leash = i.leash ?? "gated";
    // Its group as the panel shows it: the default group for a loose one.
    const group = i.group && hubState() ? groupOf(hubState(), shownGroupOf(hubState(), i.group)) : null;

    const body = v_flex().id("iv-detail").flex_1().min_h(0).overflow_y_scrollbar().pt(6).pb(12)
      .child(words(t, meta, { size: "meta", tone: "dim" }))
      // What waits on the user comes first: a plan to approve, then what blocks the issue.
      .children(live ? waiting.map((p, n) => callout(t, `iv-waits-${n}`, `A plan waits for your approval: ${p.name}. Open it to read it; Approve lets the agent build it.`, [
        button(t, `iv-plan-open-${n}`, "Open", openPlan(p)),
        button(t, `iv-plan-approve-${n}`, this.busy === "approve" ? "Approving…" : "Approve", (cx) => this.act(cx, "approve", () => approvePlan(i.slug, p.name)), { kind: "primary" }),
      ])) : [])
      // Its group's lead asking to bring another repo in on this issue, its slot following the lead on the lead's machine.
      .children(live && group ? group.follower_requests.filter((r) => !r.issue || r.issue === i.slug).map((r, n) => callout(t, `iv-follow-${n}`, `${r.by} asks to bring ${r.repo} into ${group.name}, following its lead.`, [
        button(t, `iv-follow-no-${n}`, "Decline", (cx) => this.act(cx, "follower", () => answerFollower(group.id, r.repo, false))),
        button(t, `iv-follow-yes-${n}`, this.busy === "follower" ? "Starting…" : "Approve", (cx) => this.act(cx, "follower", async () => {
          await answerFollower(group.id, r.repo, true);
          const leadOn = group.slots.find((x) => x.lead)?.machine ?? null;
          post({ title: `${r.repo} follows in ${group.name}`, body: await startIssue(hub?.development ?? "~/Development", { ...i, repos: [r.repo] }, { on: leadOn ?? presetMachine(hub, [r.repo]) }), level: "info" });
        }), { kind: "primary" }),
      ])) : [])
      .when(live && blocked.length > 0, (el) => el.child(callout(t, "iv-blocked", `Waits on ${blocked.join(", ")}: it starts once ${blocked.length > 1 ? "they have" : "that has"} landed.`)))
      .when(live && (toStart.length > 0 || this.actionsOf(i).length > 0), (el) => el.child(h_flex().pt(10).gap(8).flex_wrap()
        .when(toStart.length > 0, (el) => el.child(button(t, "iv-start", this.busy === "start" ? "Starting…" : toStart.length < i.slots.length ? `Start ${toStart.join(", ")}` : "Start",
          (cx) => this.act(cx, "start", async () => {
            const said = await this.start(i, hub);
            if (said) post({ title: `${i.slug} started`, body: said, level: "info" });
          }), { kind: "primary" })))
        .when(fresh.length > 0 && agentMachines(hub).length > 1, (el) => el.child(segmented(t, "iv-on", agentMachines(hub).map((m) => [m, machineLabel(m)]), on, (v, cx) => { this.on = v; cx.notify(); })))
        .children(this.actionsOf(i).map((a, n) => button(t, `iv-action-${n}`, a.label, (cx) => this.act(cx, "action", async () => {
          await runAction(hub?.development ?? "~/Development", i, a);
          post({ title: `${a.label} on ${i.slug}`, body: a.task, level: "info" });
        }))))))
      .when(Boolean(offsync), (el) => el.child(warning(t, offsync)))
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)))

      .child(panelSection(t, "Slots", live ? link(t, "iv-leash", leash === "gated" ? "Gated" : "Free", (_e, cx) => this.act(cx, "leash", () => setLeash(i.slug, leash === "gated" ? "free" : "gated"))) : null))
      .when(live, (el) => el.child(div().px(2).pb(4).child(words(t, leash === "gated" ? "Gated: agents plan first and wait for your approval, and ask before landing." : "Free: agents plan as they see fit, and land when done.", { size: "meta", tone: "dim" }))))
      .child(h_flex().px(2).pb(4).gap(6).items_center()
        .child(words(t, i.group ? "Its slots are in the group" : "No group has taken it on yet: Start puts it in the default group, or the one you name.", { size: "meta", tone: "dim" }))
        .when(Boolean(group), (el) => el.child(link(t, "iv-group", group.name, () => openGroup(group.id), { tone: "dim", tooltip: "Open its group" }))))
      .children(i.slots.length ? i.slots.map((x) => panelRow(t, `iv-slot-${x.repo}`, {
        glyph: slotGlyph(t, x.status),
        name: x.repo,
        detail: [x.status === "landed" ? `landed${x.landed?.note ? ` · ${x.landed.note}` : ""}` : x.status === "not started" ? (x.on ? `on ${x.on}` : "not started") : x.status === "stopped" ? "stopped" : x.status === "failed" ? `start failed: ${x.failed.why}` : x.stage?.name ? `${x.stage.name.replace(/_/g, " ")}${x.stage.text ? `: ${x.stage.text}` : ""}` : "working", x.branch, x.machine].filter(Boolean).join(" · "),
        right: [
          x.lead && badge(t, "Lead", "info", { tooltip: "Its agent directs its group's other slots, and can bring another repo into it." }),
          live && group && group.slots.length > 1 && link(t, `iv-lead-${x.repo}`, x.lead ? "No lead" : "Make lead", (_e, cx) => { cx.stop_propagation(); this.act(cx, "lead", () => setLead(group.id, x.lead ? null : x.slot)); }),
        ],
        onClick: x.status !== "not started" ? () => this.goTo(i, x.repo) : null,
      })) : [note(t, "No repos yet: Edit adds them.")])

      .when(i.body.trim().length > 0, (el) => el.child(panelSection(t, "Description")).child(div().px(2).child(TextView.markdown(`iv-body-${i.slug}`, i.body))))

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

  // Out of reach, behind or being updated, it keeps showing the issue as last heard, saying so.
  stale() {
    const h = chosenHub();
    if (hubStatus().updating) return "Updating the hub to this mod's version; this is the issue as last heard.";
    if (h && (!h.online || hubStatus().behind)) return `${machineLabel(h.machine)} isn't answering; this is the issue as last heard.`;
    return null;
  }

  render(t) {
    const i = this.issue;
    const state = i && (i.state === "closed" ? [i.closed?.how === "landed" ? "Landed" : "Closed", i.closed?.how === "landed" ? "success" : "neutral"] : i.state === "held" ? ["Held", "info"] : ["Open", "neutral"]);
    return dialogFrame(v_flex().id("issue-show").track_focus(this.handle).size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, i ? i.title : this.slug ?? "Issue", () => this.close(), i ? h_flex().gap(10).items_center()
        .when(i.state === "open", (el) => el.children(MOVES.map(([w, tip]) => iconButton(t, `iv-move-${w}`, `mods/coordinator/move-${w}.svg`, tip, (cx) => this.act(cx, "move", () => moveIssue(i.slug, w))))))
        .child(badge(t, ...state, { tooltip: i.closed?.note ?? undefined }))
        .child(link(t, "iv-edit", "Edit", () => openIssueDialog({ slug: i.slug })))
        .child(i.state === "closed"
          ? link(t, "iv-state", "Reopen", (_e, cx) => this.act(cx, "state", () => reopenIssue(i.slug)))
          : link(t, "iv-state", "Close", () => openClose({ slug: i.slug }))) : null))
      .when(Boolean(i && this.stale()), (el) => el.child(note(t, this.stale())))
      .child(i ? this.detail(t, i) : note(t, hubStatus().updating ? "Updating the hub to this mod's version…" : hubState() ? `There's no issue ${this.slug} any more.` : "Reading the issue…"));
  }
}

export default {
  dialogs: { "issue-show": IssuePopup },
};
