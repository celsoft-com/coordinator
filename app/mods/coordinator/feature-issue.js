// An issue's details, in a popup opened from wherever an issue is named (a repo's issues, a slot's issue, a group,
// the panel, a notice): what waits on the user (a plan to approve, what blocks it), Start and the repos' actions, its
// slots (each in the group it works in: an issue names no group or lead of its own), its description, documents,
// links, what it waits on and its comments, with Edit, Close or Reopen and its place among the open ones in its header;
// an open one's Send to lists the hub's other repos, one click opening it again there with its documents (filed in the
// wrong repo, from Feedback say) and closing this one, the popup going on to the new one. Opened with { repo, slug }: the repo it was
// named from (an issue's first repo when it has several), since a slug is its repo's alone.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { fieldState } from "./drafts.js";
import { openOverlay, closeOverlay, props, run } from "herdr";
import { hub as chosenHub } from "./store.js";
import { machineLabel, openLink } from "./machine.js";
import { startIssue, herdrNow, agentMachines, presetMachine, offSync } from "./slots.js";
import { hubState, hubStatus, follow } from "./hub-state.js";
import { issueOf, documentsOf, actionsOf, groupNameOf, shownGroupOf, workingOn } from "./shared/derive.js";
import { openGroup } from "./group-dialog.js";
import { openIssueDialog } from "./issue-dialog.js";
import { reopenIssue, setLeash, openDoc, addLink, removeLink, addComment, editComment, removeComment, blockOn, unblockOn, moveIssue } from "./hub-issues.js";
import { runAction } from "./hub-profiles.js";
import { featureAction } from "./hub-features.js";
import { openClose } from "./feature-close.js";
import { words, icon, iconButton, button, link, field, segmented, badge } from "./ui-controls.js";
import { PRIORITIES, parseIssue, issueId, commentText } from "./shared/shared.js";
import { dialogFrame, dialogHeader, note, warning, failure, panelSection, panelRow, slotGlyph, fileGlyph, callout, composer, messageRow } from "./ui.js";
import { reportError } from "./errors.js";

const MOVES = [["top", "Move to the top of its priority"], ["up", "Move up"], ["down", "Move down"]];

// The issue `slug` of `repo`, as State has it, or null.
export const shownIssue = (state, repo, slug) => (state ? issueOf(state, repo && !parseIssue(slug) ? issueId(repo, slug) : slug) : null);

// What opens the popup, for openOverlay (a notice's action carries it too).
export const issueOverlay = ({ repo, slug }) => ({ mod: "coordinator", kind: "dialog", width: 640, height: 0.85, props: { dialog: "issue-show", repo, slug } });
export const openIssue = (at) => openOverlay(issueOverlay(at));
// An issue opened from where it was listed: under one of its repos, else its first (read from State when the list
// didn't carry them).
export const openIssueOf = (i, repo = null) => openIssue({ repo: repo ?? i.repo ?? parseIssue(i.id ?? i.slug)?.repo ?? null, slug: i.slug });

class IssuePopup {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    follow(cx);
    const p = props() ?? {};
    this.repo = p.repo ?? null;
    this.slug = p.slug ?? null;
    this.error = null;
    this.busy = null;
    // The issue's own fields: a comment, a link (label, URL), and an issue it waits on; each submits on Enter.
    this.focused = null;
    const input = (id, placeholder, submit) => {
      const s = fieldState(id, InputState, { placeholder });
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

  // The documents of the issue, from State: its plans, then the rest.
  get docs() {
    return documentsOf(hubState(), this.issue);
  }

  close() {
    closeOverlay(this.overlay);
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
      await addComment(i.id, words);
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
      await editComment(i.id, at, words);
      this.editing = null;
    });
  }

  addLink(cx) {
    const i = this.issue;
    const label = this.linkLabel.value().trim();
    const url = this.linkUrl.value().trim();
    if (!i || !label || !url) return;
    this.act(cx, "link", async () => {
      await addLink(i.id, label, url);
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
      await blockOn(i.id, other);
      this.waitInput.set_value("");
      this.adding = null;
    });
  }

  // Send to's list: the hub's other repos, each sending the issue on there.
  sendTargets(t, i) {
    const repos = (hubState()?.repos ?? []).map((r) => r.split("/").pop()).filter((r) => r !== i.repo).sort();
    return [panelSection(t, "Send it to"),
      ...(repos.length ? repos.map((r) => panelRow(t, `iv-send-${r}`, { glyph: icon(t, "mods/workspace-chrome/chevron-right.svg", { size: "tiny" }), name: r, detail: `opened again as ${r}#${i.slug}, this one closed`, onClick: (cx) => this.sendTo(cx, i, r) })) : [note(t, "The hub has no other repo.")])];
  }

  // Opened again in `to` with its documents, this one closed; the popup goes on to the new one.
  sendTo(cx, i, to) {
    this.act(cx, "send", async () => {
      const made = await featureAction("feedback", i.repo, "forward", { issue: i.id, to });
      this.sending = false;
      this.repo = to;
      this.slug = made?.slug ?? i.slug;
    });
  }

  // An issue's actions: those its repos' profiles give (the repos' own and the user's), as the hub's State has them.
  actionsOf(i) {
    return hubState() ? actionsOf(hubState(), [i.repo]) : [];
  }

  // The slot's space, on whichever machine it runs, when this app shows it: a click on its row goes to its agent.
  goTo(slot) {
    const local = herdrNow().slots.get(slot);
    if (!local) return false;
    if (local.agent) run("pane.focus", { pane: local.agent.pane });
    else run("space.select", { id: local.space.id });
    return true;
  }

  // Started by the hub in `slot` (a slot on it with no agent, on its own machine), else in a new slot of its repo in
  // the default group, on the machine picked.
  async start(i, hub, slot) {
    return startIssue(hub?.development ?? "~/Development", i, { ...(slot ? { slot: slot.slot } : {}), on: slot?.machine ?? this.on ?? presetMachine(hub, [i.repo]) });
  }

  // Each slot's status is the hub's (derive.js, from its State): stopped when started with no agent running.
  detail(t, i) {
    const hub = chosenHub();
    const live = i.state !== "closed";
    // Start resumes a slot on it with no agent running; with no slot on it, it puts a new one on it on the machine picked
    // (else the preset). Another slot, in a group named, starts from its dialog's Start.
    const resumable = workingOn(i).find((x) => x.status !== "working") ?? null;
    const startable = live && (Boolean(resumable) || !workingOn(i).length);
    const fresh = !resumable;
    const on = this.on ?? presetMachine(hub, [i.repo]);
    const offsync = startable && fresh ? offSync([i.repo], on) : null;
    const worked = i.slots.filter((x) => x.status !== "ended");
    const landed = worked.filter((x) => x.status === "landed").length;
    const docs = this.docs;
    const blocked = i.blocked ?? [];
    const open = (name, version) => (cx) => this.act(cx, "open", () => openDoc(i.id, name, version));
    const openPlan = (p) => (p.doc ? open(p.target) : () => openLink(p.target));
    const when = (at) => new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const meta = [i.slug, i.type ?? "task", PRIORITIES[i.priority], worked.length ? `${landed} of ${worked.length} landed` : null].filter(Boolean).join(" · ");
    const leash = i.leash ?? "gated";

    const body = v_flex().id("iv-detail").flex_1().min_h(0).overflow_y_scrollbar().pt(6).pb(12)
      .child(words(t, meta, { size: "meta", tone: "dim" }))
      // What waits on the user comes first: what blocks the issue.
      .when(live && blocked.length > 0, (el) => el.child(callout(t, "iv-blocked", `Waits on ${blocked.join(", ")}: it starts once ${blocked.length > 1 ? "they have" : "that has"} landed.`)))
      .when(startable || (live && this.actionsOf(i).length > 0), (el) => el.child(h_flex().pt(10).gap(8).flex_wrap()
        .when(startable, (el) => el.child(button(t, "iv-start", this.busy === "start" ? "Starting…" : resumable ? `Start ${resumable.slot}` : "Start",
          (cx) => this.act(cx, "start", () => this.start(i, hub, resumable)), { kind: "primary" })))
        .when(startable && fresh && agentMachines(hub).length > 1, (el) => el.child(segmented(t, "iv-on", agentMachines(hub).map((m) => [m, machineLabel(m)]), on, (v, cx) => { this.on = v; cx.notify(); })))
        .children(this.actionsOf(i).map((a, n) => button(t, `iv-action-${n}`, a.label, (cx) => this.act(cx, "action", () => runAction(hub?.development ?? "~/Development", i, a)))))))
      .when(Boolean(offsync), (el) => el.child(warning(t, offsync)))
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)))
      .children(live && this.sending ? this.sendTargets(t, i) : [])

      .child(panelSection(t, "Slots", live ? link(t, "iv-leash", leash === "gated" ? "Gated" : "Free", (_e, cx) => this.act(cx, "leash", () => setLeash(i.id, leash === "gated" ? "free" : "gated"))) : null))
      .when(live, (el) => el.child(div().px(2).pb(4).child(words(t, leash === "gated" ? "Gated: agents plan first and wait for your approval, and ask before landing." : "Free: agents plan as they see fit, and land when done.", { size: "meta", tone: "dim" }))))
      .children(i.slots.length ? i.slots.map((x) => panelRow(t, `iv-slot-${x.slot}`, {
        glyph: slotGlyph(t, x.status),
        name: x.slot,
        detail: [x.status === "landed" ? `landed${x.landed?.note ? ` · ${x.landed.note}` : ""}` : x.status === "not started" ? (x.on ? `on ${x.on}` : "not started") : x.status === "stopped" ? "stopped" : x.status === "ended" ? "done with it, not landed" : x.status === "failed" ? `start failed: ${x.failed.why}` : x.stage?.name ? `${x.stage.name.replace(/_/g, " ")}${x.stage.text ? `: ${x.stage.text}` : ""}` : "working", x.branch, x.machine].filter(Boolean).join(" · "),
        // The group it works in, as the panel shows it (the default group for a loose one).
        right: x.group && hubState() ? link(t, `iv-group-${x.slot}`, groupNameOf(hubState(), x.group), (_e, cx) => { cx.stop_propagation(); openGroup(shownGroupOf(hubState(), x.group)); }, { tone: "dim", tooltip: "Open its group" }) : null,
        onClick: x.status !== "not started" ? () => this.goTo(x.slot) : null,
      })) : [note(t, "No slot has worked on it yet.")])

      .when(i.body.trim().length > 0, (el) => el.child(panelSection(t, "Description")).child(div().px(2).child(TextView.markdown(`iv-body-${i.slug}`, i.body))))

      .when(docs.plans.length > 0 || docs.docs.length > 0, (el) => el.child(panelSection(t, "Documents"))
        .children(docs.plans.map((d, n) => panelRow(t, `iv-plan-${n}`, {
          glyph: fileGlyph(t),
          name: d.title,
          detail: d.detail,
          right: badge(t, d.approval, d.plan.approved ? "success" : "warning"),
          onClick: openPlan(d.plan),
        })))
        .children(docs.docs.map((d, n) => panelRow(t, `iv-doc-open-${n}`, {
          glyph: fileGlyph(t),
          name: d.title,
          detail: d.detail,
          onClick: open(d.doc),
        }))))

      .child(panelSection(t, "Links", link(t, "iv-link-new", this.adding === "link" ? "Cancel" : "Add link", (_e, cx) => { this.adding = this.adding === "link" ? null : "link"; cx.notify(); })))
      .children((i.links ?? []).map((l, n) => panelRow(t, `iv-link-${n}`, {
        glyph: icon(t, "mods/workspace-chrome/chevron-right.svg", { size: "tiny" }),
        name: l.label,
        detail: l.url,
        right: link(t, `iv-link-drop-${n}`, "Remove", (_e, cx) => { cx.stop_propagation(); this.act(cx, "link", () => removeLink(i.id, l.url)); }),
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
        right: link(t, `iv-unblock-${n}`, "Drop", (_e, cx) => this.act(cx, "unblock", () => unblockOn(i.id, d))),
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
          .child(messageRow(t, c.by === "the user" ? "You" : c.by, c.edited ? `${when(c.at)} · edited` : when(c.at), commentText(c), {
            extra: this.hoveredComment === id && !editing ? h_flex().gap(8).items_center()
              .child(link(t, `${id}-edit`, "Edit", (_e, cx) => this.startEdit(cx, c)))
              .child(link(t, `${id}-remove`, "Remove", (_e, cx) => this.act(cx, "comment-remove", () => removeComment(i.id, c.at)))) : null,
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
        .when(i.state === "open", (el) => el.children(MOVES.map(([w, tip]) => iconButton(t, `iv-move-${w}`, `mods/coordinator/move-${w}.svg`, tip, (cx) => this.act(cx, "move", () => moveIssue(i.id, w))))))
        .child(badge(t, ...state, { tooltip: i.closed?.note ?? undefined }))
        .child(link(t, "iv-edit", "Edit", () => openIssueDialog({ slug: i.id })))
        .when(i.state !== "closed", (el) => el.child(link(t, "iv-send", this.sending ? "Don't send" : "Send to…", (_e, cx) => { this.sending = !this.sending; cx.notify(); }, { tooltip: "Open it again in another repo, closing this one" })))
        .child(i.state === "closed"
          ? link(t, "iv-state", "Reopen", (_e, cx) => this.act(cx, "state", () => reopenIssue(i.id)))
          : link(t, "iv-state", "Close", () => openClose({ slug: i.id }))) : null))
      .when(Boolean(i && this.stale()), (el) => el.child(note(t, this.stale())))
      .child(i ? this.detail(t, i) : note(t, hubStatus().updating ? "Updating the hub to this mod's version…" : hubState() ? `There's no issue ${this.slug} any more.` : "Reading the issue…"));
  }
}

export default {
  dialogs: { "issue-show": IssuePopup },
};
