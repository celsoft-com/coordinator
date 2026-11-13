// A profile edited as a form in Settings: the repos it's on for, the agent's setup, its skills, what agents are
// told at each event, its actions and its reminders; or as JSON. Only the form: saving is hub-profiles.js's.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Editor, EditorState } from "gpui-base";
import { EVENTS } from "./hub-profiles.js";
import { field, box, segmented, smallButton, link, chip, note, badge } from "./ui.js";
import { onFor } from "./shared.js";

const MODELS = [["", "Default"], ["opus", "Opus"], ["sonnet", "Sonnet"], ["haiku", "Haiku"]];
const PERMISSIONS = [["", "Default"], ["auto", "Auto"], ["acceptEdits", "Accept edits"], ["plan", "Plan"]];
const EFFORTS = [["", "Default"], ["low", "Low"], ["medium", "Medium"], ["high", "High"], ["max", "Max"]];

export class ProfileForm {
  // body: the profile as saved (without its name); groups: [{ name, title, skills }] to pick from, `sample` while
  // they're sample data; onFocus(id): which field has focus.
  // repos: the hub's list (org/repo), to show which an On for takes in.
  constructor(body, groups, onFocus, { sample = false, repos = [] } = {}) {
    this.groups = groups ?? [];
    this.repos = repos;
    this.sampleGroups = sample;
    this.onFocus = onFocus;
    this.json = false;
    this.load(body);
  }

  input(value, placeholder, id) {
    const s = InputState.new({ value: value ?? "", placeholder });
    s.on("focus", (_e, cx) => { this.focused = id; cx.notify(); });
    s.on("blur", (_e, cx) => { if (this.focused === id) this.focused = null; cx.notify(); });
    return s;
  }

  load(body) {
    this.extra = Object.fromEntries(Object.entries(body).filter(([k]) => !["on_for", "skills", "agent", "handlers", "actions", "reminders"].includes(k)));
    this.onFor = this.input((body.on_for ?? []).join(", "), "org/repo, org/*, or *", "pf-on");
    this.onFor.on("change", (_e, cx) => cx.notify());
    this.agent = { ...(body.agent ?? {}) };
    this.skills = JSON.parse(JSON.stringify(body.skills ?? {}));
    this.handlers = Object.fromEntries(EVENTS.map(([e]) => [e, EditorState.new({ language: "markdown", value: (body.handlers?.[e] ?? []).join("\n\n"), font_size: 12.5 })]));
    this.actions = (body.actions ?? []).map((a) => ({ ...a }));
    this.reminders = (body.reminders ?? []).map((r) => ({ ...r }));
    this.newAction = { label: this.input("", "Label, such as Review", "pf-al"), task: this.input("", "What its agent is asked to do", "pf-at") };
    this.newReminder = { every: this.input("", "10", "pf-re"), text: this.input("", "What to remind it of", "pf-rt") };
    this.editor = null;
  }

  // The profile as it now stands.
  value() {
    if (this.json) return JSON.parse(this.editor.value());
    const handlers = Object.fromEntries(Object.entries(this.handlers).map(([e, ed]) => [e, ed.value().split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean)]).filter(([, v]) => v.length));
    const agent = Object.fromEntries(Object.entries(this.agent).filter(([, v]) => v));
    return {
      ...this.extra,
      on_for: this.onFor.value().split(",").map((r) => r.trim()).filter(Boolean),
      ...(Object.keys(this.skills).length ? { skills: this.skills } : {}),
      ...(Object.keys(agent).length ? { agent } : {}),
      ...(Object.keys(handlers).length ? { handlers } : {}),
      ...(this.actions.length ? { actions: this.actions } : {}),
      ...(this.reminders.length ? { reminders: this.reminders } : {}),
    };
  }

  toggleJson(cx) {
    if (this.json) {
      this.load(JSON.parse(this.editor.value()));
      this.json = false;
    } else {
      this.editor = EditorState.new({ language: "json", value: `${JSON.stringify(this.value(), null, 2)}\n`, font_size: 12.5 });
      this.json = true;
    }
    cx.notify();
  }

  // The hub's repos its On for takes in, listed as they're typed.
  matches(t) {
    const patterns = this.onFor.value().split(",").map((r) => r.trim()).filter(Boolean);
    const hit = this.repos.filter((r) => onFor(patterns, r));
    if (!patterns.length) return div().text_size(11.5).text_color(t.dim).child("On for no repo yet.");
    if (!hit.length) return div().text_size(11.5).text_color(t.blocked).child("Matches none of the hub's repos.");
    return v_flex().gap(4)
      .child(div().text_size(11.5).text_color(t.dim).child(`Matches ${hit.length} of the hub's ${this.repos.length} repos:`))
      .child(h_flex().gap(6).flex_wrap().children(hit.map((r) => badge(t, r))));
  }

  toggleSkill(group, name, cx) {
    const pick = this.skills[group];
    const all = this.groups.find((g) => g.name === group)?.skills ?? [];
    const now = new Set(pick === "all" ? all : pick ?? []);
    if (name === null) {
      if (pick === "all") delete this.skills[group];
      else this.skills[group] = "all";
    } else {
      now.has(name) ? now.delete(name) : now.add(name);
      if (now.size) this.skills[group] = [...now];
      else delete this.skills[group];
    }
    cx.notify();
  }

  addAction(cx) {
    const label = this.newAction.label.value().trim();
    const task = this.newAction.task.value().trim();
    if (!label || !task) return;
    this.actions.push({ label, task });
    this.newAction.label.set_value("");
    this.newAction.task.set_value("");
    cx.notify();
  }

  addReminder(cx) {
    const every = Number(this.newReminder.every.value().trim());
    const text = this.newReminder.text.value().trim();
    if (!(Number.isInteger(every) && every > 0) || !text) return;
    this.reminders.push({ every, text });
    this.newReminder.every.set_value("");
    this.newReminder.text.set_value("");
    cx.notify();
  }

  render(t, id) {
    const row = (title, control, about) => v_flex().gap(4)
      .child(h_flex().gap(12).items_start()
        .child(div().w(120).pt(6).flex_none().text_size(13).text_color(t.foreground).child(title))
        .child(div().flex_1().min_w(0).child(control)))
      .when(Boolean(about), (el) => el.child(div().pl(132).text_size(11.5).line_height("16px").text_color(t.dim).child(about)));
    const f = (state, fid) => field(t, Input.new(state), this.focused === fid);
    const toJson = link(t, `${id}-json`, this.json ? "Edit as a form" : "Edit as JSON", (_e, cx) => this.toggleJson(cx), { size: 11.5 });
    if (this.json) return v_flex().gap(8).child(h_flex().justify_end().child(toJson)).child(box(t, Editor.new(this.editor).size_full()).h(260).flex_none());
    return v_flex().gap(12)
      .child(h_flex().justify_end().child(toJson))
      .child(row("On for", v_flex().gap(6)
        .child(f(this.onFor, "pf-on"))
        .child(this.matches(t)), "Comma-separated: org/repo for one repo, org/* for every repo of an org, * for every repo."))
      .child(row("Model", segmented(t, `${id}-model`, MODELS, this.agent.model ?? "", (v, cx) => { this.agent.model = v; cx.notify(); })))
      .child(row("Permissions", segmented(t, `${id}-perm`, PERMISSIONS, this.agent.permission_mode ?? "", (v, cx) => { this.agent.permission_mode = v; cx.notify(); })))
      .child(row("Effort", segmented(t, `${id}-effort`, EFFORTS, this.agent.effort ?? "", (v, cx) => { this.agent.effort = v; cx.notify(); })))
      .child(row("Skills", v_flex().gap(8).children(this.groups.length ? this.groups.map((g) => {
        const pick = this.skills[g.name];
        return v_flex().gap(4)
          .child(div().text_size(11.5).text_color(t.dim).child(g.title))
          .child(h_flex().gap(6).flex_wrap()
            .child(chip(t, `${id}-sk-${g.name}-all`, "All", pick === "all", (cx) => this.toggleSkill(g.name, null, cx)))
            .children(g.skills.map((s) => chip(t, `${id}-sk-${g.name}-${s}`, s, pick === "all" || (pick ?? []).includes(s), (cx) => this.toggleSkill(g.name, s, cx)))));
      }) : [note(t, "No skills installed yet: add them in Settings, Skills.")]), `${this.sampleGroups ? "Sample. " : ""}Its agents see only these, by group: All keeps up as the group changes.`))
      .children(EVENTS.map(([e, title, about]) => row(title, box(t, Editor.new(this.handlers[e]).size_full()).h(64).flex_none(), about)))
      .child(row("Actions", v_flex().gap(6)
        .children(this.actions.map((a, n) => h_flex().gap(8).items_center()
          .child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child(a.label))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(a.task))
          .child(link(t, `${id}-action-drop-${n}`, "Remove", (_e, cx) => { this.actions.splice(n, 1); cx.notify(); }, { size: 11 }))))
        .child(h_flex().gap(8).items_center()
          .child(f(this.newAction.label, "pf-al").w(130))
          .child(f(this.newAction.task, "pf-at").flex_1())
          .child(smallButton(t, `${id}-action-add`, "Add", (cx) => this.addAction(cx)))), "Buttons on its issues that start their slots with the task."))
      .child(row("Reminders", v_flex().gap(6)
        .children(this.reminders.map((r, n) => h_flex().gap(8).items_center()
          .child(div().flex_none().text_size(12).text_color(t.dim).child(`Every ${r.every} turns`))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(r.text))
          .child(link(t, `${id}-reminder-drop-${n}`, "Remove", (_e, cx) => { this.reminders.splice(n, 1); cx.notify(); }, { size: 11 }))))
        .child(h_flex().gap(8).items_center()
          .child(f(this.newReminder.every, "pf-re").w(60))
          .child(f(this.newReminder.text, "pf-rt").flex_1())
          .child(smallButton(t, `${id}-reminder-add`, "Add", (cx) => this.addReminder(cx)))), "Given to its agents every so many turns, as they start one; never wakes them."));
  }
}
