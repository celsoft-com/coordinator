// Starting an agent on one of the hub's repos, as its slot in a group (the group made when it's new) working on an
// issue (made when it's new, for its plans and landing), on a branch of its own; taking on what's already there as a slot (a worktree with no space, from Repos, or a space that isn't a
// slot, from the panel); and deleting a worktree with no space. Each says what it will do before the button.

import { v_flex, h_flex, InputState, Input, Editor, EditorState } from "gpui-base";
import { closeOverlay, openOverlay, props, theme, spaces, agents, settings as appSettings } from "herdr";
import { hub as chosenHub } from "./store.js";
import { groupError, slugError, branchError } from "./shared/shared.js";
import { agentMachines, presetMachine, offSync, startIssue, placeOf } from "./slots.js";
import { createIssue, editIssue } from "./hub-issues.js";
import { createGroup, addToGroup } from "./hub-groups.js";
import { issueOf } from "./shared/derive.js";
import { hubState, follow } from "./hub-state.js";
import { machineLabel } from "./machine.js";
import { takeOn, takeOnRefusal, whatIs, worktreeState, deleteWorktree } from "./worktrees.js";
import { words, button, field, box, segmented } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, listRow, note, warning } from "./ui.js";
import { post } from "./notices.js";
import { reportError } from "./errors.js";

const short = (repo) => repo.split("/").pop();
const open = (props, height) => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height, props: { dialog: "start", ...props } });

// `repo` null: the repo picked in the dialog. `action`: one of the repo's actions, its task given as the first task
// and its issue named for it. `group`: the group it starts in, preset.
export const openStart = (repo, action = null, group = null) => open({ mode: "start", repo, ...(group ? { group } : {}), ...(action ? { task: action.task, issue: action.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") } : {}) }, 0.8);
// A worktree with no space ({ machine, repo, path, branch }), or a space that isn't a slot ({ space: its id }).
export const openTakeOn = (target) => open({ mode: "adopt", ...target }, 380);
export const openDeleteWorktree = (worktree) => open({ mode: "delete", worktree }, 280);

export class StartDialog {
  constructor(_view, cx) {
    follow(cx);
    const p = props() ?? {};
    this.mode = p.mode ?? "start";
    this.hub = chosenHub();
    // Where it starts, once picked; until then the preset for its repo (machineOn()).
    this.on = null;
    this.repo = p.repo ?? null;
    // Opened with no repo (the panel's +): one picked from the hub's repos, found by typing.
    this.picking = this.mode === "start" && !this.repo;
    this.filter = InputState.new({ placeholder: "Find a repo" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.filter.on("focus", (_e, cx) => { this.focused = "repo"; cx.notify(); });
    this.filter.on("blur", (_e, cx) => { this.focused = null; cx.notify(); });
    this.worktree = p.worktree ?? null;
    this.space = p.space ? spaces().find((s) => s.id === p.space) ?? null : null;
    this.state = null;
    this.error = null;
    this.busy = false;
    // Its group, issue and branch, typed (each new or one there is); a worktree taken on goes into the group typed.
    this.group = InputState.new({ value: p.group ?? (this.mode === "adopt" ? p.worktree?.branch ?? "" : ""), placeholder: "group-name" });
    this.issue = InputState.new({ value: p.issue ?? "", placeholder: "issue-name" });
    this.branch = InputState.new({ value: "", placeholder: "its issue's name" });
    for (const [id, input] of [["group", this.group], ["issue", this.issue], ["branch", this.branch]]) {
      input.on("change", (_e, cx) => cx.notify());
      input.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
      input.on("blur", (_e, cx) => { this.focused = null; cx.notify(); });
    }
    const th = theme();
    this.task = EditorState.new({ language: "markdown", value: p.task ?? "", font_family: appSettings().font_family, font_size: 12.5, syntax: { keyword: th.ansi5, string: th.ansi2, comment: th.dim } });
    this.focused = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    // A space's folder, read with git on its machine (false: not in a git repo); what deleting a worktree would lose.
    if (this.space) cx.spawn(async (cx) => {
      this.worktree = (await whatIs(this.space.machine ?? null, placeOf(this.space)).catch(() => null)) ?? false;
      // Its group named for its branch until the user names another.
      if (this.worktree?.branch && !this.group.value().trim()) this.group.set_value(this.worktree.branch);
      cx.notify();
    });
    if (this.mode === "delete") cx.spawn(async (cx) => {
      this.state = await worktreeState(this.worktree).catch((e) => (reportError("start dialog", e), { error: String(e?.message ?? e) }));
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  // Runs one of its actions, showing what failed and staying open; closes once done.
  go(cx, work) {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const said = await work();
        if (said) post({ title: said, level: "info" });
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
        reportError("start dialog", e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  // One of the machines agents run on: the one picked, else the preset for its repo.
  machineOn() {
    return this.on ?? presetMachine(this.hub, this.repo ? [this.repo] : []);
  }

  // What's wrong with the group, issue or branch typed, or null.
  get wrong() {
    const branch = this.branch.value().trim();
    return groupError(this.group.value().trim()) ?? slugError(this.issue.value().trim()) ?? (branch ? branchError(branch) : null);
  }

  // An agent on the repo, as its slot in the group typed (made when it's new, the repo put in it), working on the issue
  // typed (made when it's new, titled by its first task; the repo brought onto it, and taken on by the group), on the
  // branch typed (else the issue's name) when its slot is new; the first task handed to its start, which it begins with.
  async start() {
    if (!this.repo) throw new Error("Pick its repo first.");
    if (this.wrong) throw new Error(this.wrong);
    const group = this.group.value().trim();
    const slug = this.issue.value().trim();
    const branch = this.branch.value().trim() || slug;
    const repo = short(this.repo);
    const task = this.task.value().trim();
    const state = hubState() ?? {};
    const g = state.groups?.[group];
    if (!g) await createGroup(group, { repos: [repo], branches: { [repo]: branch } });
    else if (!(g.repos ?? []).includes(repo)) await addToGroup(group, repo, branch);
    const kept = state.issues?.[slug];
    if (!kept) await createIssue(slug, { title: (task.split("\n")[0] || slug).slice(0, 120), body: task, repos: [repo] });
    else if (!(kept.repos ?? []).includes(repo)) await editIssue(slug, { repos: [...(kept.repos ?? []), repo] });
    const issue = issueOf(hubState() ?? {}, slug) ?? { slug, repos: [repo] };
    const said = await startIssue(this.hub?.development ?? "~/Development", { ...issue, slug, repos: [repo] }, { on: this.machineOn(), task, group, branch });
    return `${repo}@${group}: ${said}`;
  }

  // What the group, issue and branch typed mean: the group's repos or that it's new; the issue's title or that it's
  // new; the slot's branch, kept when it's there already.
  startWords() {
    const state = hubState() ?? {};
    const group = this.group.value().trim();
    const slug = this.issue.value().trim();
    const repo = this.repo ? short(this.repo) : null;
    const g = group && !groupError(group) ? state.groups?.[group] : null;
    const i = slug && !slugError(slug) ? state.issues?.[slug] : null;
    const kept = repo && g ? state.slots?.[`${repo}@${group}`]?.branch : null;
    return [
      group && !groupError(group) ? (g ? `Group ${group}: ${(g.repos ?? []).join(", ") || "no repos yet"}.` : `A new group, ${group}.`) : null,
      slug && !slugError(slug) ? (i ? `On issue ${slug}: ${i.title}${i.group && i.group !== group ? `, taken on by ${i.group}` : ""}.` : `A new issue, ${slug}, titled by its first task.`) : null,
      kept ? `Its slot is on ${kept} already.` : null,
    ].filter(Boolean).join(" ");
  }

  // Why what's to be taken on can't be, or null when it can; undefined while its folder is still being read.
  get refusal() {
    const w = this.worktree;
    if (w === null) return undefined;
    if (w === false) return `${placeOf(this.space)} isn't in a git repo: only a worktree of one of the hub's repos can be a slot.`;
    if (w.main) return `${w.path} is ${short(w.repo)}'s main checkout: a slot has a worktree of its own. Start an agent on ${short(w.repo)} from Repos instead.`;
    if (!(hubState()?.repos ?? []).includes(w.repo)) return `${w.repo} isn't on the hub's list of repos: add it in Repos first.`;
    if (this.space && agents().some((a) => a.space === this.space.id))
      return "A program is running in it: end it first. Its worktree moves into the slot's place, and a Claude there couldn't carry its conversation over.";
    return takeOnRefusal(w, this.group.value().trim());
  }

  // The worktree taken on by the hub: a space on it closed first (it moves), then it becomes its repo's slot.
  async adopt() {
    if (this.refusal) throw new Error(this.refusal);
    const slot = await takeOn(this.worktree, this.group.value().trim());
    return `${slot} taken on: Resume starts its agent.`;
  }

  // What taking on does, or why it can't.
  adoptWords() {
    const w = this.worktree;
    if (w === null) return `Reading ${placeOf(this.space)} on ${machineLabel(this.space?.machine ?? null)}…`;
    if (this.refusal) return this.refusal;
    const name = short(w.repo);
    const group = this.group.value().trim();
    const g = hubState()?.groups?.[group];
    return `${w.path} on ${machineLabel(w.machine)} becomes ${name}@${group}, on its branch ${w.branch}, in ${g ? `the group ${group}` : `a new group, ${group}`}. It moves to ~/.herdr/worktrees/${name}/${group} and opens as its space, with no agent until you Resume it.`;
  }

  // What deleting does, and what would be lost.
  deleteWords() {
    const w = this.worktree;
    const s = this.state;
    const lost = !s ? "Looking at what it holds…"
      : s.error ? s.error
      : s.gone ? "It's gone already."
      : s.dirty || s.unpushed ? `${[s.dirty ? `${s.dirty} uncommitted file${s.dirty > 1 ? "s" : ""}` : null, s.unpushed ? `${s.unpushed} commit${s.unpushed > 1 ? "s" : ""} on no remote` : null].filter(Boolean).join(" and ")} will be lost.`
      : "Nothing in it is unsaved or unpushed.";
    return `${w.path} on ${machineLabel(w.machine)}, and its branch ${w.branch ?? "(none)"}. ${lost}`;
  }

  // The hub's repos matching what's typed, the one picked among them.
  repoRows(t) {
    const q = this.filter.value().trim().toLowerCase();
    const repos = hubState()?.repos ?? [];
    const shown = repos.filter((r) => r === this.repo || (q && r.toLowerCase().includes(q)));
    const rows = shown.map((r) => listRow(t, `sd-r-${r}`, {
      icon: r === this.repo ? "frame/settings/check.svg" : "mods/workspace-chrome/branch.svg", name: short(r), detail: r, selected: r === this.repo,
      onClick: (cx) => { this.repo = r; cx.notify(); },
    }));
    if (!rows.length) rows.push(note(t, repos.length ? "Type to find its repo." : "The hub has no repos yet: add one in Repos."));
    return rows;
  }

  render(t) {
    const mode = this.mode;
    const wrong = [this.group, this.issue, this.branch].some((i) => i.value().trim()) ? this.wrong : null;
    const machines = agentMachines(this.hub);
    const offsync = this.repo ? offSync([this.repo], this.machineOn()) : null;
    const title = { start: this.picking ? "Start an agent" : `Start an agent in ${short(this.repo ?? "")}`, adopt: "Take it on as a slot", delete: "Delete the worktree" }[mode];
    const said = mode === "start" ? "An agent as its repo's slot in a group, working on an issue, on a branch of its own. A new group or issue is made with it."
      : mode === "adopt" ? this.adoptWords() : this.deleteWords();
    const can = mode === "start" ? Boolean(this.repo) && !this.wrong : (mode === "adopt" ? this.refusal === null : Boolean(this.state && !this.state.error));
    const work = mode === "start" ? () => this.start() : mode === "adopt" ? () => this.adopt() : async () => {
      await deleteWorktree(this.worktree, this.state);
      return `Deleted ${this.worktree.path}.`;
    };
    const named = this.busy ? { start: "Starting…", adopt: "Taking it on…", delete: "Deleting…" }[mode] : { start: "Start", adopt: "Take it on", delete: "Delete" }[mode];
    return dialogFrame(v_flex().id("start").track_focus(this.handle).size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, title, () => this.close()))
      .child(intro(t, said))
      .when(mode === "start", (el) => el.child(v_flex().id("sd-body").flex_1().min_h(0).overflow_y_scrollbar()
        .when(this.picking, (el) => el
          .child(label(t, "Repo"))
          .child(field(t, Input.new(this.filter), this.focused === "repo"))
          .child(v_flex().id("sd-repos").pt(4).children(this.repoRows(t))))
        .child(label(t, "Group"))
        .child(field(t, Input.new(this.group), this.focused === "group"))
        .child(label(t, "Issue"))
        .child(field(t, Input.new(this.issue), this.focused === "issue"))
        .child(label(t, "Branch"))
        .child(field(t, Input.new(this.branch), this.focused === "branch"))
        .when(Boolean(wrong), (el) => el.child(warning(t, wrong)))
        .when(!wrong && Boolean(this.startWords()), (el) => el.child(words(t, this.startWords(), { size: "small", tone: "dim" })))
        .child(label(t, "First task"))
        .child(box(t, Editor.new(this.task).size_full()).h(110).flex_none())
        // Asked only when more than one machine runs agents; with one, it starts there.
        .when(machines.length !== 1, (el) => el
          .child(label(t, "Runs on"))
          .child(machines.length
            ? segmented(t, "sd-on", machines.map((m) => [m, machineLabel(m)]), this.machineOn(), (v, cx) => { this.on = v; cx.notify(); })
            : words(t, "No machine runs agents yet: switch one on in Settings, Hub, Machines.", { size: "small", tone: "blocked" })))
        .when(Boolean(offsync), (el) => el.child(warning(t, offsync)))))
      .when(mode === "adopt", (el) => el.child(v_flex().pt(8)
        .child(label(t, "Group"))
        .child(field(t, Input.new(this.group), this.focused === "group"))))
      .when(mode !== "start", (el) => el.child(v_flex().flex_1()))
      .child(h_flex().pt(14).gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .child(button(t, "sd-cancel", "Cancel", () => this.close(), { size: "dialog" }))
        .child(button(t, "sd-go", named, (cx) => this.go(cx, work), { size: "dialog", kind: "primary", disabled: !can })));
  }
}
