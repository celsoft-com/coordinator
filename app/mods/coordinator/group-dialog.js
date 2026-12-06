// A group, new or open: the user names a new one and picks its repos; an open one shows its slots (each repo's
// branch, status and machine), which one leads (Make lead), its lead's asks to bring a repo in, the issues it took on,
// and puts a repo in it on a branch of its own or takes one out; Remove takes the group out.

import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { closeOverlay, openOverlay, props } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { groupOf } from "./shared/derive.js";
import { groupError, branchError } from "./shared/shared.js";
import { createGroup, addToGroup, dropFromGroup, removeGroup, setLead, answerFollower } from "./hub-groups.js";
import { showIssues } from "./layout.js";
import { words, button, field, link, badge } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, listRow, note, warning, panelRow, slotGlyph, callout } from "./ui.js";
import { post } from "./notices.js";
import { reportError } from "./errors.js";

const short = (repo) => repo.split("/").pop();

// `name`: an open group; none: a new one.
export const openGroup = (name = null) => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height: 0.8, props: { dialog: "group", ...(name ? { name } : {}) } });

export class GroupDialog {
  constructor(_view, cx) {
    follow(cx);
    const p = props() ?? {};
    this.name = p.name ?? null;
    this.chosen = new Set();
    this.error = null;
    this.busy = null;
    this.focused = null;
    this.nameInput = InputState.new({ placeholder: "group-name" });
    this.filter = InputState.new({ placeholder: "Find a repo" });
    this.branch = InputState.new({ placeholder: "the group's name" });
    for (const [id, input] of [["name", this.nameInput], ["repos", this.filter], ["branch", this.branch]]) {
      input.on("change", (_e, cx) => cx.notify());
      input.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
      input.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; cx.notify(); });
    }
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  get group() {
    return this.name && hubState() ? groupOf(hubState(), this.name) : null;
  }

  close() {
    closeOverlay(props().overlay);
  }

  // Runs one action, showing what it's doing and any refusal in the dialog.
  act(cx, what, work) {
    if (this.busy) return;
    this.busy = what;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work();
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("group dialog", e);
      }
      this.busy = null;
      cx.notify();
    });
  }

  // The new group made with the repos picked, then shown open.
  async create() {
    const name = this.nameInput.value().trim();
    const wrong = groupError(name);
    if (wrong) throw new Error(wrong);
    await createGroup(name, { repos: [...this.chosen] });
    post({ title: `Group ${name} made`, level: "info" });
    this.name = name;
    this.chosen = new Set();
    this.filter.set_value("");
  }

  // The repos picked put in the open group, each on the branch typed (else the group's name).
  async add() {
    const branch = this.branch.value().trim();
    if (branch && branchError(branch)) throw new Error(branchError(branch));
    for (const repo of this.chosen) await addToGroup(this.name, repo, branch || null);
    this.chosen = new Set();
    this.filter.set_value("");
    this.branch.set_value("");
  }

  async remove() {
    await removeGroup(this.name);
    post({ title: `Group ${this.name} removed`, level: "info" });
    this.close();
  }

  // The hub's repos matching what's typed (not in the group already), those picked among them.
  repoRows(t) {
    const q = this.filter.value().trim().toLowerCase();
    const repos = (hubState()?.repos ?? []).filter((r) => !(this.group?.repos ?? []).includes(short(r)));
    const shown = repos.filter((r) => this.chosen.has(short(r)) || (q && r.toLowerCase().includes(q)));
    const rows = shown.map((r) => {
      const on = this.chosen.has(short(r));
      return listRow(t, `gd-r-${r}`, {
        icon: on ? "frame/settings/check.svg" : "mods/workspace-chrome/branch.svg", name: short(r), detail: r, selected: on,
        onClick: (cx) => { on ? this.chosen.delete(short(r)) : this.chosen.add(short(r)); cx.notify(); },
      });
    });
    if (!rows.length) rows.push(note(t, repos.length ? "Type to find its repos." : "No other repos on the hub's list: add one in Repos."));
    return rows;
  }

  // An open group: its lead's asks, its slots, the issues it took on, and repos to put in it.
  openBody(t, g) {
    const many = g.slots.length > 1;
    return v_flex()
      .children(g.follower_requests.map((r, n) => callout(t, `gd-follow-${n}`, `${r.by} asks to bring ${r.repo} in, following it${r.issue ? ` on ${r.issue}` : ""}.`, [
        button(t, `gd-follow-no-${n}`, "Decline", (cx) => this.act(cx, "follower", () => answerFollower(g.name, r.repo, false))),
        button(t, `gd-follow-yes-${n}`, "Approve", (cx) => this.act(cx, "follower", () => answerFollower(g.name, r.repo, true)), { kind: "primary" }),
      ])))
      .child(label(t, "Slots"))
      .children(g.slots.length ? g.slots.map((x) => panelRow(t, `gd-slot-${x.repo}`, {
        glyph: slotGlyph(t, x.status),
        name: x.slot,
        detail: [x.branch ? `branch ${x.branch}` : null, x.status, x.issue ? `on ${x.issue}` : null, x.machine].filter(Boolean).join(" · "),
        right: [
          x.lead && badge(t, "Lead", "info", { tooltip: "Its agent directs the group's other slots, and can bring another repo in." }),
          many && link(t, `gd-lead-${x.repo}`, x.lead ? "No lead" : "Make lead", (_e, cx) => { cx.stop_propagation(); this.act(cx, "lead", () => setLead(g.name, x.lead ? null : x.repo)); }),
          x.status === "not started" && link(t, `gd-drop-${x.repo}`, "Take out", (_e, cx) => { cx.stop_propagation(); this.act(cx, "drop", () => dropFromGroup(g.name, x.repo)); }),
        ],
      })) : [note(t, "No repos yet: put some in below.")])
      .child(label(t, "Issues"))
      .children(g.issues.length ? g.issues.map((i) => panelRow(t, `gd-issue-${i.slug}`, {
        glyph: slotGlyph(t, i.state === "closed" ? "landed" : "stopped"),
        name: i.title,
        detail: `${i.slug} · ${i.state}`,
        onClick: () => {
          this.close();
          showIssues({ slug: i.slug });
        },
      })) : [note(t, "None yet: start an issue in this group from Issues.")])
      .child(label(t, "Put repos in"))
      .child(field(t, Input.new(this.filter), this.focused === "repos"))
      .child(v_flex().id("gd-repos").pt(4).children(this.repoRows(t)))
      .child(label(t, "Their branch"))
      .child(field(t, Input.new(this.branch), this.focused === "branch"))
      .when(Boolean(this.branch.value().trim() && branchError(this.branch.value().trim())), (el) => el.child(warning(t, branchError(this.branch.value().trim()))));
  }

  render(t) {
    const g = this.group;
    const typed = this.nameInput.value().trim();
    const wrong = typed ? groupError(typed) : null;
    const taken = typed && hubState()?.groups?.[typed];
    const making = !this.name;
    return dialogFrame(v_flex().id("group").track_focus(this.handle).size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, making ? "New group" : `Group ${this.name}`, () => this.close()))
      .child(intro(t, making
        ? "A group holds repos that work on things together, each repo's slot on a branch of its own. Make one of its slots lead; the rest follow it. It takes on issues, one or more."
        : g ? `${g.repos.length} repo${g.repos.length === 1 ? "" : "s"}${g.lead ? `, led by ${g.lead}` : ", no lead yet"}.` : "Reading the group…"))
      .child(v_flex().id("gd-body").flex_1().min_h(0).overflow_y_scrollbar()
        .when(making, (el) => el
          .child(label(t, "Name"))
          .child(field(t, Input.new(this.nameInput), this.focused === "name"))
          .when(Boolean(wrong), (el) => el.child(warning(t, wrong)))
          .when(!wrong && Boolean(taken), (el) => el.child(warning(t, `There's a group ${typed} already.`)))
          .child(label(t, "Repos"))
          .child(field(t, Input.new(this.filter), this.focused === "repos"))
          .child(v_flex().id("gd-repos").pt(4).children(this.repoRows(t))))
        .when(!making && Boolean(g), (el) => el.child(this.openBody(t, g))))
      .child(h_flex().pt(14).gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .when(!making, (el) => el.child(button(t, "gd-remove", this.busy === "remove" ? "Removing…" : "Remove group", (cx) => this.act(cx, "remove", () => this.remove()), { size: "dialog" })))
        .when(!making && this.chosen.size > 0, (el) => el.child(button(t, "gd-add", this.busy === "add" ? "Putting in…" : `Put ${[...this.chosen].join(", ")} in`, (cx) => this.act(cx, "add", () => this.add()), { size: "dialog", kind: "primary" })))
        .when(making, (el) => el.child(button(t, "gd-create", this.busy === "create" ? "Making…" : "Make group", (cx) => this.act(cx, "create", () => this.create()), { size: "dialog", kind: "primary", disabled: !typed || Boolean(wrong) || Boolean(taken) }))));
  }
}
