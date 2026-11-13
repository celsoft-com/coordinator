// Start an agent on one of the hub's repos, on a track of its own (its issue made with it, for its plans and
// landing); or take on what's already there as a slot (a worktree, with or without a Claude running in it).
// SAMPLE: drawn for the user to judge; nothing here acts yet.

import { v_flex, h_flex, InputState, Input, Editor, EditorState } from "gpui-base";
import { closeOverlay, openOverlay, props, theme, notify, settings as appSettings } from "herdr";
import { hub as chosenHub } from "./store.js";
import { trackError } from "./shared.js";
import { agentMachines, presetMachine, startIssue } from "./slots.js";
import { createIssue, editIssue } from "./hub-issues.js";
import { issueOf } from "./derive.js";
import { hubState, follow } from "./hub-state.js";
import { words, button, field, box, segmented, badge } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, warning } from "./ui.js";

const short = (repo) => repo.split("/").pop();

// `action`: one of the repo's actions, its task given as the first task and its track named for it.
export const openStart = (repo, action = null) => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height: 0.7, props: { dialog: "start", mode: "start", repo, ...(action ? { task: action.task, track: action.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") } : {}) } });
export const openTakeOn = (found) => openOverlay({ mod: "coordinator", kind: "dialog", width: 560, height: 0.6, props: { dialog: "start", mode: "adopt", ...found } });

const SAMPLE = () => notify({ title: "Sample", body: "Not wired yet: this is how it would look.", level: "info" });

export class StartDialog {
  constructor(_view, cx) {
    follow(cx);
    const p = props() ?? {};
    this.mode = p.mode ?? "start";
    this.hub = chosenHub();
    this.on = p.machine ?? presetMachine(this.hub);
    this.repo = p.repo ?? null;
    // Taking on: where it is, and whether a Claude runs there.
    this.folder = p.folder ?? null;
    this.claude = Boolean(p.claude);
    // Taking on: its repo and track as the worktree names them (~/.herdr/worktrees/<repo>/<track>), or as given.
    const named = /\/worktrees\/([^/]+)\/([^/]+)\/?$/.exec(this.folder ?? "");
    this.repo ??= named ? (hubState()?.repos ?? []).find((r) => short(r) === named[1]) ?? null : null;
    this.trackName = p.track && p.mode === "adopt" && p.repo ? p.track : named?.[2] ?? null;
    this.known = this.mode === "adopt" && Boolean(this.repo && this.trackName);
    this.track = InputState.new({ value: p.track ?? "", placeholder: "track-name" });
    this.track.on("change", (_e, cx) => cx.notify());
    const th = theme();
    this.task = EditorState.new({ language: "markdown", value: p.task ?? "", font_family: appSettings().font_family, font_size: 12.5, syntax: { keyword: th.ansi5, string: th.ansi2, comment: th.dim } });
    this.focused = null;
    this.track.on("focus", (_e, cx) => { this.focused = "track"; cx.notify(); });
    this.track.on("blur", (_e, cx) => { this.focused = null; cx.notify(); });
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  // Its issue, when its track has one; else one is made, named for the track.
  get issueNote() {
    const i = hubState()?.issues?.[this.trackName];
    return i ? `, on issue ${this.trackName} (${i.title})` : `, with an issue of the same name`;
  }

  close() {
    closeOverlay();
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
  // or the repo brought onto the track's issue; the first task kept for the agent, which starts with it.
  async start() {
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
    const said = await startIssue(machine, this.hub?.development ?? "~/Development", { ...issue, slug: track, repos: [repo] }, { on: this.on, task });
    return `${repo}@${track}: ${said}`;
  }

  render(t) {
    const start = this.mode === "start";
    const typed = this.track.value().trim();
    const wrong = typed ? trackError(typed) : null;
    const taken = typed && hubState()?.issues?.[typed];
    return dialogFrame(v_flex().id("start").track_focus(this.handle).size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, start ? `Start an agent in ${short(this.repo ?? "")}` : "Take it on as a slot", () => this.close(), start ? null : badge(t, "Sample", "warning")))
      .child(intro(t, start
        ? "An agent on a track of its own. Its issue is made with it, named for the track, for its plans and its landing."
        : this.known
          ? `${short(this.repo)}'s worktree on ${this.trackName}, on ${this.on}, becomes its slot ${short(this.repo)}@${this.trackName}${this.issueNote}. ${this.claude ? "Its Claude restarts as the slot's agent, carrying on its conversation, with the bus and its profiles." : "It has no agent until you Resume it."}`
          : `${this.folder} on ${this.on}: its repo and branch are read from git there, and it becomes that repo's slot on the branch's track. A folder that isn't a worktree of one of the hub's repos can't be taken on, and says so.`))
      .when(start, (el) => el.child(v_flex().id("sd-body").flex_1().min_h(0).overflow_y_scrollbar()
        .child(label(t, "Track"))
        .child(field(t, Input.new(this.track), this.focused === "track"))
        .when(Boolean(wrong), (el) => el.child(warning(t, wrong)))
        .when(!wrong && Boolean(taken), (el) => el.child(words(t, `On issue ${typed}: ${taken?.title ?? ""}.`, { size: "small", tone: "dim" })))
        .child(label(t, "First task"))
        .child(box(t, Editor.new(this.task).size_full()).h(110).flex_none())
        .child(label(t, "Runs on"))
        .child(agentMachines(this.hub).length
          ? segmented(t, "sd-on", agentMachines(this.hub).map((m) => [m, m]), this.on, (v, cx) => { this.on = v; cx.notify(); })
          : words(t, "No machine runs agents yet: switch one on in Settings, Hub, Machines.", { size: "small", tone: "blocked" }))))
      .when(!start, (el) => el.child(v_flex().flex_1()))
      .child(h_flex().pt(14).gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .child(button(t, "sd-cancel", "Cancel", () => this.close(), { size: "dialog" }))
        .child(button(t, "sd-go", this.busy ? (start ? "Starting…" : "Taking it on…") : start ? "Start" : "Take it on", (cx) => (start ? this.go(cx, () => this.start()) : SAMPLE()), { size: "dialog", kind: "primary" })));
  }
}
