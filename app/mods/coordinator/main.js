// Coordinator: every space, by track (the worktree it is on), with its most
// urgent agent status; a click shows its agent, or the space. New agent and Settings open their dialogs.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, spaces, terminals, run, theme, props, openOverlay, notify, layout, shared, setShared } from "herdr";
import { slotOf } from "./shared.js";
import { keepCurrent, coord } from "./install.js";
import { IssueDialog } from "./issue-dialog.js";
import { IssuesView } from "./issues-view.js";
import { SlotView } from "./slot-view.js";
import { resume, remove } from "./slots.js";
import { SettingsDialog, followSettings, hubs } from "./settings.js";
import { machineLabel, changeStamps } from "./hub.js";
import { CheckDialog, checksOf, recheck, openCheck } from "./check.js";

// The Issues view sits in Herdr's side panel, beside Files and Changes; showing an issue there goes through shared state.
const SHOW = "coordinator.issue";
const key = (machine) => machine ?? "";
function findNode(node, id) {
  if (node?.id === id) return node;
  for (const c of node?.children ?? []) {
    const f = findNode(c, id);
    if (f) return f;
  }
  return null;
}
// Coordinator's views in Herdr's side panel, beside Files and Changes, each opened by its button after the tab bar.
const PANELS = [
  { id: "slot", title: "Slot", icon: "mods/workspace-chrome/branch.svg" },
  { id: "issues", title: "Issues", icon: "mods/coordinator/issues.svg" },
];
const panelShown = (id) => {
  const panel = findNode(layout(), "panel");
  return Boolean(panel && !panel.hidden && findNode(layout(), "panel-body")?.active === id);
};
const BUTTONS_PX = 170;
const BUTTON_BLOCK = { id: "issues-button", type: "block", size: { px: BUTTONS_PX }, window_drag: true, content: { mod: "coordinator", props: { view: "issues-button" } } };

// The shown coordinator layout given what a saved copy may lack: each view's block in the side panel, and
// their buttons after Herdr's tab bar. They also join the panels Herdr's tab bar remembers per space.
function ensureLayout() {
  if (shared("layout") !== "coordinator") return;
  const panels = shared("workspace.panels") ?? ["files", "changes"];
  const missing = PANELS.map((p) => p.id).filter((id) => !panels.includes(id));
  if (missing.length) setShared("workspace.panels", [...panels, ...missing]);
  const tree = JSON.parse(JSON.stringify(layout()));
  let changed = false;
  const stack = findNode(tree, "panel-body");
  for (const p of PANELS)
    if (stack && !stack.children?.some((c) => c.id === p.id)) {
      stack.children = [...(stack.children ?? []), { id: p.id, type: "block", content: { mod: "coordinator", props: { view: p.id } } }];
      changed = true;
    }
  const buttons = findNode(tree, "issues-button");
  if (buttons && buttons.size?.px !== BUTTONS_PX) {
    buttons.size = { px: BUTTONS_PX };
    changed = true;
  }
  if (!buttons) {
    const parent = (function up(n) {
      if (n?.children?.some((c) => c.id === "tabs")) return n;
      for (const c of n?.children ?? []) {
        const f = up(c);
        if (f) return f;
      }
      return null;
    })(tree);
    if (parent) {
      const i = parent.children.findIndex((c) => c.id === "tabs");
      const tabs = parent.children[i];
      parent.children[i] = { id: "tabs-row", type: "row", size: tabs.size ?? { px: 42 }, children: [{ ...tabs, size: { weight: 1 } }, BUTTON_BLOCK] };
      changed = true;
    }
  }
  if (changed) run("layout.set", { layout: tree });
}

// Shows a view in the side panel; its button again hides it.
function showPanel(id) {
  ensureLayout();
  if (panelShown(id)) return run("layout.hide", { id: "panel" });
  run("layout.select", { stack: "panel-body", child: id });
  run("layout.show", { id: "panel" });
}

// Shows the Issues view, at one issue ({ machine, slug }) when given; without one, toggles it.
function showIssues(issue) {
  if (!issue) return showPanel("issues");
  ensureLayout();
  setShared(SHOW, { ...issue, at: Date.now() });
  run("layout.select", { stack: "panel-body", child: "issues" });
  run("layout.show", { id: "panel" });
}
// Hubs say when issues change (changeStamps); this look is for a hub whose server isn't running.
const ISSUES_MS = 60_000;

export const openSettings = (section) => openOverlay({ mod: "coordinator", kind: "dialog", width: 860, height: 620, props: { dialog: "settings", section } });

function link(t, id, label, onClick) {
  return div().id(id).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(onClick).child(label);
}

const KEEP_MS = 10 * 60_000;
const STAGES = { landing: ["Landing", "working"], pr: ["PR open", "working"], landed: ["Landed", "done"] };

// A slot's stage: landing's own in their tones, an agent's own in a neutral one, what it's doing on hover.
function badge(t, id, stage, text) {
  if (!stage) return null;
  const [label, tone] = STAGES[stage] ?? [stage.charAt(0).toUpperCase() + stage.slice(1).replace(/_/g, " "), null];
  const color = tone ? t[tone] : t.muted;
  return div().id(`stage-${id}`).flex_none().px(6).h(18).rounded(5).bg((tone ? t[tone] : t.dim) + "26").text_size(10.5).font_semibold().text_color(color).flex().items_center()
    .when(Boolean(text), (el) => el.tooltip(text))
    .child(label);
}

// Runs a slot action, telling the user when it fails.
function act(title, work) {
  work().catch((e) => notify({ title, body: String(e?.message ?? e), level: "error" }));
}

function icon(p, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(16).flex_none().text_color(color) : image(p.icon).w(16).h(16).flex_none();
}

function status(t, s) {
  if (s === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
  if (s === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
  if (s === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
  return div().size(7).mx(3).flex_none().rounded(4).bg(t.done);
}

export default class Coordinator extends View {
  init(_props, cx) {
    const dialog = props()?.dialog;
    if (dialog === "settings") this.dialog = new SettingsDialog(this, cx);
    else if (dialog === "issue") this.dialog = new IssueDialog(this, cx);
    else if (dialog === "check") this.dialog = new CheckDialog(this, cx);
    else if (props()?.view === "issues") this.view = new IssuesView(this, cx);
    else if (props()?.view === "issues-button") this.button = true;
    else if (props()?.view === "slot") this.slotView = new SlotView(this, cx);
    else {
      ensureLayout();
      this.issues = {};
      cx.timer.every(ISSUES_MS, (cx) => this.readIssues(cx));
      this.readIssues(cx);
      followSettings(cx);
      this.hovered = null;
      cx.timer.every(KEEP_MS, (cx) => this.keep(cx));
      this.keep(cx);
    }
  }

  // A notification when a slot's stage moves on (not for what it was when the panel started); a click shows its agent.
  announce(a, slot, stage) {
    this.stages ??= new Map();
    const was = this.stages.get(a.address);
    this.stages.set(a.address, stage ?? null);
    if (was === undefined || was === (stage ?? null)) return;
    const said = { pr: [`${slot}: PR open`, "info"], landed: [`${slot} landed`, "success"] }[stage];
    if (said) notify({ title: said[0], level: said[1], action: { name: "pane.focus", args: { pane: a.pane } } });
  }

  // Each online hub's open issues, read with coord, by hub.
  readIssues(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      const next = {};
      for (const h of hubs().filter((h) => h.online)) {
        try {
          const r = await coord(h.machine, "issue", "ls", "--json");
          next[key(h.machine)] = r.code === 0 ? JSON.parse(r.stdout) : [];
        } catch {
          next[key(h.machine)] = [];
        }
      }
      if (JSON.stringify(next) !== JSON.stringify(this.issues)) {
        this.issues = next;
        cx.notify();
      }
      this.reading = false;
    });
  }

  // Every online hub checked, and, when it has Node, coord brought current and its server started.
  keep(cx) {
    for (const h of hubs().filter((h) => h.online)) this.upkeep(cx, h);
  }

  upkeep(cx, h) {
    this.checking ??= new Set();
    if (this.checking.has(key(h.machine))) return;
    this.checking.add(key(h.machine));
    cx.spawn(async () => {
      const problems = await recheck(h.machine, h.development);
      if (!problems.some((p) => p.id === "node" || p.id === "reach")) await keepCurrent(h.machine).catch((e) => console.log(String(e?.message ?? e)));
      this.checking.delete(key(h.machine));
    });
  }

  // A hub heads its tracks like a machine heads its spaces in Herdr's list.
  // What it lacks shows beside its name, a click away from what to do about it.
  hubHeading(t, h, cx) {
    const problems = checksOf(h.machine)?.problems ?? [];
    const errors = problems.filter((p) => p.level === "error").length;
    const note = !h.online ? null : errors ? ["Needs setup", t.blocked] : problems.length ? [`${problems.length} note${problems.length > 1 ? "s" : ""}`, t.muted] : null;
    return h_flex().id(`hub-${key(h.machine)}`).px(8).mt(8).h(26).flex_none().gap(7).items_center().text_size(11).text_color(t.dim)
      .child(svg(`mods/workspace-chrome/${h.machine ? "server" : "monitor"}.svg`).size(13).flex_none())
      .child(div().flex_1().min_w(0).truncate().child(machineLabel(h.machine)))
      .when(!h.online, (el) => el.child(div().flex_none().text_color(t.blocked).child("out of reach")))
      .when(Boolean(note), (el) => el.child(div().id(`hub-check-${key(h.machine)}`).flex_none().cursor_pointer().text_color(note[1])
        .hover((s) => s.text_color(t.foreground)).on_click(() => openCheck(h.machine)).child(note[0])))
      // A new space there, a shell in it, as Herdr's own machine heading has.
      .when(h.online, (el) => el.child(div().id(`hub-new-${key(h.machine)}`).flex_none().px(4).rounded(4).tooltip(`New space on ${machineLabel(h.machine)}`)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: h.machine ?? "" }); })
        .child(svg("mods/workspace-chrome/plus.svg").size(10))));
  }

  // A track heads its slots like a space heads its worktrees in Herdr's list: its branch, in full color,
  // and its issue's title under it; a click shows its issue in the Issues view.
  heading(t, machine, track, issue) {
    if (track === "Other") return div().px(8).mt(6).h(30).flex_none().flex().items_center().text_size(11).font_medium().text_color(t.dim).child(track);
    return h_flex().id(`tr-${key(machine)}-${track}`).px(8).mt(4).py(5).flex_none().items_center().gap(9).rounded(8)
      .when(Boolean(issue), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => showIssues({ machine, slug: track })))
      .child(svg("mods/workspace-chrome/branch.svg").size(14).flex_none().text_color(t.foreground))
      .child(
        v_flex().flex_1().min_w(0)
          .child(div().truncate().font_semibold().text_color(t.foreground).child(track))
          .when(Boolean(issue), (el) => el.child(div().truncate().text_size(11.5).text_color(t.muted).child(issue?.title ?? ""))),
      );
  }

  // One slot's row: its agent's icon, repo and latest message, stage and status; hover offers Resume and Remove.
  slotRow(t, { s, slot, a, track, repo }, labels) {
    const stage = a ? labels.get(a.address)?.["coord.stage"] : null;
    const said = a ? labels.get(a.address)?.["coord.msg"] : null;
    const stageText = a ? labels.get(a.address)?.["coord.stage_text"] : null;
    if (a) this.announce(a, `${repo}@${track}`, stage);
    const hovered = this.hovered === s.id;
    const pic = a ? icon(a.program, t.foreground) : null;
    return h_flex()
      .id(`s-${s.id}`)
      .pl(slot ? 31 : 8)
      .pr(8)
      .h(said ? 44 : 30)
      .flex_none()
      .rounded(8)
      .items_center()
      .gap(9)
      .cursor_pointer()
      .when(s.active, (el) => el.bg(t.selected))
      .hover((el) => el.bg(t.hover))
      .on_click(() => (a ? run("pane.focus", { pane: a.pane }) : run("space.select", { id: s.id })))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(
        v_flex().flex_1().min_w(0)
          .child(div().truncate().text_color(s.active || (s.status && s.status !== "idle") ? t.foreground : t.muted).child(repo))
          .when(Boolean(said), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(said))),
      )
      .on_hover((on, cx) => {
        if (on) this.hovered = s.id;
        else if (this.hovered === s.id) this.hovered = null;
        cx.notify();
      })
      .when(hovered && Boolean(slot) && !a, (el) => el.child(link(t, `resume-${s.id}`, "Resume", (_e, cx) => {
        cx.stop_propagation();
        act(`Couldn't resume ${repo}`, () => resume(s, slot));
      })))
      .when(hovered && Boolean(slot), (el) => el.child(link(t, `remove-${s.id}`, "Remove", (_e, cx) => {
        cx.stop_propagation();
        remove(s);
      })))
      .when(Boolean(stage), (el) => el.child(badge(t, s.id, stage, stageText)))
      .when(Boolean(s.status), (el) => el.child(status(t, s.status)));
  }

  render(_cx) {
    const t = theme();
    if (this.dialog) return this.dialog.render(t);
    // Slot and Issues, opened and closed like Herdr's Files and Changes beside them.
    if (this.button)
      return h_flex().size_full().pr(10).gap(3).items_center().justify_end().bg(t.chrome).border_b(1).border_color(t.border)
        .children(PANELS.map((p) => {
          const on = panelShown(p.id);
          return h_flex().id(`panel-${p.id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
            .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
            .hover((s) => s.bg(t.hover))
            .on_click(() => showPanel(p.id))
            .child(svg(p.icon).size(14)).child(p.title);
        }));
    if (this.slotView) return this.slotView.render(t, _cx);
    if (this.view) {
      const asked = shared(SHOW);
      if (asked && asked.at !== this.asked) {
        this.asked = asked.at;
        this.view.open = { machine: asked.machine ?? null, slug: asked.slug };
      }
      return this.view.render(t, _cx);
    }
    const stamp = JSON.stringify([hubs().map((h) => [key(h.machine), h.online]), changeStamps()]);
    if (stamp !== this.stamp) {
      this.stamp = stamp;
      this.readIssues(_cx);
    }
    const all = agents();
    const labels = new Map(terminals().map((x) => [x.address, x.labels ?? {}]));
    const rows = [];
    // Each hub's started tracks: an issue's track exists once Start makes its slots.
    for (const h of hubs()) {
      if (h.online && !checksOf(h.machine)) this.upkeep(_cx, h);
      rows.push(this.hubHeading(t, h));
      const issues = new Map((this.issues?.[key(h.machine)] ?? []).map((i) => [i.slug, i]));
      const list = spaces()
        .filter((s) => key(s.machine) === key(h.machine))
        .map((s) => {
          const slot = slotOf(s.folder);
          return { s, slot, a: all.find((a) => a.space === s.id), track: slot?.track ?? "Other", repo: slot?.repo ?? s.name };
        })
        .sort((x, y) => (x.track === "Other") - (y.track === "Other") || x.track.localeCompare(y.track) || x.repo.localeCompare(y.repo));
      if (list.length === 0 && h.online) rows.push(div().px(8).pb(4).text_size(12).text_color(t.dim).child("Nothing started. Start an issue from Issues."));
      let last = null;
      for (const x of list) {
        if (x.track !== last) rows.push(this.heading(t, h.machine, x.track, issues.get(x.track)));
        last = x.track;
        rows.push(this.slotRow(t, x, labels));
      }
    }
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .child(
        h_flex().px(16).h(41).pt(14).pb(5).flex_none().items_center().justify_between()
          .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Coordinator"))
          .child(
            h_flex().gap(10)
              .child(link(t, "co-settings", "Settings", () => openSettings())),
          ),
      )
      .when(hubs().length === 0, (el) => el.child(div().px(16).text_size(12).text_color(t.dim).child("No hub yet. In Settings, switch on a machine as a hub: Coordinator works there.")))
      .child(v_flex().id("co-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().children(rows));
  }
}
