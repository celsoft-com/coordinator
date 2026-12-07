// An issue, new or open: its slug (its name, set once), title, type, repos, the group that takes it on and description;
// Save writes it on the hub, Start has the group take it on (made when it's new) and puts an agent in each of its
// repos' slots there on the machine picked, Close opens the Close Prompt and Reopen reopens it.

import { hubState, follow } from "./hub-state.js";
import { issueOf, groupIdOf, groupOf, groupNameOf, shownGroupOf } from "./shared/derive.js";
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Editor, EditorState } from "gpui-base";
import { openOverlay, closeOverlay, props, theme, settings as appSettings } from "herdr";
import { hub as chosenHub } from "./store.js";
import { machineLabel } from "./machine.js";
import { slugError, groupNameError, titleError, PRIORITIES, PRIORITY, DEFAULT_GROUP } from "./shared/shared.js";
import { draftIssue, createIssue, editIssue, reopenIssue, setLeash } from "./hub-issues.js";
import { startIssue, agentMachines, presetMachine, offSync } from "./slots.js";
import { repoName } from "./repos.js";
import { openClose } from "./close-dialog.js";
import { addRepo } from "./hub-repos.js";
import { words, button, field, box, segmented, badge } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, listRow, warning } from "./ui.js";
import { post } from "./notices.js";
import { reportError } from "./errors.js";

// Opens it: { slug } an open issue, else a new one ({ repos } preset).
export const openIssueDialog = (p) => openOverlay({ mod: "coordinator", kind: "dialog", width: 600, height: 0.85, props: { dialog: "issue", ...p } });

const short = (repo) => repo.split("/").pop();
const TYPES = ["bug", "feature", "task", "chore"];

export class IssueDialog {
  constructor(_view, cx) {
    follow(cx, () => this.fill?.());
    const p = props() ?? {};
    // The hub keeps it; where its slots run is picked below.
    this.hub = chosenHub();
    // Where its slots start, once picked; until then the preset for its repos (on()).
    this.on = null;
    this.slug = p.slug ?? null;
    this.issue = null;
    this.chosen = new Set(p.repos ?? []);
    this.error = null;
    this.busy = null;
    this.slugInput = InputState.new({ value: p.issue ?? "", placeholder: "issue-name" });
    // The group that takes it on: its own once taken, else typed (a new one or one there is).
    this.groupInput = InputState.new({ value: p.group ? groupNameOf(hubState(), p.group) : "", placeholder: "the default group" });
    this.groupInput.on("change", (_e, cx) => cx.notify());
    this.title = InputState.new({ placeholder: "What it's about, in a line" });
    this.filter = InputState.new({ placeholder: "Find a repo, or org/repo to add" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.body = this.editor("");
    this.type = "task";
    this.priority = PRIORITY;
    this.leash = "gated";
    // What's wrong with the name or title as typed, shown under each (only once something is typed).
    this.slugInput.on("change", (_e, cx) => cx.notify());
    this.title.on("change", (_e, cx) => cx.notify());
    this.drafted = null;
    this.handle = cx.focus_handle();
    // Which field has focus, for its accent border.
    this.focused = null;
    for (const [id, input] of [["slug", this.slugInput], ["group", this.groupInput], ["title", this.title], ["repos", this.filter]]) {
      input.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
      input.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; cx.notify(); });
    }
    if (this.slug) this.title.focus();
    else this.handle.focus();
    if (this.hub) this.load(cx);
  }
  // The hub's repos from State, or null before this copy has State.
  get repos() {
    return hubState()?.repos ?? null;
  }


  editor(value) {
    const t = theme();
    return EditorState.new({ language: "markdown", value, font_family: appSettings().font_family, font_size: 12.5, syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim } });
  }

  // The issue being edited, from this copy's State: set into the form once State has it.
  load(cx) {
    const fill = () => {
      if (this.loaded || !this.slug || !hubState()) return;
      const issue = issueOf(hubState(), this.slug);
      if (!issue) return;
      this.loaded = true;
      this.issue = issue;
      this.title.set_value(issue.title);
      this.type = issue.type ?? "task";
      this.priority = issue.priority ?? PRIORITY;
      this.leash = issue.leash ?? "gated";
      this.chosen = new Set(issue.repos);
      if (issue.group) this.groupInput.set_value(groupNameOf(hubState(), issue.group));
      this.body = this.editor(issue.body);
      cx.notify();
    };
    this.fill = fill;
    fill();
  }

  // Runs one action, showing what it's doing and any refusal in the dialog.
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
        reportError("issue dialog", e);
      }
      this.busy = null;
      cx.notify();
    });
  }

  // Claude, on the hub, drafts the issue's name (one not taken there), title, body, type and priority from what it's
  // about; each stays editable.
  draft(cx) {
    this.act(cx, "draft", async () => {
      if (!this.hub) throw new Error("No hub yet: choose one in Coordinator's Settings.");
      if (!this.body.value().trim()) throw new Error("Say what it's about first.");
      const d = await draftIssue(this.body.value());
      this.slugInput.set_value(d.slug);
      this.title.set_value(d.title);
      this.type = d.type;
      this.priority = d.priority;
      this.body = this.editor(d.body);
      this.drafted = "claude";
    });
  }

  // What stops it being saved, in the words shown, or null: checked before anything is written.
  problem() {
    if (!this.hub) return "No hub yet: choose one in Coordinator's Settings.";
    return (this.slug ? null : slugError(this.slugInput.value().trim())) ?? titleError(this.title.value());
  }

  async write() {
    const wrong = this.problem();
    if (wrong) throw new Error(wrong);
    const change = { title: this.title.value().trim(), body: this.body.value(), repos: [...this.chosen], type: this.type, priority: this.priority };
    this.issue = this.slug ? await editIssue(this.slug, change) : await createIssue(this.slugInput.value().trim(), change);
    this.slug = this.issue.slug;
    if ((this.issue.leash ?? "gated") !== this.leash) this.issue = await setLeash(this.slug, this.leash);
  }

  // One of the machines agents run on: the one picked, else the preset for the repos checked.
  machineOn() {
    return this.on ?? presetMachine(this.hub, [...this.chosen]);
  }

  // Saved, then closed: it shows in its repo's issues.
  async save() {
    await this.write();
    closeOverlay(props().overlay);
  }

  // Everything checked first (nothing saved when something's missing), then saved, the group made when it's new and
  // the issue taken on by it, then an agent in each of its repos' slots there that hasn't started on it yet; closed
  // once they're starting.
  async start() {
    const group = this.groupInput.value().trim();
    const wrong = this.problem() ?? (this.chosen.size === 0 ? "Pick the repos it touches." : null) ?? (group ? groupNameError(group) : null);
    if (wrong) throw new Error(wrong);
    const started = new Set((this.issue?.slots ?? []).filter((x) => x.status !== "not started").map((x) => x.repo));
    if ([...this.chosen].every((r) => started.has(r))) throw new Error("Every repo on it has started already.");
    await this.write();
    const toStart = this.issue.slots.filter((x) => x.status === "not started").map((x) => x.repo);
    // The group typed by its name or its id; none, the default group. One already its own (a loose one's shown as the
    // default group's name) is left as it is.
    const state = hubState() ?? {};
    const named = group ? groupIdOf(state, group) : DEFAULT_GROUP;
    const same = this.issue.group && shownGroupOf(state, this.issue.group) === named;
    const said = await startIssue(this.hub.development, { ...this.issue, repos: toStart }, { on: this.machineOn(), group: same ? null : named ?? group });
    post({ title: `${this.slug} started`, body: said, level: "info" });
    closeOverlay(props().overlay);
  }

  // Adds a repo to the hub's list, then checks it for the issue.
  clone(cx, repo) {
    this.act(cx, "clone", async () => {
      await addRepo(repo);
      this.chosen.add(short(repo));
      this.filter.set_value("");
    });
  }

  async reopen() {
    this.issue = await reopenIssue(this.slug);
  }

  // Closing it is the Close Prompt's, in place of this dialog.
  closeIssue() {
    this.close();
    openClose({ slug: this.slug });
  }

  close() {
    closeOverlay(props().overlay);
  }

  repoRows(t) {
    const q = this.filter.value().trim().toLowerCase();
    const repos = this.repos ?? [];
    const shown = repos.filter((r) => this.chosen.has(short(r)) || (q && r.toLowerCase().includes(q)));
    // Typed org/repo (or a GitHub URL) not on the hub's list yet: offered to add.
    const wanted = repoName(this.filter.value());
    const cloneable = this.hub && this.repos !== null && wanted && !repos.some((r) => r.toLowerCase() === wanted.toLowerCase()) ? wanted : null;
    const note = (text) => div().px(10).py(8).child(words(t, text, { tone: "dim" }));
    if (!this.hub) return [note("No hub yet: choose one in Coordinator's Settings.")];
    if (this.repos === null) return [note(this.error ? "Couldn't read its repos." : "Reading repos…")];
    const rows = shown.map((r) => {
      const on = this.chosen.has(short(r));
      return listRow(t, `is-r-${r}`, {
        icon: on ? "frame/settings/check.svg" : "mods/workspace-chrome/branch.svg", name: short(r), detail: r, selected: on,
        onClick: (cx) => { on ? this.chosen.delete(short(r)) : this.chosen.add(short(r)); cx.notify(); },
      });
    });
    if (cloneable)
      rows.push(listRow(t, "is-clone", { icon: "mods/workspace-chrome/plus.svg", name: this.busy === "clone" ? `Adding ${cloneable}…` : `Add ${cloneable}`, detail: "to the hub's repos", onClick: (cx) => this.clone(cx, cloneable) }));
    if (!rows.length) rows.push(note(repos.length ? "Type to find its repos, or org/repo to add one." : "The hub has no repos yet: type org/repo, or paste a GitHub URL, to add one."));
    return rows;
  }

  render(t) {
    const closed = this.issue?.state === "closed";
    const slugWrong = !this.slug && this.slugInput.value() ? slugError(this.slugInput.value()) : null;
    const typedGroup = this.groupInput.value().trim();
    const groupWrong = typedGroup ? groupNameError(typedGroup) : null;
    const taken = this.issue?.group && this.issue.slots.some((x) => x.status !== "not started");
    const typedId = !groupWrong && typedGroup ? groupIdOf(hubState() ?? {}, typedGroup) : null;
    const g = typedId ? groupOf(hubState(), typedId) : null;
    const its = this.issue?.group ? groupNameOf(hubState(), this.issue.group) : null;
    const titleWrong = this.title.value() ? titleError(this.title.value()) : null;
    return dialogFrame(v_flex().id("issue").track_focus(this.handle).size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, this.slug ? this.issue?.title ?? this.slug : "New issue", () => this.close(),
        closed ? badge(t, "Closed", "neutral") : null))
      .child(intro(t,
        !this.hub ? "No hub yet: choose one in Coordinator's Settings."
        : this.slug ? `${this.slug}${its ? `, taken on by the group ${its}` : ""}. Start puts an agent on it in each repo not started yet, in its group, on the machine picked below.`
        : "Start has the group named below (none: the default group) take it on, and puts an agent on it in each repo there, on the machine picked below."))
      .child(v_flex().id("is-body").flex_1().min_h(0).overflow_y_scrollbar()
        // A new issue starts from what it's about; Claude drafts the rest from that.
        .when(!this.slug, (el) => el
          .child(label(t, "What's it about?"))
          .child(box(t, Editor.new(this.body).size_full()).h(110).flex_none())
          .child(h_flex().pt(8).gap(10).items_center()
            .child(button(t, "is-draft", this.busy === "draft" ? "Drafting…" : this.drafted ? "Draft again" : "Draft with Claude", (cx) => this.draft(cx), { size: "dialog" }))
            .child(words(t, this.drafted ? "Claude's draft: change anything below." : "Claude writes its name, title and body, and picks its type and priority.", { grow: true, size: "small", tone: "dim" })))
          .child(label(t, "Name"))
          .child(field(t, Input.new(this.slugInput), this.focused === "slug"))
          .when(Boolean(slugWrong), (el) => el.child(warning(t, slugWrong))))
        .child(label(t, "Title"))
        .child(field(t, Input.new(this.title), this.focused === "title"))
        .when(Boolean(titleWrong), (el) => el.child(warning(t, titleWrong)))
        .child(label(t, "Type"))
        .child(h_flex().child(segmented(t, "is-type", TYPES.map((x) => [x, x.charAt(0).toUpperCase() + x.slice(1)]), this.type, (v, cx) => { this.type = v; cx.notify(); })))
        .child(label(t, "Priority"))
        .child(h_flex().child(segmented(t, "is-priority", Object.entries(PRIORITIES).map(([n, w]) => [Number(n), w]), this.priority, (v, cx) => { this.priority = v; cx.notify(); })))
        .child(label(t, "Agents"))
        .child(h_flex().gap(12).items_center()
          .child(segmented(t, "is-leash", [["gated", "Gated"], ["free", "Free"]], this.leash, (v, cx) => { this.leash = v; cx.notify(); }))
          .child(words(t, this.leash === "gated" ? "They plan first and wait for your approval, and ask before landing." : "They plan as they see fit, and land when done.", { grow: true, size: "small", tone: "dim" })))
        .child(label(t, "Repos"))
        .child(field(t, Input.new(this.filter), this.focused === "repos"))
        .child(v_flex().id("is-repos").pt(4).children(this.repoRows(t)))
        .child(label(t, "Group"))
        .when(Boolean(taken), (el) => el.child(words(t, `${its}: it has started there, so it stays.`, { size: "small", tone: "dim" })))
        .when(!taken, (el) => el
          .child(field(t, Input.new(this.groupInput), this.focused === "group"))
          .when(Boolean(groupWrong), (el) => el.child(warning(t, groupWrong)))
          .when(!groupWrong && Boolean(typedGroup), (el) => el.child(words(t, g ? `Group ${g.name}${g.id === DEFAULT_GROUP ? "" : `: ${g.repos.join(", ") || "no repos yet"}`}${g.lead ? `, led by ${g.lead}` : ""}.` : `A new group, ${typedGroup}, made as it starts.`, { size: "small", tone: "dim" }))))
        .child(label(t, "Runs on"))
        .child(agentMachines(this.hub).length
          ? segmented(t, "is-on", agentMachines(this.hub).map((m) => [m, machineLabel(m)]), this.machineOn(), (v, cx) => { this.on = v; cx.notify(); })
          : words(t, "No machine runs agents yet: switch one on in Settings, Hub, Machines.", { size: "small", tone: "blocked" }))
        .when(Boolean(offSync([...this.chosen], this.machineOn())), (el) => el.child(warning(t, offSync([...this.chosen], this.machineOn()))))
        .when(Boolean(this.slug), (el) => el
          .child(label(t, "Description"))
          .child(box(t, Editor.new(this.body).size_full()).h(160).flex_none())))
      .child(h_flex().pt(14).gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .when(Boolean(this.issue), (el) => el.child(button(t, "is-state", closed ? "Reopen" : "Close issue", (cx) => (closed ? this.act(cx, "state", () => this.reopen()) : this.closeIssue()), { size: "dialog" })))
        .child(button(t, "is-save", this.busy === "save" ? "Saving…" : "Save", (cx) => this.act(cx, "save", () => this.save()), { size: "dialog" }))
        .when(!closed, (el) => el.child(button(t, "is-start", this.busy === "start" ? "Starting…" : "Start", (cx) => this.act(cx, "start", () => this.start()), { size: "dialog", kind: "primary" }))));
  }
}
