// An issue on a hub, new or open: its hub (set once, asked when there are
// several), its slug (its track, set once), title, repos and description; Save writes it with coord issue, Start puts an agent
// on its track in each of its repos, Close and Reopen change its state.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Editor, EditorState } from "gpui-base";
import { closeOverlay, props, theme, settings as appSettings, notify } from "herdr";
import { hubs, hubOf } from "./store.js";
import { machineLabel } from "./machine.js";
import { dialogHeader, intro, label, field, box, primary, secondary, segmented, listRow, warning } from "./ui.js";
import { trackError, titleError } from "./shared.js";
import { showIssue, draftIssue, createIssue, editIssue, closeIssue, reopenIssue, setLeash } from "./hub-issues.js";
import { startIssue, agentMachines, presetMachine } from "./slots.js";
import { repoName } from "./repos.js";
import { reposOf, addRepo } from "./hub-repos.js";

const short = (repo) => repo.split("/").pop();
const TYPES = ["bug", "feature", "task", "chore"];

export class IssueDialog {
  constructor(_view, cx) {
    const p = props() ?? {};
    const online = hubs().filter((h) => h.online);
    // The issue's hub ("" is this computer), else the only one there is.
    const given = p.hub === undefined ? undefined : p.hub || null;
    this.hub = given !== undefined ? hubOf(given) : online.length === 1 ? online[0] : null;
    this.machine = this.hub?.machine ?? null;
    // Where its slots start: one of the machines agents run on, preset to the last picked, else the first.
    this.on = presetMachine(this.hub);
    this.slug = p.slug ?? null;
    this.issue = null;
    this.chosen = new Set(p.repos ?? []);
    this.repos = null;
    this.error = null;
    this.busy = null;
    this.slugInput = InputState.new({ value: p.track ?? "", placeholder: "track-name" });
    this.title = InputState.new({ placeholder: "What it's about, in a line" });
    this.filter = InputState.new({ placeholder: "Find a repo, or org/repo to add" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.body = this.editor("");
    this.type = "task";
    this.leash = "gated";
    // What's wrong with the track or title as typed, shown under each (only once something is typed).
    this.slugInput.on("change", (_e, cx) => cx.notify());
    this.title.on("change", (_e, cx) => cx.notify());
    this.drafted = null;
    this.handle = cx.focus_handle();
    // Which field has focus, for its accent border.
    this.focused = null;
    for (const [id, input] of [["track", this.slugInput], ["title", this.title], ["repos", this.filter]]) {
      input.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
      input.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; cx.notify(); });
    }
    if (this.slug) this.title.focus();
    else this.handle.focus();
    if (this.hub) this.load(cx);
  }

  editor(value) {
    const t = theme();
    return EditorState.new({ language: "markdown", value, font_family: appSettings().font_family, font_size: 12.5, syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim } });
  }

  load(cx) {
    cx.spawn(async (cx) => {
      try {
        const [listed, issue] = await Promise.all([
          reposOf(this.machine),
          this.slug ? showIssue(this.machine, this.slug) : null,
        ]);
        this.repos = listed;
        if (issue) {
          this.issue = issue;
          this.title.set_value(issue.title);
          this.type = issue.type ?? "task";
          this.leash = issue.leash ?? "gated";
          this.chosen = new Set(issue.repos);
          this.body = this.editor(issue.body);
        }
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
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
      }
      this.busy = null;
      cx.notify();
    });
  }

  // Claude, on the hub, drafts the track name (one not taken there), title and type from what it's about;
  // each stays editable.
  draft(cx) {
    this.act(cx, "draft", async () => {
      if (!this.hub) throw new Error("Pick the hub it's on.");
      if (!this.body.value().trim()) throw new Error("Say what it's about first.");
      const d = await draftIssue(this.machine, this.body.value());
      this.slugInput.set_value(d.track);
      this.title.set_value(d.title);
      this.type = d.type;
      this.drafted = "claude";
    });
  }

  // A new issue's hub, chosen in the dialog: its repos are read again.
  pickHub(h, cx) {
    this.hub = h;
    this.machine = h.machine;
    this.repos = null;
    this.chosen = new Set();
    this.error = null;
    this.load(cx);
  }

  // What stops it being saved, in the words shown, or null: checked before anything is written.
  problem() {
    if (!this.hub) return "Pick the hub it's on.";
    return (this.slug ? null : trackError(this.slugInput.value().trim())) ?? titleError(this.title.value());
  }

  async write() {
    const wrong = this.problem();
    if (wrong) throw new Error(wrong);
    const change = { title: this.title.value().trim(), body: this.body.value(), repos: [...this.chosen], type: this.type };
    this.issue = this.slug ? await editIssue(this.machine, this.slug, change) : await createIssue(this.machine, this.slugInput.value().trim(), change);
    this.slug = this.issue.slug;
    if ((this.issue.leash ?? "gated") !== this.leash) this.issue = await setLeash(this.machine, this.slug, this.leash);
  }

  // Saved, then closed: it shows in Issues.
  async save() {
    await this.write();
    closeOverlay(props().overlay);
  }

  // Everything checked first (nothing saved when something's missing), then saved, then an agent in each of
  // its repos' slots on its track that hasn't started yet; closed once they're starting.
  async start() {
    const wrong = this.problem() ?? (this.chosen.size === 0 ? "Pick the repos it touches." : null);
    if (wrong) throw new Error(wrong);
    const started = new Set((this.issue?.slots ?? []).filter((x) => x.status !== "not started").map((x) => x.repo));
    if ([...this.chosen].every((r) => started.has(r))) throw new Error("Every repo on it has started already.");
    await this.write();
    const toStart = this.issue.slots.filter((x) => x.status === "not started").map((x) => x.repo);
    const said = await startIssue(this.machine, this.hub.development, { ...this.issue, repos: toStart }, { on: this.on });
    notify({ title: `${this.slug} started`, body: said, level: "info" });
    closeOverlay(props().overlay);
  }

  // Adds a repo to the hub's list, then checks it for the issue.
  clone(cx, repo) {
    this.act(cx, "clone", async () => {
      await addRepo(this.machine, repo);
      this.repos = await reposOf(this.machine);
      this.chosen.add(short(repo));
      this.filter.set_value("");
    });
  }

  async state(next) {
    this.issue = await (next === "closed" ? closeIssue : reopenIssue)(this.machine, this.slug);
  }

  field(t, state) {
    return div().h(30).px(8).flex().items_center().rounded(8).bg(t.surface).border_1().border_color(t.border).text_size(12.5).child(Input.new(state));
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
    const note = (text) => div().px(10).py(8).text_size(12.5).text_color(t.dim).child(text);
    if (!this.hub) return [note("Pick its hub first.")];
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
    const online = hubs().filter((h) => h.online);
    const trackWrong = !this.slug && this.slugInput.value() ? trackError(this.slugInput.value()) : null;
    const titleWrong = this.title.value() ? titleError(this.title.value()) : null;
    return v_flex().id("issue").track_focus(this.handle).size_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, this.slug ? this.issue?.title ?? this.slug : "New issue", () => this.close(),
        closed ? div().px(6).h(18).rounded(5).bg(t.dim + "26").text_size(10.5).font_semibold().text_color(t.dim).flex().items_center().child("Closed") : null))
      .child(intro(t,
        hubs().length === 0 ? "No hub yet: switch on a machine as a hub in Coordinator's Settings."
        : this.slug ? `Track ${this.slug} on ${machineLabel(this.machine)}. Start puts an agent on it in each repo not started yet.`
        : this.hub ? `On ${machineLabel(this.machine)}. Its track is its name; Start puts an agent on it in each repo.`
        : "Which hub is it on? Its agents will work there."))
      .child(v_flex().id("is-body").flex_1().min_h(0).overflow_y_scrollbar()
        .when(!this.slug && online.length > 1, (el) => el
          .child(label(t, "Hub"))
          .child(h_flex().child(segmented(t, "is-h", online.map((h) => [h.machine ?? "", machineLabel(h.machine)]), this.hub ? this.hub.machine ?? "" : null, (v, cx) => { this.pickHub(online.find((h) => (h.machine ?? "") === v), cx); cx.notify(); }))))
        // A new issue starts from what it's about; Claude drafts the rest from that.
        .when(!this.slug, (el) => el
          .child(label(t, "What's it about?"))
          .child(box(t, Editor.new(this.body).size_full()).h(110).flex_none())
          .child(h_flex().pt(8).gap(10).items_center()
            .child(secondary(t, "is-draft", this.busy === "draft" ? "Drafting…" : this.drafted ? "Draft again" : "Draft with Claude", (cx) => this.draft(cx)))
            .child(div().flex_1().min_w(0).text_size(12).text_color(t.dim).child(this.drafted ? "Claude's draft: change anything below." : "Claude names its track and title, and picks its type.")))
          .child(label(t, "Track"))
          .child(field(t, Input.new(this.slugInput), this.focused === "track"))
          .when(Boolean(trackWrong), (el) => el.child(warning(t, trackWrong))))
        .child(label(t, "Title"))
        .child(field(t, Input.new(this.title), this.focused === "title"))
        .when(Boolean(titleWrong), (el) => el.child(warning(t, titleWrong)))
        .child(label(t, "Type"))
        .child(h_flex().child(segmented(t, "is-type", TYPES.map((x) => [x, x.charAt(0).toUpperCase() + x.slice(1)]), this.type, (v, cx) => { this.type = v; cx.notify(); })))
        .child(label(t, "Agents"))
        .child(h_flex().gap(12).items_center()
          .child(segmented(t, "is-leash", [["gated", "Gated"], ["free", "Free"]], this.leash, (v, cx) => { this.leash = v; cx.notify(); }))
          .child(div().flex_1().min_w(0).text_size(12).text_color(t.dim).child(this.leash === "gated" ? "They plan first and wait for your approval, and ask before landing." : "They plan as they see fit, and land when done.")))
        .child(label(t, "Repos"))
        .child(field(t, Input.new(this.filter), this.focused === "repos"))
        .child(v_flex().id("is-repos").pt(4).children(this.repoRows(t)))
        .child(label(t, "Runs on"))
        .child(agentMachines(this.hub).length
          ? segmented(t, "is-on", agentMachines(this.hub).map((m) => [m, m]), this.on, (v, cx) => { this.on = v; cx.notify(); })
          : div().text_size(12).text_color(t.blocked).child("No machine runs agents yet: switch one on in Settings, Hub, Machines."))
        .when(Boolean(this.slug), (el) => el
          .child(label(t, "Description"))
          .child(box(t, Editor.new(this.body).size_full()).h(160).flex_none())))
      .child(h_flex().pt(14).gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.blocked).child(this.error ?? ""))
        .when(Boolean(this.issue), (el) => el.child(secondary(t, "is-state", closed ? "Reopen" : "Close issue", (cx) => this.act(cx, "state", () => this.state(closed ? "open" : "closed")))))
        .child(secondary(t, "is-save", this.busy === "save" ? "Saving…" : "Save", (cx) => this.act(cx, "save", () => this.save())))
        .when(!closed, (el) => el.child(primary(t, "is-start", this.busy === "start" ? "Starting…" : "Start", (cx) => this.act(cx, "start", () => this.start())))));
  }
}
