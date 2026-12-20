// Templates, its UI side (its data side is shared/feature-templates.js): the Runbooks popup, opened from its icon in
// the panel's header and from a Runbook's Edit in the Slot view. A Runbook (a Template, its name in code) is a reusable
// list of tasks and the Runbooks it includes. On the left every Runbook: those an event runs first, under the event,
// then those included or added by hand. On the right the one picked: its tasks by kind, each edited in place, removed
// or dragged by its grip into place, tasks, Includes and Lanes added at the end, the events that run it, the slots
// using it, and Duplicate, Delete (the user's own) and Reset (the user's copy of one of Coordinator's). Every change
// goes through the Templates Feature; a slot keeps its own copy, so a change reaches one only as the user re-applies it
// there.

import { h_flex, v_flex, InputState, TextareaState } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { fieldState } from "./drafts.js";
import { hubState, follow } from "./hub-state.js";
import { changeFeature } from "./hub-features.js";
import { pick } from "./slots.js";
import { showSlot } from "./layout.js";
import { button, inputField, textArea, icon, words, segmented, dropLine, surface } from "./ui-controls.js";
import { dialogFrame, dialogHeader, navItem, label, listRow, stepRow, note, failure, countButton, decision, picker } from "./ui.js";
import { resolve, next, bound, templateOf, onRunbook } from "./shared/runbook.js";
import { factsOf, treeOf } from "./shared/feature-runbook.js";
import { libraryOf, libraryFor, repoRunbooks, keptRunbooks, EVENTS, SCOPES } from "./shared/feature-templates.js";
import { writeHubSettings } from "./hub.js";
import { poolOf } from "./feature-scripts.js";
import { skillsOf } from "./hub-skills.js";

export const KIND_ICON = { work: "mods/coordinator/hammer.svg", wait: "mods/coordinator/hourglass.svg", script: "mods/coordinator/square-terminal.svg", action: "mods/coordinator/zap.svg", replace: "mods/coordinator/replace.svg", section: "mods/coordinator/book-open-check.svg", lanes: "mods/coordinator/columns-2.svg" };
const KINDS = [["work", "Work"], ["wait", "Wait"], ["script", "Script"], ["action", "Action"], ["replace", "Replace"]];
// What a task of each kind needs beside its text, as its `with` holds it, and what the field asks.
const WITH = { wait: ["for", "waits on: user, document (its name in what else it's given: {\"document\": \"{write.result}\"}), or step"], script: ["script", "the managed script: repo/name"], action: ["action", "the bus type, such as push"] };
export const WAITS_ON = { user: "you", document: "a document's approval", plan: "the plan's approval", step: "another slot's task" };
// Each event a Runbook runs on, in words.
const WHEN = { start: "an issue starts", handed: "work is handed to a follower", taken: "an issue changes hands", agent: "an agent starts", replaced: "an agent is replaced" };

const overlay = (template) => ({ mod: "coordinator", kind: "dialog", width: 900, height: 0.85, props: { dialog: "runbooks", ...(template ? { template } : {}) } });
// The Runbooks popup, on the Runbook `name` when one is named (a Runbook's Edit in the Slot view).
export const openRunbook = (name = null) => openOverlay(overlay(name));

const templatesOf = (state) => state?.hubPlugins?.hub?.plugins?.templates ?? { shipped: {}, yours: {} };

// Each slot's resolved Runbook, [[slot, tree]], those that resolve.
function runbooks(state) {
  return Object.entries(state?.slots ?? {}).flatMap(([slot, r]) => {
    const runbook = r.plugins?.runbook;
    if (!onRunbook(runbook)) return [];
    try {
      return [[slot, treeOf(runbook, state, slot)]];
    } catch {
      return [];
    }
  });
}

// The tasks under a resolved tree's items, in order, a Lane handed to a slot one task.
export const stepsOf = (items) => items.flatMap((x) => (x.kind === "section" && !x.to ? stepsOf(x.items) : x.kind === "lanes" ? stepsOf(x.lanes) : [x]));
// Whether a resolved tree holds a Section made from `name`.
const uses = (tree, name) => tree.template === name || (tree.items ?? tree.lanes ?? []).some((x) => (x.kind === "section" || x.kind === "lanes") && uses(x, name));
// What a task's kind waits on, runs or does, in words.
export function detailOf(x) {
  if (x.kind === "wait" && x.with?.for === "document" && x.with.document) return `waits on your approval of ${x.with.document}`;
  if (x.kind === "wait") return `waits on ${WAITS_ON[x.with?.for] ?? x.with?.for ?? "nothing named"}`;
  if (x.kind === "script") return `script: ${x.with?.script ?? "none named"}`;
  if (x.kind === "action") return `action: ${x.with?.action ?? "none named"}`;
  if (x.kind === "replace") return "the agent replaces it with what fits";
  return null;
}
// Where a slot's Runbook stands, in words: the task it's on, with how far it is.
function standing(tree) {
  const steps = stepsOf(tree.items);
  const done = steps.filter((x) => ["done", "skipped"].includes(x.state)).length;
  const { running, ready, done: over } = next(tree);
  if (over) return "done";
  const now = running[0] ?? ready[0];
  return `${tree.held ? "held, " : ""}on ${now?.text ?? "nothing"}, ${done} of ${steps.length}`;
}

// Each of the slot's facts (shared/feature-runbook.js factsOf) a task names in braces: its label and what it is.
const FACTS = {
  repo: ["Repo", "the slot's repo"], slot: ["Slot", "its address, repo@group"], branch: ["Branch", "its branch"],
  worktree: ["Worktree", "its worktree's folder"], machine: ["Machine", "where its agent runs"], group: ["Group", "the group it works in"],
  lead: ["Lead", "its group's lead"], issue: ["Issue", "the issue it works on, repo#name"], issue_title: ["Issue title", "that issue's title"],
  leash: ["Leash", "that issue's leash: gated or free"],
};

// A skill named in a task, as words the agent reads, drawn as one pill.
const skillToken = (full) => ({ id: `skill:${full}`, text: `the \`${full}\` skill`, label: `${full.split(":").pop()} skill` });

// A task's text with each {reference} and each skill named in it made one pill (an inline token), labelled by `label`.
const tokenized = (text, label) => ({
  text,
  tokens: [...text.matchAll(/\{([^{}\s]+)\}|the `([^`\s]+:[^`\s]+)` skill/g)].map((m) => ({
    range: { start: m.index, end: m.index + m[0].length },
    token: m[1] ? { id: m[1], text: m[0], label: label(m[1]) } : skillToken(m[2]),
  })),
});

class RunbooksDialog {
  constructor(_view, cx) {
    follow(cx);
    // The Runbook shown (null for the first listed).
    this.template = props().template ?? null;
    this.error = null;
    this.editing = null;
    this.adding = null;
    this.naming = false;
    this.made = 0;
    this.dragging = null;
    this.overId = null;
    this.stepText = fieldState("runbooks.step", TextareaState);
    this.stepText.on("change", (_e, cx) => this.typed(cx));
    // The reference picker while open: { brace (where the { typed to open it is, or null), query, at (the option
    // highlighted) }; it holds the keyboard itself.
    this.picking = null;
    this.pickHandle = cx.focus_handle();
    // The skill groups on the hub, read as a task is first edited, for the editor's Insert.
    this.skills = null;
    this.stepWith = fieldState("runbooks.with", InputState);
    this.stepArgs = fieldState("runbooks.args", InputState, { placeholder: "its arguments, separated by spaces: words, {facts} or {id.result}" });
    this.stepRest = fieldState("runbooks.rest", InputState, { placeholder: "anything else it's given, as JSON: {\"slot\": \"repo@group\", \"step\": \"read\"}" });
    this.newName = fieldState("runbooks.new", InputState);
  }

  // A change to the Runbooks the one shown is kept in: the user's (the Templates Feature), or a repo's (Repo Runbooks).
  ask(cx, change, [feature, ref] = this.target ?? ["templates", "hub"]) {
    cx.spawn(async (cx) => {
      await changeFeature(feature, ref, change).catch((e) => {
        this.error = e.message;
      });
      cx.notify();
    });
  }

  // Asks the user first: `change` is made only once they say so (then `then`, a go).
  confirm(cx, what) {
    this.confirming = { ...what, target: this.target };
    cx.notify();
  }

  confirmation(t) {
    const c = this.confirming;
    if (!c) return [];
    return [decision(t, "tpl-confirm", {
      title: c.title,
      about: c.about,
      buttons: [
        button(t, "tpl-confirm-yes", c.label, (cx) => {
          this.confirming = null;
          this.ask(cx, c.change, c.target);
          if (c.then) this.go(cx, c.then);
          cx.notify();
        }, { kind: "secondary" }),
        button(t, "tpl-confirm-no", "Cancel", (cx) => {
          this.confirming = null;
          cx.notify();
        }, { kind: "quiet" }),
      ],
    })];
  }

  go(cx, what) {
    this.confirming = null;
    Object.assign(this, what);
    this.editing = null;
    this.adding = null;
    this.naming = false;
    cx.notify();
  }

  close() {
    closeOverlay(props().overlay);
  }

  // Every Runbook: { key, name, mine (the user's own or copy), copy (the user's copy of Coordinator's), on (the events
  // that run it), repo (the repo keeping it), kept (a repo's kept in State, changed here; else a repo's is read-only
  // here) }: those every slot can use by name (the Runbooks repo's, the user's, Coordinator's), then each repo's own,
  // keyed "org/repo:name".
  entries(state) {
    const { shipped = {}, yours = {} } = templatesOf(state);
    const shared = state.hub?.runbooks_repo ?? null;
    const lib = libraryOf(state);
    const names = [...new Set([...Object.keys(repoRunbooks(state, shared ?? "") ?? {}), ...Object.keys(yours), ...Object.keys(shipped)])].sort();
    const everyone = names.map((name) => ({
      key: name,
      name,
      mine: Boolean(yours[name]) && lib.find(name).scope === SCOPES.yours,
      copy: Boolean(yours[name] && shipped[name]),
      on: EVENTS.filter((e) => bound(lib, e).includes(name)),
      repo: lib.find(name).scope === SCOPES.shared ? shared : null,
    }));
    const own = (state.repos ?? []).flatMap((full) => {
      const lib = libraryFor(state, full);
      const kept = keptRunbooks(state, full) ?? {};
      const names = [...new Set([...Object.keys(kept), ...(full === shared ? [] : Object.keys(repoRunbooks(state, full) ?? {}))])].sort();
      return names.map((name) => ({ key: `${full}:${name}`, name, mine: Boolean(kept[name]), copy: Boolean(kept[name] && lib.find(name, SCOPES.kept)), on: EVENTS.filter((e) => bound(lib, e).includes(name)), repo: full, own: true, kept: Boolean(kept[name]) }));
    });
    return [...everyone, ...own];
  }

  // The library a Runbook of the popup is read from: a repo's own over every slot's.
  libFor(state, e) {
    return e.own ? libraryFor(state, e.repo) : libraryOf(state);
  }

  // The left list: those an event runs, under it, then the rest.
  nav(t, all) {
    // A Runbook under several events is listed under each, its id its name the first time.
    const seen = new Set();
    const item = (e, ev = null) => {
      const base = `runbooks-template-${e.key.replace(/[/:]/g, "-")}`;
      const id = seen.has(e.key) ? `${base}-${ev}` : base;
      seen.add(e.key);
      return navItem(t, id, KIND_ICON.section, e.name, e.key === this.template, (cx) => this.go(cx, { template: e.key }));
    };
    const everyone = all.filter((e) => !e.own);
    const repos = [...new Set(all.filter((e) => e.own).map((e) => e.repo))];
    return [
      ...EVENTS.flatMap((ev) => {
        const on = everyone.filter((e) => e.on.includes(ev));
        return on.length ? [label(t, `Runs when ${WHEN[ev]}`, { first: true }), ...on.map((e) => item(e, ev))] : [];
      }),
      label(t, "Included or added by hand"),
      ...everyone.filter((e) => !e.on.length).map((e) => item(e)),
      ...repos.flatMap((repo) => [label(t, `In ${repo.split("/").pop()}`), ...all.filter((e) => e.own && e.repo === repo).map((e) => item(e))]),
    ];
  }

  make(cx) {
    const name = this.newName.value().trim();
    if (!name) return;
    this.ask(cx, { save: name, template: { items: [] } });
    this.newName.set_value("");
    this.go(cx, { template: name });
  }

  // A fresh id for an item added to the Runbook, among its own.
  freshId(items) {
    const taken = new Set(items.flatMap((x) => [x.id, ...(x.lanes ?? []).map((l) => l.id)]));
    let id;
    do id = `s${(this.made += 1)}`;
    while (taken.has(id));
    return id;
  }

  // The task edited (or added, `id` null) saved: its text, kind, and what its kind needs.
  saveStep(cx, items) {
    const e = this.editing;
    const text = this.stepText.value().trim();
    const kind = e.kind;
    const extra = this.stepWith.value().trim();
    let rest = {};
    try {
      rest = this.stepRest.value().trim() ? JSON.parse(this.stepRest.value()) : {};
      if (!rest || typeof rest !== "object" || Array.isArray(rest)) throw new Error();
    } catch {
      this.error = "What else it's given is JSON: an object of its fields.";
      return cx.notify();
    }
    const args = kind === "script" ? this.stepArgs.value().trim().split(/\s+/).filter(Boolean) : [];
    this.editing = null;
    this.error = null;
    if (!text) return cx.notify();
    const { with: _w, ...base } = e.item ?? {};
    const given = WITH[kind] ? { ...rest, ...(extra ? { [WITH[kind][0]]: extra } : {}), ...(args.length ? { args } : {}) } : {};
    const step = { ...base, id: e.item?.id ?? this.freshId(items), kind, text, ...(Object.keys(given).length ? { with: given } : {}) };
    if (e.item) this.ask(cx, { apply: this.name, op: { edit: e.item.id, step } });
    else this.ask(cx, { apply: this.name, op: { add: step, after: items.at(-1)?.id ?? null } });
  }

  edit(cx, item) {
    this.editing = { item, kind: item?.kind ?? "work" };
    this.stepText.set_value(tokenized(item?.text ?? "", (ref) => this.labelOf(ref)));
    this.picking = null;
    const main = item && WITH[item.kind] ? WITH[item.kind][0] : null;
    this.stepWith.set_value(main ? String(item.with?.[main] ?? "") : "");
    const { [main]: _m, args = [], ...rest } = item?.with ?? {};
    this.stepArgs.set_value(item?.kind === "script" ? args.join(" ") : "");
    this.stepRest.set_value(Object.keys(rest).length ? JSON.stringify(rest) : "");
    this.stepText.focus();
    if (!this.skills) {
      this.skills = [];
      cx.spawn(async (cx) => {
        this.skills = (await skillsOf().catch(() => null))?.groups ?? [];
        cx.notify();
      });
    }
    cx.notify();
  }

  // A { typed in the task's text opens the picker, its choice taking the {'s place.
  typed(cx) {
    const { start, end } = this.stepText.selected_range();
    const inToken = this.stepText.tokens().some((x) => x.range.start < start && start <= x.range.end);
    if (this.picking || start !== end || this.stepText.value()[start - 1] !== "{" || inToken) return;
    this.open(cx, start - 1);
  }

  open(cx, brace = null) {
    this.picking = { brace, query: "", at: 0 };
    this.pickHandle.focus();
    cx.notify();
  }

  dismiss(cx) {
    this.picking = null;
    this.stepText.focus();
    cx.notify();
  }

  // Puts the option picked where the cursor is, over the { that opened the picker: one pill.
  pick(cx, token) {
    const brace = this.picking?.brace;
    if (brace != null && this.stepText.value()[brace] === "{") this.stepText.set_selected_range({ start: brace, end: brace + 1 });
    this.stepText.replace_with_token(token);
    this.dismiss(cx);
  }

  // The picker's keys: typing searches, ↑ ↓ move, Enter or Tab picks, Esc closes, Backspace past the start takes the {
  // that opened it too.
  key(cx, e, items) {
    const p = this.picking;
    if (!p) return;
    const flat = this.matching(items).flatMap((g) => g.options);
    const k = e.key;
    if (k === "escape") this.dismiss(cx);
    else if (k === "up") p.at = Math.max(0, p.at - 1);
    else if (k === "down") p.at = Math.min(flat.length - 1, p.at + 1);
    else if (k === "enter" || k === "tab") {
      if (flat[p.at]) flat[p.at].onPick(cx);
    } else if (k === "backspace") {
      if (p.query) p.query = p.query.slice(0, -1);
      else {
        if (p.brace != null && this.stepText.value()[p.brace] === "{") {
          this.stepText.set_selected_range({ start: p.brace, end: p.brace + 1 });
          this.stepText.replace("");
        }
        this.dismiss(cx);
      }
    } else if (e.key_char && e.key_char.length === 1 && !e.modifiers?.platform && !e.modifiers?.control) {
      p.query += e.key_char;
      p.at = 0;
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  // The options matching what's typed, in their groups: every word typed in the name or what it is.
  matching(items) {
    const words = (this.picking?.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    return this.options(items)
      .map((g) => ({ ...g, options: g.options.filter((o) => words.every((w) => `${o.name} ${o.detail ?? ""} ${g.title}`.toLowerCase().includes(w))) }))
      .filter((g) => g.options.length);
  }

  // A reference's label in its pill: a fact by its name, an earlier task's result, note or Option by that task's.
  labelOf(ref) {
    if (FACTS[ref]) return FACTS[ref][0];
    if (ref === "original") return "Original text";
    const [address, field] = [ref.slice(0, ref.lastIndexOf(".")), ref.slice(ref.lastIndexOf(".") + 1)];
    return address ? `${address.split("/").pop()} ${field}` : ref;
  }

  // What can be inserted into the task being edited, each one pill, by where it comes from in the order the Runbook
  // runs: the slot's facts, each task before this one (its result, its note, its Options), the text it replaces, and
  // the hub's skills.
  options(items) {
    const e = this.editing;
    const at = e?.item ? items.findIndex((x) => x.id === e.item.id) : items.length;
    const earlier = items.slice(0, at < 0 ? items.length : at).filter((x) => KINDS.some(([k]) => k === x.kind));
    const option = (id, token, detail) => ({ id: id.replace(/[^a-z0-9]+/gi, "-"), name: token.label, detail, onPick: (cx) => this.pick(cx, token) });
    const ref = (r, detail) => option(r, { id: r, text: `{${r}}`, label: this.labelOf(r) }, detail);
    const RESULT = { work: "what the agent closed it with", replace: "what the agent closed it with", script: "the script's whole output", action: "its answer", wait: "what it waited on" };
    const short = (text) => (text.length > 56 ? `${text.slice(0, 55)}…` : text);
    return [
      { icon: "mods/coordinator/git-branch.svg", title: "This slot", options: Object.keys(factsOf({}, "repo@group")).map((k) => ref(k, FACTS[k]?.[1])) },
      ...earlier.map((x) => ({
        icon: KIND_ICON[x.kind],
        title: short(x.text),
        options: [
          ref(`${x.id}.result`, RESULT[x.kind] ?? "what it produced"),
          ref(`${x.id}.note`, "what was said as it closed"),
          ...Object.keys(x.options ?? {}).map((o) => ref(`${x.id}.${o}`, `the Option chosen there: ${x.options[o].choices.join(" or ")}`)),
        ],
      })),
      ...(e?.item ? [{ icon: "mods/coordinator/replace.svg", title: "This task", options: [ref("original", "the text of the task this one replaces")] }] : []),
      { icon: "mods/coordinator/skills.svg", title: "Skills", options: (this.skills ?? []).flatMap((g) => g.skills.map((name) => option(`skill-${g.name}-${name}`, skillToken(`${g.name}:${name}`), g.about?.[name] || g.title || g.name))) },
    ];
  }

  editor(t, items) {
    const e = this.editing;
    e.items = items;
    return v_flex().id("tpl-step-editor").flex_1().min_w(0).gap(6)
      .child(picker(t, "tpl-insert", textArea(t, this.stepText, false, "tpl-step-text", { pills: true }), {
        open: Boolean(this.picking), handle: this.pickHandle, query: this.picking?.query ?? "", groups: this.picking ? this.matching(items) : [], highlight: this.picking?.at ?? 0,
        onKey: (e, cx) => this.key(cx, e, items), onDismiss: (cx) => this.dismiss(cx),
      }))
      .child(h_flex().gap(6).items_center()
        .child(words(t, "Type { to insert what the slot knows, an earlier task's result, or a skill.", { size: "meta", tone: "dim", grow: true }))
        .child(button(t, "tpl-insert-open", "Insert", (cx) => this.open(cx), { kind: "quiet", tooltip: "Insert a reference where the cursor is" })))
      .child(segmented(t, "tpl-kind", KINDS, e.kind, (kind, cx) => {
        e.kind = kind;
        cx.notify();
      }))
      .when(Boolean(WITH[e.kind]), (el) => el.child(words(t, WITH[e.kind]?.[1] ?? "", { size: "meta", tone: "dim" })).child(inputField(t, "tpl-step-with", this.stepWith)))
      .when(e.kind === "script", (el) => el.children(this.scriptPicker(t)))
      .when(Boolean(WITH[e.kind]), (el) => el.child(words(t, "Anything else it's given (JSON, optional)", { size: "meta", tone: "dim" })).child(inputField(t, "tpl-step-rest", this.stepRest)))
      .child(h_flex().gap(6)
        .child(button(t, "tpl-step-save", `Save to ${this.name}`, (cx) => this.saveStep(cx, items), { kind: "primary" }))
        .child(button(t, "tpl-step-cancel", "Cancel", (cx) => {
          this.editing = null;
          cx.notify();
        }, { kind: "quiet" })));
  }

  // A Script Step's script picked from the approved ones (a click names it), and its arguments, with what the one named
  // takes.
  scriptPicker(t) {
    const approved = poolOf(hubState()).filter((s) => s.approved);
    const named = approved.find((s) => s.id === this.stepWith.value().trim());
    return [
      h_flex().gap(6).flex_wrap().children(approved.map((s) => button(t, `tpl-script-${s.id.replace("/", "-")}`, s.id, (cx) => {
        this.stepWith.set_value(s.id);
        cx.notify();
      }, { kind: "quiet", selected: named?.id === s.id, tooltip: s.approved.description ?? s.id }))),
      words(t, `Arguments${named ? `: ${named.id} takes ${named.approved.args ?? "none"}` : ""}. Left empty for one that takes some, the agent runs it, giving them.`, { size: "meta", tone: "dim" }),
      inputField(t, "tpl-step-args", this.stepArgs),
    ];
  }

  // A task dragged by its grip onto another takes its place: after it when it was above, before it when below.
  press(cx, id) {
    this.dragging = id;
    this.overId = null;
    cx.notify();
  }

  pointer(cx, id, e) {
    if (!this.dragging) return;
    if (!e.pressed_button) return this.release(cx);
    const { x, y } = e.local_position;
    const inside = x >= 0 && y >= 0 && x < e.bounds.width && y < e.bounds.height;
    if (inside === (this.overId === id)) return;
    this.overId = inside ? id : null;
    cx.notify();
  }

  drop(cx, items) {
    const from = items.findIndex((x) => x.id === this.dragging);
    const to = items.findIndex((x) => x.id === this.overId);
    const id = this.dragging;
    this.release(cx);
    if (from < 0 || to < 0 || from === to) return;
    this.ask(cx, { apply: this.name, op: { move: id, after: to > from ? items[to].id : items[to - 1]?.id ?? null } });
  }

  release(cx) {
    this.dragging = null;
    this.overId = null;
    cx.notify();
  }

  // An item of a Runbook as the popup lists it: a task by its kind, an Include naming what it includes (a click
  // opening it), Lanes naming theirs.
  itemRow(t, x, items, changed) {
    const id = `tpl-step-${x.id}`;
    const common = {
      dragged: this.dragging === x.id,
      onPress: (cx) => this.press(cx, x.id),
      onPointer: this.dragging ? (cx, e) => this.pointer(cx, x.id, e) : null,
      onRemove: (cx) => this.confirm(cx, { title: `Remove ${x.text ?? x.include?.join(", ") ?? "these Lanes"} from ${this.name}?`, about: "Slots using it keep their own copy until you Re-apply it there.", label: "Remove", change: { apply: this.name, op: { remove: x.id } } }),
    };
    if (x.include) return stepRow(t, id, { ...common, glyph: icon(t, KIND_ICON.section), text: x.include.join(", "), detail: x.to ? "run by a slot of its own" : "included: click to open it", onClick: (cx) => this.go(cx, { template: x.include[0] }) });
    if (x.lanes) return stepRow(t, id, { ...common, glyph: icon(t, KIND_ICON.lanes), text: `Side by side: ${x.lanes.map((l) => l.include.join(", ")).join(" · ")}` });
    const editing = this.editing?.item?.id === x.id;
    return stepRow(t, id, {
      ...common,
      glyph: icon(t, KIND_ICON[x.kind] ?? KIND_ICON.work),
      text: x.text,
      detail: [detailOf(x), changed.has(x.id) ? "changed from Coordinator's" : null].filter(Boolean).join(" · ") || null,
      editor: editing ? this.editor(t, items) : null,
      onClick: (cx) => this.edit(cx, x),
    });
  }

  startAdding(cx, what) {
    this.adding = this.adding === what ? null : what;
    cx.notify();
  }

  // What adds to the end: a task, an Include of another Runbook, or Lanes; the latter two pick a Runbook first.
  adder(t, state, items) {
    if (this.editing && !this.editing.item) return [stepRow(t, "tpl-step-new", { glyph: icon(t, KIND_ICON[this.editing.kind]), text: "", editor: this.editor(t, items) })];
    const after = items.at(-1)?.id ?? null;
    const others = this.entries(state).map((e) => e.name).filter((n) => n !== this.name);
    const picked = (cx, name) => {
      const id = this.freshId(items);
      const item = this.adding === "lanes" ? { id, lanes: [{ id: this.freshId(items), include: [name] }] } : { id, include: [name] };
      this.adding = null;
      this.ask(cx, { apply: this.name, op: { add: item, after } });
    };
    return [
      h_flex().gap(6).pt(6)
        .child(button(t, "tpl-add-step", "Add a task", (cx) => this.edit(cx, null), { kind: "quiet", icon: "mods/workspace-chrome/plus.svg" }))
        .child(button(t, "tpl-include", "Include a Runbook", (cx) => this.startAdding(cx, "include"), { kind: "quiet", selected: this.adding === "include" }))
        .child(button(t, "tpl-lanes", "Side by side", (cx) => this.startAdding(cx, "lanes"), { kind: "quiet", selected: this.adding === "lanes" })),
      ...(this.adding
        ? [h_flex().gap(6).pt(6).flex_wrap().children(others.map((name) => button(t, `tpl-include-${name}`, name, (cx) => picked(cx, name), { kind: "secondary" })))]
        : []),
    ];
  }

  // The Runbook picked: what it is, the events that run it, its tasks, what adds to them, the slots using it.
  pane(t, state, e) {
    const name = e.name;
    const { yours = {} } = templatesOf(state);
    const lib = this.libFor(state, e);
    this.target = e.kept ? ["repo-runbooks", e.repo.split("/").pop()] : ["templates", "hub"];
    // The Runbook's name, which its changes name it by (its key names a repo's with its repo).
    this.name = name;
    let items;
    try {
      items = templateOf(lib, name).items;
    } catch (err) {
      return [failure(t, err.message)];
    }
    if (e.repo && !e.kept) return this.kept(t, state, e, lib, items);
    const mine = e.kept ? keptRunbooks(state, e.repo)[name] : yours[name];
    // What it inherits of its name from below: Coordinator's for the user's, any below the repo's for a repo's.
    const below = lib.find(name, e.kept ? SCOPES.kept : SCOPES.yours);
    const short = e.repo?.split("/").pop();
    const changed = new Set((mine?.from === name ? mine.overrides ?? [] : []).flatMap((o) => [o.edit, o.add?.id].filter(Boolean)));
    const used = runbooks(state).filter(([, tree]) => uses(tree, name));
    let count = 0;
    try {
      count = stepsOf(resolve({ sections: { "": [{ add: { id: name, include: [name] } }] } }, lib).items).length;
    } catch {}
    const rows = items.map((x) => this.itemRow(t, x, items, changed));
    const whose = e.kept
      ? [`${short}'s own, kept by the hub: its slots use it over any other of its name, and its agents change it too.`, below && mine?.from === name ? "What you haven't changed follows the one below it." : null]
      : [e.copy ? "Yours, from Coordinator's: what you haven't changed follows Coordinator's." : mine ? "Yours." : "Coordinator's: a change makes your copy of it."];
    const over = items.findIndex((x) => x.id === this.overId);
    const from = items.findIndex((x) => x.id === this.dragging);
    if (this.dragging && over >= 0 && over !== from) rows.splice(over > from ? over + 1 : over, 0, dropLine(t, "tpl-drop"));
    return [
      h_flex().items_center().gap(6)
        .child(words(t, name, { size: "title", weight: "bold", grow: true }))
        .child(button(t, "tpl-duplicate", "Duplicate", (cx) => this.ask(cx, { save: `${name}-copy`, template: mine ?? below.template }), { kind: "quiet" }))
        .when(!e.kept, (el) => el.child(button(t, "tpl-for-repo", "Copy for a repo", (cx) => {
          this.forRepo = !this.forRepo;
          cx.notify();
        }, { kind: "quiet", selected: this.forRepo, tooltip: "A repo's own copy, inheriting this one: its slots use it instead" })))
        .when(Boolean(mine) && !below, (el) => el.child(button(t, "tpl-delete", "Delete", (cx) => this.confirm(cx, { title: `Delete ${name}?`, about: "Slots using it keep their own copy.", label: "Delete", change: { remove: name }, then: { template: null } }), { kind: "quiet" })))
        .when(Boolean(mine) && Boolean(below), (el) => el.child(button(t, "tpl-reset", e.kept ? "Reset" : "Reset to Coordinator's", (cx) => {
          this.ask(cx, { remove: name });
          if (e.kept) this.go(cx, { template: null });
        }, { kind: "quiet", tooltip: e.kept ? `Remove ${short}'s own, so its slots use the one below` : "Remove your changes" }))),
      ...(this.forRepo && !e.kept
        ? [h_flex().gap(6).flex_wrap().children((state.repos ?? []).map((full) => button(t, `tpl-for-repo-${full.replace("/", "-")}`, full, (cx) => {
          this.forRepo = false;
          this.ask(cx, { save: name, template: { from: name } }, ["repo-runbooks", full.split("/").pop()]);
          this.go(cx, { template: `${full}:${name}` });
        }, { kind: "quiet" })))]
        : []),
      note(t, [`${count} task${count === 1 ? "" : "s"}.`, ...whose.filter(Boolean), `Changing it changes none of the ${used.length} slot${used.length === 1 ? "" : "s"} using it until you Re-apply it there.`].join(" ")),
      label(t, "Runs when"),
      h_flex().gap(6).flex_wrap()
        .children(EVENTS.map((ev) => button(t, `tpl-on-${ev}`, WHEN[ev], (cx) => this.bind(cx, e, ev, !e.on.includes(ev)), { kind: "quiet", selected: e.on.includes(ev), tooltip: e.on.includes(ev) ? `Stop running it when ${WHEN[ev]}` : e.kept ? `Run it in ${short}'s slots whenever ${WHEN[ev]}, instead of the default` : `Add it to a slot's Runbook whenever ${WHEN[ev]}` }))),
      label(t, "Tasks"),
      v_flex().id("tpl-steps").w_full().when(Boolean(this.dragging), (el) => el.on_window_mouse_up("left", (_e, cx) => this.drop(cx, items))).children(rows),
      ...this.adder(t, state, items),
      ...(used.length ? [label(t, "Used by"), ...used.map(([slot, tree]) => listRow(t, `tpl-used-${slot}`, { name: slot, detail: standing(tree), onClick: (cx) => this.openSlot(cx, slot) }))] : []),
    ];
  }

  // A Runbook kept in a repo, read-only here (changed in the repo, by a landing): its tasks, the events it runs on,
  // and Duplicate, making the user's own copy.
  kept(t, state, e, lib, items) {
    const t0 = lib.find(e.name).template;
    let count = 0;
    try {
      count = stepsOf(resolve({ sections: { "": [{ add: { id: e.name, include: [e.name] } }] } }, lib).items).length;
    } catch {}
    const rows = items.map((x) => stepRow(t, `tpl-step-${x.id}`, {
      glyph: icon(t, x.include ? KIND_ICON.section : x.lanes ? KIND_ICON.lanes : KIND_ICON[x.kind] ?? KIND_ICON.work),
      text: x.include ? x.include.join(", ") : x.lanes ? `Side by side: ${x.lanes.map((l) => l.include.join(", ")).join(" · ")}` : x.text,
      detail: x.include || x.lanes ? null : detailOf(x),
    }));
    const on = (t0.on ?? []).filter((ev) => WHEN[ev]);
    return [
      h_flex().items_center().gap(6)
        .child(words(t, e.name, { size: "title", weight: "bold", grow: true }))
        .child(button(t, "tpl-duplicate", "Duplicate", (cx) => this.ask(cx, { save: `${e.name}-copy`, template: t0 }), { kind: "quiet" })),
      note(t, [`${count} task${count === 1 ? "" : "s"}.`, `Kept in ${e.repo}: change it there, in .coordinator/runbooks/${e.name}.json.`, e.own ? `Its slots use it over any other of its name.` : `Every slot uses it over yours and Coordinator's of its name.`].join(" ")),
      ...(on.length ? [note(t, `Runs when ${on.map((ev) => WHEN[ev]).join(", ")}${e.own ? `, in ${e.repo.split("/").pop()}'s slots` : ""}.`)] : []),
      label(t, "Tasks"),
      v_flex().id("tpl-steps").w_full().children(rows),
    ];
  }

  // The repo whose Runbooks every slot uses over the user's and Coordinator's (the hub's `runbooks_repo`), picked
  // from the hub's repos.
  sharedRepo(t, state) {
    const now = state.hub?.runbooks_repo ?? null;
    const errors = (state.repos ?? []).flatMap((full) => state.repoOwn?.[full]?.runbookErrors ?? []);
    return [
      h_flex().gap(6).items_center().pt(8)
        .child(words(t, "Runbooks repo", { size: "small", tone: "muted" }))
        .child(button(t, "runbooks-repo", now ?? "None", (cx) => {
          this.pickingRepo = !this.pickingRepo;
          cx.notify();
        }, { kind: "quiet", selected: this.pickingRepo, tooltip: "A repo whose .coordinator/runbooks every slot uses, over yours and Coordinator's" })),
      ...(this.pickingRepo
        ? [h_flex().gap(6).flex_wrap().children([null, ...(state.repos ?? [])].map((full) => button(t, full ? `runbooks-repo-${full.replace("/", "-")}` : "runbooks-repo-none", full ?? "None", (cx) => {
          this.pickingRepo = false;
          cx.spawn(async (cx) => {
            await writeHubSettings({ runbooks_repo: full }).catch((err) => {
              this.error = err.message;
            });
            cx.notify();
          });
          cx.notify();
        }, { kind: full === now ? "secondary" : "quiet" })))]
        : []),
      ...errors.map((x) => failure(t, x)),
    ];
  }

  // Runs the Runbook `e` on the event `ev` too, or no longer; the others run on it stay.
  bind(cx, e, ev, on) {
    this.ask(cx, { bind: e.name, on: on ? [...e.on, ev] : e.on.filter((x) => x !== ev) });
  }

  openSlot(cx, slot) {
    pick(slot);
    showSlot();
    this.close();
    cx.notify();
  }

  render(t) {
    const state = hubState();
    const all = state ? this.entries(state) : [];
    const shown = all.find((e) => e.key === this.template) ?? all.find((e) => e.on.length) ?? all[0] ?? null;
    if (shown) this.template = shown.key;
    const naming = this.naming
      ? [h_flex().gap(6).pt(8).items_center()
        .child(inputField(t, "runbooks-new-name", this.newName))
        .child(button(t, "runbooks-new-save", "Make it", (cx) => this.make(cx), { kind: "primary" }))]
      : [];
    const nav = surface(v_flex().id("runbooks-nav").flex_none().w(220).h_full().p(10).gap(2).overflow_y_scrollbar(), t, "divider").children(this.nav(t, all));
    const body = v_flex().id("runbooks-pane").flex_1().min_w(0).h_full().px(20).py(14).gap(4).overflow_y_scrollbar()
      .children(naming)
      .children(this.confirmation(t))
      .children(state ? this.sharedRepo(t, state) : [])
      .children(!state ? [note(t, "Waiting for the hub's State.")] : shown ? this.pane(t, state, shown) : [note(t, "No Runbooks yet.")])
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)));
    return dialogFrame(v_flex().id("runbooks").size_full().min_h(0).p(18).gap(10), t)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          cx.stop_propagation();
          this.close();
        }
      })
      .child(dialogHeader(t, "Runbooks", () => this.close(), button(t, "runbooks-new", "New Runbook", (cx) => {
        this.naming = true;
        this.newName.focus();
        cx.notify();
      }, { kind: "quiet", icon: "mods/workspace-chrome/plus.svg" })))
      .child(h_flex().flex_1().min_h(0).items_start().child(nav).child(body));
  }
}

// How many of the slots' Runbooks wait for the user now, worked out once per State: the panel's header draws it, and
// resolving every slot's Runbook on each draw ran the draw past Herdr's budget for one.
const waitingKept = new WeakMap();
function waitingCount(state) {
  if (!state) return 0;
  if (!waitingKept.has(state)) waitingKept.set(state, runbooks(state).filter(([, tree]) => tree.held || next(tree).running.some((x) => x.kind === "wait" && x.with?.for === "user")).length);
  return waitingKept.get(state);
}

export default {
  name: "templates",
  headerButtons: (t) => [countButton(t, "co-runbooks", KIND_ICON.section, "Runbooks", waitingCount(hubState()), () => openRunbook())],
  dialogs: { runbooks: RunbooksDialog },
};
