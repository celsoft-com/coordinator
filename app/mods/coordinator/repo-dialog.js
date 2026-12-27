// One of the hub's repos, opened from its gear in Repos: how it lands (the user's choices, kept on the hub), its
// secrets, what has landed, and Remove from the hub's list.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { fieldState, restored } from "./drafts.js";
import { closeOverlay, openOverlay, props } from "herdr";
import { openLink } from "./machine.js";
import { addRepo, setRepoSetting } from "./hub-repos.js";
import { whatsTied, removeRepo, worktreeLines } from "./removal.js";
import { repoSettingsOf, actionsOf } from "./shared/derive.js";
import { hubState, follow } from "./hub-state.js";
import { SecretsEditor } from "./secrets-view.js";
import { words, button, link, field, toggle, segmented } from "./ui-controls.js";
import { openStart } from "./start-dialog.js";
import { dialogFrame, dialogHeader, intro, label, note, panelRow, decision } from "./ui.js";
import { reportError } from "./errors.js";
import { repoName } from "./repos.js";
import { openMissingRepo, isMissingRepo, missingAdded } from "./feature-missing-repo.js";

const SCRIPTS = [
  ["pre_land", "Before landing", "Runs in the slot's worktree once its checks pass; a failure refuses the landing."],
  ["during_land", "During landing", "Runs in the main checkout every few minutes while its PR is open."],
  ["post_land", "After landing", "Runs in the main checkout once the work is on the default branch."],
];
const FROM = { yours: "yours", repo: "the repo's", default: "default" };

export const openRepoDialog = (repo) => openOverlay({ mod: "coordinator", kind: "dialog", width: 640, height: 0.8, props: { dialog: "repo", repo } });

export class RepoDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    follow(cx, () => this.fill());
    this.repo = props()?.repo ?? "";
    this.name = this.repo.split("/").pop();
    this.error = null;
    this.busy = null;
    this.focused = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.secrets = new SecretsEditor("rd-secrets");
    this.secrets.load(cx, this.name);
    this.inputs = {};
    for (const [key] of [...SCRIPTS, ["during_every"]]) this.inputs[key] = this.input(`rd-${key}`, key === "during_every" ? "2" : "path/in/the/repo", (cx) => this.save(cx, key));
    this.fill();
  }

  // Its settings as the hub's State has them (the user's own over the repo's over the defaults); null before
  // State, or while the repo's own are broken (settingsError says how).
  get settings() {
    const s = hubState() ? repoSettingsOf(hubState(), this.name) : null;
    return s?.error ? null : s;
  }
  get settingsError() {
    return hubState() ? repoSettingsOf(hubState(), this.name).error ?? null : null;
  }

  // Its fields filled from its settings once they're here, never again while open (what's typed stays).
  fill() {
    const s = this.settings;
    if (this.filled || !s) return;
    this.filled = true;
    for (const [key, input] of Object.entries(this.inputs)) if (!restored(input)) input.set_value(s.from[key] === "default" ? "" : String(s[key] ?? ""));
  }

  // The repo's Change Summaries from State, newest first.
  get changes() {
    return [...(hubState()?.changes?.[this.name] ?? [])].reverse();
  }


  input(id, placeholder, submit) {
    const s = fieldState(id, InputState, { placeholder });
    s.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; this.save(cx, id.slice(3)); cx.notify(); });
    s.on("submit", (_e, cx) => submit(cx));
    return s;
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
        reportError("repo dialog", e);
      }
      this.busy = null;
      cx.notify();
    });
  }

  save(cx, key, value) {
    const s = this.settings;
    if (!s) return;
    const v = value !== undefined ? value : this.inputs[key].value().trim() || null;
    const now = s.from[key] === "yours" ? s[key] : null;
    if (value === undefined && String(v ?? "") === String(now ?? "")) return;
    this.act(cx, "Saving…", async () => {
      await setRepoSetting(this.name, key, key === "during_every" && v !== null ? Number(v) : v);
    });
  }

  // Remove: what it would take read first (its slots' and other worktrees on the machines), then decided below.
  remove(cx) {
    this.act(cx, "Looking at what's tied to it…", async () => {
      const found = await whatsTied({ repo: this.name });
      if (found.live.length) throw new Error(`Agents are still running in its slots: ${found.live.join(", ")}. Stop them first.`);
      this.removal = found;
    });
  }

  // Taken off the hub's list as decided: its worktrees removed too, or left on their machines.
  confirmRemove(cx, remove) {
    this.act(cx, "Removing…", async () => {
      await removeRepo(this.repo, this.removal, { remove });
      this.close();
    });
  }

  // What taking it off the list would take with it, and the choices.
  removalPrompt(t) {
    const found = this.removal;
    const issues = Object.keys(hubState()?.issues?.[this.name] ?? {});
    const landed = (hubState()?.changes?.[this.name] ?? []).length;
    const work = found.slots.length + found.worktrees.length > 0;
    const cancel = button(t, "rd-remove-cancel", "Cancel", (cx) => { this.removal = null; cx.notify(); });
    return decision(t, "rd-removal", {
      title: `Take ${this.name} off the hub's list?`,
      lines: [
        issues.length ? `Its ${issues.length > 1 ? `${issues.length} issues go` : "issue goes"} with it: ${issues.join(", ")}.` : null,
        landed ? `Its ${landed} landed change${landed > 1 ? "s go" : " goes"} from Coordinator's history (the commits stay on GitHub).` : null,
        ...worktreeLines(found),
      ].filter(Boolean),
      about: work
        ? "Remove its worktrees too (uncommitted files are lost; each branch stays in the repo there), or leave them on their machines. Its clones stay."
        : "Its clones stay on their machines.",
      buttons: work
        ? [button(t, "rd-remove-all", "Remove worktrees too", (cx) => this.confirmRemove(cx, true), { kind: "primary" }), button(t, "rd-remove-leave", "Leave them there", (cx) => this.confirmRemove(cx, false)), cancel]
        : [button(t, "rd-remove-go", "Remove", (cx) => this.confirmRemove(cx, false), { kind: "primary" }), cancel],
    });
  }

  body(t) {
    const s = this.settings;
    if (!s) return note(t, this.settingsError ?? this.error ?? "Reading…");
    const land = s.from.land === "yours" ? s.land : "repo";
    const titled = (title, control, about, first = false) => v_flex().w_full()
      .child(label(t, title, { first }))
      .child(control)
      .when(Boolean(about), (el) => el.child(div().pt(4).child(words(t, about, { size: "meta", tone: "dim" }))));
    return v_flex().w_full()
      .child(titled("Lands by", segmented(t, "rd-land", [["repo", s.from.land === "yours" ? "Repo's" : `Repo's (${s.land})`], ["push", "Push"], ["pr", "PR"]], land, (v, cx) => this.save(cx, "land", v === "repo" ? null : v)),
        s.land === "push" ? "Its work is pushed to the default branch." : "Its work opens a pull request, watched until it merges.", true))
      .when(s.land === "pr", (el) => el
        .child(titled("Open PRs as drafts", toggle(t, "rd-draft-prs", s.draft_prs, (_e, cx) => this.save(cx, "draft_prs", !s.draft_prs)),
          s.draft_prs ? "Each PR opens as a draft and waits for your Mark ready." : "Each PR opens ready for review."))
        .child(titled("Catches up by", segmented(t, "rd-catch-up", [["repo", s.from.catch_up === "yours" ? "Repo's" : `Repo's (${s.catch_up})`], ["rebase", "Rebase"], ["merge", "Merge"]], s.from.catch_up === "yours" ? s.catch_up : "repo", (v, cx) => this.save(cx, "catch_up", v === "repo" ? null : v)),
          s.catch_up === "merge" ? "A conflict waits for your Resolve conflicts, then its agent merges the base branch in. Never force-pushed." : "A conflict has its agent rebase onto the base branch and force-push the PR's.")))
      .children(SCRIPTS.map(([key, title, about]) => titled(`${title}${s[key] ? ` · ${FROM[s.from[key]]}` : ""}`, field(t, Input.new(this.inputs[key]), this.focused === `rd-${key}`), about)))
      .child(titled("Every (minutes)", field(t, Input.new(this.inputs.during_every), this.focused === "rd-during_every").w(80), `While its PR is open: ${s.during_every} minutes, ${FROM[s.from.during_every]}.`))
      .child(titled("Default skills", toggle(t, "rd-defaults", s.defaults, (_e, cx) => this.save(cx, "defaults", !s.defaults)),
        s.defaults ? "Its agents get the Default skills Coordinator ships, before what their profiles pick." : "Its agents get only what their profiles pick."))
      .child(div().pt(16).child(this.secrets.render(t)))
      .child(label(t, "Landed"))
      .children((this.changes ?? []).length ? this.changes.slice(0, 12).map((c) => panelRow(t, `rd-change-${c.n}`, {
        name: c.title,
        detail: [c.at.slice(0, 10), c.slot.split("@")[1]].filter(Boolean).join(" · "),
        onClick: c.link ? () => openLink(c.link) : null,
      })) : [note(t, "Nothing has landed through Coordinator yet.")])
      .child(this.removal
        ? this.removalPrompt(t)
        : h_flex().pt(16).child(link(t, "rd-remove", "Remove from the hub's list", (_e, cx) => this.remove(cx))));
  }

  // Its actions (from the profiles on for it): each opens Start an agent on it, given the action's task and a group
  // named for it, to start as is or change first.
  actionsRow(t) {
    const actions = hubState() ? actionsOf(hubState(), [this.name]) : [];
    if (!actions.length) return null;
    return h_flex().gap(8).items_center().flex_wrap()
      .children(actions.map((a, n) => button(t, `rd-action-${n}`, a.label, () => openStart(this.repo, a))));
  }

  render(t) {
    return dialogFrame(v_flex().id("repo").track_focus(this.handle).size_full().min_w(0).p(18).gap(10), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, this.name, () => this.close(), this.busy ? words(t, this.busy, { size: "meta", tone: "dim" }) : null))
      .child(intro(t, `${this.repo}: how its work lands, its secrets, and what has landed. Kept on the hub.`))
      .when(Boolean(this.actionsRow(t)), (el) => el.child(this.actionsRow(t)))
      .child(v_flex().id("rd-body").w_full().flex_1().min_h(0).overflow_y_scrollbar().child(this.body(t)))
      .when(Boolean(this.error && this.settings), (el) => el.child(words(t, this.error, { size: "small", tone: "blocked" })));
  }
}

export const openAddRepo = () => openOverlay({ mod: "coordinator", kind: "dialog", width: 480, height: 230, props: { dialog: "repo-add" } });

// A repo added to the hub's list, from Repos' +: org/repo or its GitHub URL.
export class AddRepoDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.error = null;
    this.busy = false;
    this.focused = true;
    this.draft = fieldState("repo", InputState, { placeholder: "org/repo or its GitHub URL" });
    this.draft.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.draft.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.draft.on("submit", (_e, cx) => this.add(cx));
    this.draft.on("change", (_e, cx) => { this.error = null; cx.notify(); });
    this.draft.focus();
    // The repo sent to the missing-repo popup: once it's on the hub's list (created there), this is done.
    this.missing = null;
    follow(cx, () => {
      if (missingAdded(hubState(), this.missing)) this.close();
    });
  }

  close() {
    closeOverlay(this.overlay);
  }

  add(cx) {
    const typed = this.draft.value().trim();
    if (!typed || this.busy) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await addRepo(typed);
        this.close();
      } catch (e) {
        if (isMissingRepo(e)) {
          this.missing = repoName(typed);
          openMissingRepo(this.missing);
        } else {
          this.error = String(e?.message ?? e);
          reportError("repo dialog", e);
        }
      }
      this.busy = false;
      cx.notify();
    });
  }

  render(t) {
    const typed = Boolean(this.draft.value().trim());
    return dialogFrame(v_flex().id("repo-add").size_full().min_h(0).p(18).gap(10), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, "Add a repo", () => this.close()))
      .child(intro(t, "Added to the hub's list. It's cloned where work needs it."))
      .child(field(t, Input.new(this.draft), this.focused))
      .child(div().flex_1())
      .child(h_flex().gap(8).items_center()
        .child(words(t, this.error ?? "", { grow: true, size: "small", tone: "blocked" }))
        .child(button(t, "ra-cancel", "Cancel", () => this.close(), { size: "dialog" }))
        .child(button(t, "ra-add", this.busy ? "Adding…" : "Add", (cx) => this.add(cx), { size: "dialog", kind: "primary", disabled: !typed || this.busy })));
  }
}
