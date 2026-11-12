// An issue on a hub, new or open: its hub (set once, asked when there are
// several), its slug (its track, set once), title, repos and description; Save writes it with coord issue, Start puts an agent
// on its track in each of its repos, Close and Reopen change its state.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Editor, EditorState } from "gpui-base";
import { closeOverlay, props, theme, settings as appSettings, notify } from "herdr";
import { hubs, hubOf } from "./store.js";
import { machineLabel } from "./hub.js";
import { trackError, titleError } from "./shared.js";
import { coordJson } from "./install.js";
import { listRepos, startIssue, repoName, cloneRepo } from "./slots.js";
import { ready } from "./check.js";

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
    this.slug = p.slug ?? null;
    this.issue = null;
    this.chosen = new Set(p.repos ?? []);
    this.repos = null;
    this.error = null;
    this.busy = null;
    this.slugInput = InputState.new({ value: p.track ?? "", placeholder: "track-name" });
    this.title = InputState.new({ placeholder: "What it's about, in a line" });
    this.filter = InputState.new({ placeholder: "Find a repo, or org/repo to clone" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.body = this.editor("");
    this.type = "task";
    // What's wrong with the track or title as typed, shown under each (only once something is typed).
    this.slugInput.on("change", (_e, cx) => cx.notify());
    this.title.on("change", (_e, cx) => cx.notify());
    this.drafted = null;
    if (this.slug) this.title.focus();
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
          listRepos(this.machine, this.hub.development),
          this.slug ? coordJson(this.machine, "issue", this.slug) : null,
        ]);
        this.base = listed.base;
        this.repos = listed.repos;
        if (issue) {
          this.issue = issue;
          this.title.set_value(issue.title);
          this.type = issue.type ?? "task";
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

  // Claude drafts the track name, title and type from what the description says; each stays editable.
  // MOCKUP: fills in sample values until the look is approved.
  draft(cx) {
    this.act(cx, "draft", async () => {
      if (!this.body.value().trim()) throw new Error("Say what it's about first.");
      this.slugInput.set_value("sample-track-name");
      this.title.set_value("Sample title drafted from the description");
      this.type = "feature";
      this.drafted = "sample";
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
    const fields = ["--title", this.title.value().trim(), "--body", this.body.value(), "--repos", [...this.chosen].join(","), "--type", this.type];
    this.issue = this.slug
      ? await coordJson(this.machine, "issue", "edit", this.slug, ...fields)
      : await coordJson(this.machine, "issue", "new", this.slugInput.value().trim(), this.title.value().trim(), ...fields.slice(2));
    this.slug = this.issue.slug;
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
    ready(this.machine);
    const started = new Set((this.issue?.slots ?? []).filter((x) => x.status !== "not started").map((x) => x.repo));
    if ([...this.chosen].every((r) => started.has(r))) throw new Error("Every repo on it has started already.");
    await this.write();
    const toStart = this.issue.slots.filter((x) => x.status === "not started").map((x) => x.repo);
    const said = await startIssue(this.machine, this.hub.development, { ...this.issue, repos: toStart });
    notify({ title: `${this.slug} started`, body: said, level: "info" });
    closeOverlay(props().overlay);
  }

  // Clones a repo onto the hub, into its development folder's repos/, then checks it for the issue.
  clone(cx, repo) {
    this.act(cx, "clone", async () => {
      await cloneRepo(this.machine, this.hub.development, repo);
      ({ base: this.base, repos: this.repos } = await listRepos(this.machine, this.hub.development));
      this.chosen.add(short(repo));
      this.filter.set_value("");
    });
  }

  async state(next) {
    this.issue = await coordJson(this.machine, "issue", next === "closed" ? "close" : "reopen", this.slug);
  }

  field(t, state) {
    return div().h(30).px(8).flex().items_center().rounded(8).bg(t.surface).border_1().border_color(t.border).text_size(12.5).child(Input.new(state));
  }

  types(t) {
    return h_flex().gap(6).children(TYPES.map((x) =>
      div().id(`is-type-${x}`).px(10).h(26).flex().items_center().rounded(7).cursor_pointer().text_size(12.5)
        .bg(this.type === x ? t.selected : t.raised).text_color(this.type === x ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.type = x; cx.notify(); })
        .child(x.charAt(0).toUpperCase() + x.slice(1))));
  }

  warning(t, text) {
    return div().text_size(11.5).text_color(t.blocked).child(text);
  }

  label(t, text) {
    return div().pt(6).text_size(11).font_medium().text_color(t.dim).child(text);
  }

  button(t, id, text, primary, onClick) {
    return div().id(id).h(28).px(12).flex().items_center().rounded(7).cursor_pointer().text_size(12.5).font_medium()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => s.opacity(0.88))
      .on_click((_e, cx) => onClick(cx))
      .child(text);
  }

  render(t) {
    const q = this.filter.value().trim().toLowerCase();
    const repos = this.repos ?? [];
    const shown = repos.filter((r) => this.chosen.has(short(r)) || (q && r.toLowerCase().includes(q)));
    // Typed org/repo (or a GitHub URL) the hub doesn't have yet: offered to clone.
    const wanted = repoName(this.filter.value());
    const cloneable = this.hub && this.repos !== null && wanted && !repos.some((r) => r.toLowerCase() === wanted.toLowerCase()) ? wanted : null;
    const closed = this.issue?.state === "closed";
    return v_flex()
      .size_full()
      .p(16)
      .gap(6)
      .bg(t.popover)
      .text_size(13)
      .child(
        h_flex().gap(8).items_center()
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child(this.slug ? this.slug : "New issue"))
          .when(closed, (el) => el.child(div().px(6).h(18).rounded(5).bg(t.dim + "26").text_size(10.5).font_semibold().text_color(t.dim).flex().items_center().child("Closed"))),
      )
      .child(div().text_size(11.5).text_color(t.dim).child(
        hubs().length === 0 ? "No hub yet: switch on a machine as a hub in Coordinator's Settings."
        : this.hub ? `On ${machineLabel(this.machine)}. Its track is its slug; Start puts an agent on it in each repo.`
        : "Which hub is it on? Its agents will work there."))
      .when(!this.slug && hubs().filter((h) => h.online).length > 1, (el) => el.child(h_flex().gap(6).flex_wrap().children(hubs().filter((h) => h.online).map((h) =>
        div().id(`is-h-${h.machine ?? "local"}`).px(10).h(26).flex().items_center().rounded(7).cursor_pointer().text_size(12.5)
          .bg(this.hub && (this.hub.machine ?? null) === (h.machine ?? null) ? t.selected : t.raised)
          .text_color(this.hub && (this.hub.machine ?? null) === (h.machine ?? null) ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.pickHub(h, cx); cx.notify(); })
          .child(machineLabel(h.machine))))))
      // A new issue starts from what it's about; Claude drafts the rest from that.
      .when(!this.slug, (el) => el
        .child(this.label(t, "What's it about?"))
        .child(div().h(110).flex_none().rounded(8).border_1().border_color(t.border).overflow_hidden().child(Editor.new(this.body).size_full()))
        .child(h_flex().pt(2).gap(10).items_center()
          .child(this.button(t, "is-draft", this.busy === "draft" ? "Drafting…" : this.drafted ? "Draft again" : "Draft with Claude", !this.drafted, (cx) => this.draft(cx)))
          .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim).child(this.drafted ? "Claude's draft: change anything below." : "Claude names its track and title, and picks its type."))
          .when(this.drafted === "sample", (el) => el.child(div().px(5).rounded(4).bg(t.dim + "26").text_size(10).text_color(t.dim).child("Sample"))))
        .child(this.label(t, "Track"))
        .child(this.field(t, this.slugInput))
        .when(Boolean(this.slugInput.value() && trackError(this.slugInput.value())), (el) => el.child(this.warning(t, trackError(this.slugInput.value())))))
      .child(this.label(t, "Title"))
      .child(this.field(t, this.title))
      .when(Boolean(this.title.value() && titleError(this.title.value())), (el) => el.child(this.warning(t, titleError(this.title.value()))))
      .child(this.label(t, "Type"))
      .child(this.types(t))
      .child(this.label(t, "Repos"))
      .child(this.field(t, this.filter))
      .child(
        v_flex().id("is-repos").h(110).flex_none().overflow_y_scrollbar().rounded(8).border_1().border_color(t.border).p(4)
          .when(!this.hub, (el) => el.child(div().p(6).text_color(t.dim).child("Pick its hub first.")))
          .when(Boolean(this.hub) && this.repos === null && !this.error, (el) => el.child(div().p(6).text_color(t.dim).child("Reading repos…")))
          .when(this.repos !== null && shown.length === 0 && !cloneable, (el) => el.child(div().p(6).text_color(t.dim).child(repos.length ? "Type to find repos, or org/repo to clone one." : `No repos on ${machineLabel(this.machine)} yet; type org/repo (or paste a GitHub URL) to clone one.`)))
          .when(Boolean(cloneable), (el) => el.child(h_flex().id("is-clone").px(8).h(26).flex_none().items_center().gap(8).rounded(6).cursor_pointer()
            .text_color(t.foreground).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.clone(cx, cloneable))
            .child(svg("mods/workspace-chrome/plus.svg").size(11).flex_none())
            .child(this.busy === "clone" ? `Cloning ${cloneable}…` : `Clone ${cloneable} onto ${machineLabel(this.machine)}`)))
          .children(shown.map((r) => {
            const on = this.chosen.has(short(r));
            return h_flex().id(`is-r-${r}`).px(8).h(26).flex_none().items_center().gap(8).rounded(6).cursor_pointer()
              .text_color(on ? t.foreground : t.muted)
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => { on ? this.chosen.delete(short(r)) : this.chosen.add(short(r)); cx.notify(); })
              .child(div().size(12).flex_none().rounded(3).border(1.5).border_color(on ? t.accent : t.dim).when(on, (el) => el.bg(t.accent)))
              .child(r);
          })),
      )
      .when(Boolean(this.slug), (el) => el
        .child(this.label(t, "Description"))
        .child(div().flex_1().min_h(80).rounded(8).border_1().border_color(t.border).overflow_hidden().child(Editor.new(this.body).size_full())))
      .child(
        h_flex().pt(8).gap(8).items_center()
          .child(this.button(t, "is-save", this.busy === "save" ? "Saving…" : "Save", false, (cx) => this.act(cx, "save", () => this.save())))
          .when(!closed, (el) => el.child(this.button(t, "is-start", this.busy === "start" ? "Starting…" : "Start", true, (cx) => this.act(cx, "start", () => this.start()))))
          .when(Boolean(this.issue), (el) => el.child(this.button(t, "is-state", closed ? "Reopen" : "Close issue", false, (cx) => this.act(cx, "state", () => this.state(closed ? "open" : "closed")))))
          .when(Boolean(this.error), (el) => el.child(div().flex_1().min_w(0).text_size(11.5).text_color(t.blocked).child(this.error))),
      );
  }
}
