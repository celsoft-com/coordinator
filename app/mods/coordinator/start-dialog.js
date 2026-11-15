// Starting an agent on one of the hub's repos, on a track of its own (its issue made with it, for its plans and
// landing); taking on what's already there as a slot (a worktree with no space, from Repos, or a space that isn't a
// slot, from the panel); and deleting a worktree with no space. Each says what it will do before the button.

import { v_flex, h_flex, InputState, Input, Editor, EditorState } from "gpui-base";
import { closeOverlay, openOverlay, props, theme, notify, spaces, agents, settings as appSettings } from "herdr";
import { hub as chosenHub } from "./store.js";
import { trackError } from "./shared/shared.js";
import { agentMachines, presetMachine, offSync, startIssue, placeOf } from "./slots.js";
import { createIssue, editIssue } from "./hub-issues.js";
import { issueOf } from "./shared/derive.js";
import { hubState, follow } from "./hub-state.js";
import { machineLabel } from "./machine.js";
import { takeOn, takeOnRefusal, whatIs, worktreeState, deleteWorktree } from "./worktrees.js";
import { words, button, field, box, segmented } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, listRow, note, warning } from "./ui.js";

const short = (repo) => repo.split("/").pop();
const open = (props, height) => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height, props: { dialog: "start", ...props } });

// `repo` null: the repo picked in the dialog. `action`: one of the repo's actions, its task given as the first task
// and its track named for it.
export const openStart = (repo, action = null) => open({ mode: "start", repo, ...(action ? { task: action.task, track: action.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") } : {}) }, 0.7);
// A worktree with no space ({ machine, repo, path, branch }), or a space that isn't a slot ({ space: its id }).
export const openTakeOn = (target) => open({ mode: "adopt", ...target }, 300);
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
    this.track = InputState.new({ value: p.track ?? "", placeholder: "track-name" });
    this.track.on("change", (_e, cx) => cx.notify());
    const th = theme();
    this.task = EditorState.new({ language: "markdown", value: p.task ?? "", font_family: appSettings().font_family, font_size: 12.5, syntax: { keyword: th.ansi5, string: th.ansi2, comment: th.dim } });
    this.focused = null;
    this.track.on("focus", (_e, cx) => { this.focused = "track"; cx.notify(); });
    this.track.on("blur", (_e, cx) => { this.focused = null; cx.notify(); });
    this.handle = cx.focus_handle();
    this.handle.focus();
    // A space's folder, read with git on its machine (false: not in a git repo); what deleting a worktree would lose.
    if (this.space) cx.spawn(async (cx) => {
      this.worktree = (await whatIs(this.space.machine ?? null, placeOf(this.space)).catch(() => null)) ?? false;
      cx.notify();
    });
    if (this.mode === "delete") cx.spawn(async (cx) => {
      this.state = await worktreeState(this.worktree).catch((e) => ({ error: String(e?.message ?? e) }));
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
        if (said) notify({ title: said, level: "info" });
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  // An agent on the repo, on the track typed: its issue made with it (named for the track, titled by its first task)
  // or the repo brought onto the track's issue; the first task handed to its start, which it begins with.
  // One of the machines agents run on: the one picked, else the preset for its repo.
  machineOn() {
    return this.on ?? presetMachine(this.hub, this.repo ? [this.repo] : []);
  }

  async start() {
    if (!this.repo) throw new Error("Pick its repo first.");
    const track = this.track.value().trim();
    const wrong = trackError(track);
    if (wrong) throw new Error(wrong);
    const repo = short(this.repo);
    const machine = this.hub?.machine ?? null;
    const task = this.task.value().trim();
    const kept = hubState()?.issues?.[track];
    if (!kept) await createIssue(machine, track, { title: (task.split("\n")[0] || track).slice(0, 120), body: task, repos: [repo] });
    else if (!(kept.repos ?? []).includes(repo)) await editIssue(machine, track, { repos: [...(kept.repos ?? []), repo] });
    const issue = issueOf(hubState() ?? {}, track) ?? { slug: track, repos: [repo] };
    const said = await startIssue(machine, this.hub?.development ?? "~/Development", { ...issue, slug: track, repos: [repo] }, { on: this.machineOn(), task });
    return `${repo}@${track}: ${said}`;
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
    return takeOnRefusal(w);
  }

  // The worktree taken on by the hub: a space on it closed first (it moves), then it becomes its repo's slot.
  async adopt() {
    if (this.refusal) throw new Error(this.refusal);
    const slot = await takeOn(this.hub?.machine ?? null, this.worktree);
    return `${slot} taken on: Resume starts its agent.`;
  }

  // What taking on does, or why it can't.
  adoptWords() {
    const w = this.worktree;
    if (w === null) return `Reading ${placeOf(this.space)} on ${machineLabel(this.space?.machine ?? null)}…`;
    if (this.refusal) return this.refusal;
    const name = short(w.repo);
    const issue = hubState()?.issues?.[w.branch];
    return `${w.path} on ${machineLabel(w.machine)} becomes ${name}@${w.branch}${issue ? `, on issue ${w.branch} (${issue.title})` : ", with an issue of the same name"}. It moves to ~/.herdr/worktrees/${name}/${w.branch} and opens as its space, with no agent until you Resume it.`;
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
    const typed = this.track.value().trim();
    const wrong = typed ? trackError(typed) : null;
    const taken = typed && hubState()?.issues?.[typed];
    const machines = agentMachines(this.hub);
    const offsync = this.repo ? offSync([this.repo], this.machineOn()) : null;
    const title = { start: this.picking ? "Start an agent" : `Start an agent in ${short(this.repo ?? "")}`, adopt: "Take it on as a slot", delete: "Delete the worktree" }[mode];
    const said = mode === "start" ? "An agent on a track of its own. Its issue is made with it, named for the track, for its plans and its landing."
      : mode === "adopt" ? this.adoptWords() : this.deleteWords();
    const can = mode === "start" ? Boolean(this.repo) : (mode === "adopt" ? this.refusal === null : Boolean(this.state && !this.state.error));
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
        .child(label(t, "Track"))
        .child(field(t, Input.new(this.track), this.focused === "track"))
        .when(Boolean(wrong), (el) => el.child(warning(t, wrong)))
        .when(!wrong && Boolean(taken), (el) => el.child(words(t, `On issue ${typed}: ${taken?.title ?? ""}.`, { size: "small", tone: "dim" })))
        .child(label(t, "First task"))
        .child(box(t, Editor.new(this.task).size_full()).h(110).flex_none())
        // Asked only when more than one machine runs agents; with one, it starts there.
        .when(machines.length !== 1, (el) => el
          .child(label(t, "Runs on"))
          .child(machines.length
            ? segmented(t, "sd-on", machines.map((m) => [m, m]), this.machineOn(), (v, cx) => { this.on = v; cx.notify(); })
            : words(t, "No machine runs agents yet: switch one on in Settings, Hub, Machines.", { size: "small", tone: "blocked" })))
        .when(Boolean(offsync), (el) => el.child(warning(t, offsync)))))
      .when(mode !== "start", (el) => el.child(v_flex().flex_1()))
      .child(h_flex().pt(14).gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .child(button(t, "sd-cancel", "Cancel", () => this.close(), { size: "dialog" }))
        .child(button(t, "sd-go", named, (cx) => this.go(cx, work), { size: "dialog", kind: "primary", disabled: !can })));
  }
}
