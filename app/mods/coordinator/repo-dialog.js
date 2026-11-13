// One of the hub's repos, opened from its gear in Repos: how it lands (the user's choices, kept on the hub), its
// secrets, what has landed, and Remove from the hub's list.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { closeOverlay, openOverlay, props, setShared } from "herdr";
import { hubs } from "./store.js";
import { openLink } from "./machine.js";
import { addRepo, removeRepo, repoSettingsOf, setRepoSetting, changesOf } from "./hub-repos.js";
import { SecretsEditor } from "./secrets-view.js";
import { dialogHeader, intro, label, note, link, segmented, field, panelRow, primary, secondary, toggle } from "./ui.js";

const SCRIPTS = [
  ["pre_land", "Before landing", "Runs in the slot's worktree once its checks pass; a failure refuses the landing."],
  ["during_land", "During landing", "Runs in the main checkout every few minutes while its PR is open."],
  ["post_land", "After landing", "Runs in the main checkout once the work is on the default branch."],
];
const FROM = { yours: "yours", repo: "the repo's", default: "default" };

// Told when the hub's list changes here, so Repos reads it again at once.
export const REPOS_CHANGED = "coordinator.repos-changed";

export const openRepoDialog = (repo) => openOverlay({ mod: "coordinator", kind: "dialog", width: 640, height: 0.8, props: { dialog: "repo", repo } });

export class RepoDialog {
  constructor(_view, cx) {
    this.repo = props()?.repo ?? "";
    this.name = this.repo.split("/").pop();
    this.machine = hubs()[0]?.machine ?? null;
    this.settings = null;
    this.changes = null;
    this.error = null;
    this.busy = null;
    this.focused = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.secrets = new SecretsEditor("rd-secrets");
    this.secrets.load(cx, this.machine, this.name);
    this.inputs = {};
    for (const [key] of [...SCRIPTS, ["during_every"]]) this.inputs[key] = this.input(`rd-${key}`, key === "during_every" ? "2" : "path/in/the/repo", (cx) => this.save(cx, key));
    cx.spawn(async (cx) => {
      try {
        const [settings, changes] = await Promise.all([repoSettingsOf(this.machine, this.name), changesOf(this.machine, this.name).catch(() => [])]);
        this.settings = settings;
        this.changes = changes;
        for (const [key, input] of Object.entries(this.inputs)) input.set_value(settings.from[key] === "default" ? "" : String(settings[key] ?? ""));
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  input(id, placeholder, submit) {
    const s = InputState.new({ placeholder });
    s.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; this.save(cx, id.slice(3)); cx.notify(); });
    s.on("submit", (_e, cx) => submit(cx));
    return s;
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
      await setRepoSetting(this.machine, this.name, key, key === "during_every" && v !== null ? Number(v) : v);
      this.settings = await repoSettingsOf(this.machine, this.name);
    });
  }

  remove(cx) {
    this.act(cx, "Removing…", async () => {
      await removeRepo(this.machine, this.repo);
      setShared(REPOS_CHANGED, Date.now());
      this.close();
    });
  }

  body(t) {
    const s = this.settings;
    if (!s) return note(t, this.error ?? "Reading…");
    const land = s.from.land === "yours" ? s.land : "repo";
    const titled = (title, control, about, first = false) => v_flex().w_full()
      .child(label(t, title, { first }))
      .child(control)
      .when(Boolean(about), (el) => el.child(div().pt(4).text_size(11.5).line_height("16px").text_color(t.dim).child(about)));
    return v_flex().w_full()
      .child(titled("Lands by", segmented(t, "rd-land", [["repo", s.from.land === "yours" ? "Repo's" : `Repo's (${s.land})`], ["push", "Push"], ["pr", "PR"]], land, (v, cx) => this.save(cx, "land", v === "repo" ? null : v)),
        s.land === "push" ? "Its work is pushed to the default branch." : "Its work opens a pull request, watched until it merges.", true))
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
      .child(h_flex().pt(16).child(link(t, "rd-remove", "Remove from the hub's list", (_e, cx) => this.remove(cx))));
  }

  render(t) {
    return v_flex().id("repo").track_focus(this.handle).size_full().min_w(0).p(18).gap(10).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, this.name, () => this.close(), this.busy ? div().text_size(11.5).text_color(t.dim).child(this.busy) : null))
      .child(intro(t, `${this.repo}: how its work lands, its secrets, and what has landed. Kept on the hub.`))
      .child(v_flex().id("rd-body").w_full().flex_1().min_h(0).overflow_y_scrollbar().child(this.body(t)))
      .when(Boolean(this.error && this.settings), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)));
  }
}

export const openAddRepo = () => openOverlay({ mod: "coordinator", kind: "dialog", width: 480, height: 230, props: { dialog: "repo-add" } });

// A repo added to the hub's list, from Repos' +: org/repo or its GitHub URL.
export class AddRepoDialog {
  constructor(_view, cx) {
    this.machine = hubs()[0]?.machine ?? null;
    this.error = null;
    this.busy = false;
    this.focused = true;
    this.draft = InputState.new({ placeholder: "org/repo or its GitHub URL" });
    this.draft.on("focus", (_e, cx) => { this.focused = true; cx.notify(); });
    this.draft.on("blur", (_e, cx) => { this.focused = false; cx.notify(); });
    this.draft.on("submit", (_e, cx) => this.add(cx));
    this.draft.on("change", (_e, cx) => { this.error = null; cx.notify(); });
    this.draft.focus();
  }

  close() {
    closeOverlay(props().overlay);
  }

  add(cx) {
    const typed = this.draft.value().trim();
    if (!typed || this.busy) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await addRepo(this.machine, typed);
        setShared(REPOS_CHANGED, Date.now());
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.busy = false;
      cx.notify();
    });
  }

  render(t) {
    const typed = Boolean(this.draft.value().trim());
    return v_flex().id("repo-add").size_full().min_h(0).p(18).gap(10).bg(t.popover).text_color(t.foreground).text_size(13)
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
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.blocked).child(this.error ?? ""))
        .child(secondary(t, "ra-cancel", "Cancel", () => this.close()))
        .child(primary(t, "ra-add", this.busy ? "Adding…" : "Add", (cx) => this.add(cx), { disabled: !typed || this.busy })));
  }
}
