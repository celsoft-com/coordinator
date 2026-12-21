// An issue, new or open: its slug (its name, set once), title, type, repos and description, and the group Start puts
// its slot in; Save writes it on the hub, Start puts an agent on it in a slot of the group named (made when it's new) on
// the machine picked, Close opens the Close Prompt and Reopen reopens it. An issue names no group of its own: slots
// in any groups work on it.

import { hubState, follow } from "./hub-state.js";
import { issueOf, groupIdOf, groupOf, groupNameOf, workingOn } from "./shared/derive.js";
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Editor, EditorState } from "gpui-base";
import { fieldState, restored } from "./drafts.js";
import { openOverlay, closeOverlay, props, theme, settings as appSettings } from "herdr";
import { hub as chosenHub } from "./store.js";
import { machineLabel } from "./machine.js";
import { slugError, groupNameError, titleError, parseSlot, PRIORITIES, PRIORITY, DEFAULT_GROUP } from "./shared/shared.js";
import { draftIssue, createIssue, editIssue, reopenIssue, setLeash } from "./hub-issues.js";
import { startIssue, agentMachines, presetMachine, offSync } from "./slots.js";
import { repoName } from "./repos.js";
import { openClose } from "./feature-close.js";
import { addRepo } from "./hub-repos.js";
import { openMissingRepo, isMissingRepo, missingAdded } from "./feature-missing-repo.js";
import { words, button, field, box, segmented, badge } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, listRow, warning } from "./ui.js";
import { reportError } from "./errors.js";
import { changeFeature } from "./hub-features.js";

// Opens it: { slug } an open issue, else a new one ({ repos } preset; { slot } the slot whose Slot view made it).
export const openIssueDialog = (p) => openOverlay({ mod: "coordinator", kind: "dialog", width: 600, height: 0.85, props: { dialog: "issue", ...p } });

const short = (repo) => repo.split("/").pop();
const TYPES = ["bug", "feature", "task", "chore"];

export class IssueDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    follow(cx, () => (this.fill?.(), this.adopt()));
    const p = props() ?? {};
    // The hub keeps it; where its slots run is picked below.
    this.hub = chosenHub();
    // Where its slots start, once picked; until then the preset for its repos (on()).
    this.on = null;
    this.slug = p.slug ?? null;
    this.from = p.slot ?? null;
    this.issue = null;
    this.chosen = new Set(p.repos ?? []);
    this.error = null;
    this.busy = null;
    this.slugInput = fieldState("slug", InputState, { value: p.issue ?? "", placeholder: "issue-name" });
    // The group Start puts its slot in, typed (a new one or one there is).
    this.groupInput = fieldState("group", InputState, { value: p.group ? groupNameOf(hubState(), p.group) : "", placeholder: "the default group" });
    this.groupInput.on("change", (_e, cx) => cx.notify());
    this.title = fieldState("title", InputState, { placeholder: "What it's about, in a line" });
    this.filter = fieldState("repos", InputState, { placeholder: "Find a repo, or org/repo to add" });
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
    return fieldState("body", EditorState, { language: "markdown", value, font_family: appSettings().font_family, font_size: 12.5, syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim } });
  }

  // The issue being edited, from this copy's State: set into the form once State has it.
  load(cx) {
    const fill = () => {
      if (this.loaded || !this.slug || !hubState()) return;
      const issue = issueOf(hubState(), this.slug);
      if (!issue) return;
      this.loaded = true;
      this.issue = issue;
      if (!restored(this.title)) this.title.set_value(issue.title);
      this.type = issue.type ?? "task";
      this.priority = issue.priority ?? PRIORITY;
      this.leash = issue.leash ?? "gated";
      this.chosen = new Set([issue.repo]);
      if (!restored(this.body)) this.body = this.editor(issue.body);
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
    return (this.slug ? null : slugError(this.slugInput.value().trim())) ?? titleError(this.title.value()) ?? (!this.slug && this.chosen.size === 0 ? "Pick the repos it touches." : null);
  }

  async write() {
    const wrong = this.problem();
    if (wrong) throw new Error(wrong);
    const change = { title: this.title.value().trim(), body: this.body.value(), type: this.type, priority: this.priority };
    // A new one is made in each repo checked, its own issue there; an open one stays in its repo.
    const made = this.slug ? null : [...this.chosen].map((r) => `${r}#${this.slugInput.value().trim()}`);
    this.issue = this.slug ? await editIssue(this.slug, change) : await createIssue(this.slugInput.value().trim(), { ...change, repos: [...this.chosen] });
    this.slug = this.issue.id;
    this.made = made ?? [this.issue.id];
    for (const id of this.made) if ((this.issue.leash ?? "gated") !== this.leash) await setLeash(id, this.leash);
  }

  // One of the machines agents run on: the one picked, else the preset for the repos checked.
  machineOn() {
    return this.on ?? presetMachine(this.hub, [...this.chosen]);
  }

  // Saved, then closed: it shows in its repo's issues. A new one made from a slot's Slot view fires created for that
  // slot (its issue in the slot's repo), adding the Runbooks bound to it there.
  async save() {
    const fresh = !this.slug;
    await this.write();
    const mine = this.from && fresh ? this.made.find((id) => id.startsWith(`${parseSlot(this.from)?.repo}#`)) : null;
    if (mine) await changeFeature("runbook", this.from, { event: "created", for: mine, source: "new" });
    closeOverlay(this.overlay);
  }

  // Everything checked first (nothing saved when something's missing), then saved, then each issue made (one per repo
  // checked) started: in the group named's slot working on it already, else a new slot in that group (none: the default
  // group); closed once they're starting.
  async start() {
    const group = this.groupInput.value().trim();
    const wrong = this.problem() ?? (group ? groupNameError(group) : null);
    if (wrong) throw new Error(wrong);
    await this.write();
    const named = group ? groupIdOf(hubState() ?? {}, group) ?? group : DEFAULT_GROUP;
    for (const id of this.made) await startIssue(this.hub.development, { id }, { on: this.machineOn(), group: named });
    closeOverlay(this.overlay);
  }

  // Adds a repo to the hub's list, then checks it for the issue. One GitHub doesn't have goes to the missing-repo
  // popup, and is checked once the popup has created it (adopt).
  clone(cx, repo) {
    this.act(cx, "clone", async () => {
      try {
        await addRepo(repo);
      } catch (e) {
        if (!isMissingRepo(e)) throw e;
        this.missing = repo;
        openMissingRepo(repo);
        return;
      }
      this.checkRepo(repo);
    });
  }

  checkRepo(repo) {
    this.chosen.add(short(repo));
    this.filter.set_value("");
  }

  // The repo sent to the missing-repo popup, checked once it's on the hub's list.
  adopt() {
    if (!missingAdded(hubState(), this.missing)) return;
    this.checkRepo(this.missing);
    this.missing = null;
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
    closeOverlay(this.overlay);
  }

  repoRows(t) {
    if (this.slug && this.issue) return [div().px(10).py(8).child(words(t, `${this.issue.repo}'s issue.`, { tone: "dim" }))];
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
    const typedId = !groupWrong && typedGroup ? groupIdOf(hubState() ?? {}, typedGroup) : null;
    const g = typedId ? groupOf(hubState(), typedId) : null;
    const on = this.issue ? workingOn(this.issue).map((x) => x.slot) : [];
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
        : this.slug ? `${this.slug}${on.length ? `, worked on by ${on.join(", ")}` : ""}. Start puts an agent on it in the slot of the group named below working on it, else in a new slot there, on the machine picked below.`
        : "Made in each repo checked, its own issue there. Start puts an agent on each in a new slot in the group named below (none: the default group), on the machine picked below."))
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
        .child(field(t, Input.new(this.groupInput), this.focused === "group"))
        .when(Boolean(groupWrong), (el) => el.child(warning(t, groupWrong)))
        .when(!groupWrong && Boolean(typedGroup), (el) => el.child(words(t, g ? `Group ${g.name}${g.id === DEFAULT_GROUP ? "" : `: ${g.repos.join(", ") || "no repos yet"}`}${g.lead ? `, led by ${g.lead}` : ""}.` : `A new group, ${typedGroup}, made as it starts.`, { size: "small", tone: "dim" })))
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
