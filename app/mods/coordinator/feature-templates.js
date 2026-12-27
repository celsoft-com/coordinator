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
import { hubState, follow, prepare } from "./hub-state.js";
import { changeFeature, busTypes } from "./hub-features.js";
import { pick } from "./slots.js";
import { showSlot } from "./layout.js";
import { button, inputField, textArea, chooser, icon, words, segmented, dropLine, surface, info } from "./ui-controls.js";
import { dialogFrame, dialogHeader, navItem, label, listRow, stepRow, note, failure, countButton, decision, picker, formRow, pillKey, callout } from "./ui.js";
import { resolve, next, bound, templateOf, onRunbook } from "./shared/runbook.js";
import { askOf, asksUser } from "./shared/waits.js";
import { treeOf } from "./shared/feature-runbook.js";
import Templates, { libraryOf, libraryFor, repoRunbooks, keptRunbooks, EVENTS, ALWAYS, SCOPES, WHEN } from "./shared/feature-templates.js";
import { writeHubSettings } from "./hub.js";
import { poolOf } from "./feature-scripts.js";
import { skillsOf } from "./hub-skills.js";

export const KIND_ICON = { work: "mods/coordinator/hammer.svg", wait: "mods/coordinator/hourglass.svg", script: "mods/coordinator/square-terminal.svg", action: "mods/coordinator/zap.svg", replace: "mods/coordinator/replace.svg", section: "mods/coordinator/book-open-check.svg", lanes: "mods/coordinator/columns-2.svg" };
// Each kind's name, and what it does: under the kind picked, and as its icon's tooltip.
const KIND_NAME = { work: "Work", wait: "Wait", script: "Script", action: "Action", replace: "Replace", section: "Runbook", lanes: "Lanes" };
const KIND_ABOUT = {
  work: "The agent does what it says, and closes it.",
  wait: "Coordinator waits, then goes on by itself.",
  script: "Coordinator runs an approved managed script for the slot.",
  action: "Coordinator runs one of the slot's bus types, as the slot.",
  replace: "The agent replaces it with what fits: tasks, an Include, or a script and a Script task.",
  section: "Another Runbook, its tasks run here in order.",
  lanes: "Runbooks run side by side.",
};
export const kindTip = (kind) => `${KIND_NAME[kind] ?? KIND_NAME.work}: ${KIND_ABOUT[kind] ?? KIND_ABOUT.work}`;
// Kinds whose task has nothing beside its text.
const AGENT_ONLY = new Set(["work", "replace"]);
// The form's fields made with it, and what each says while empty.
const FORM_FIELDS = { label: "Approve", document: "its name, such as an earlier task's result", title: "how you're shown it (optional)", slot: "repo@group", step: "plan/approve", args: "words and references, separated by spaces", if: "a value" };
const KINDS = [["work", "Work"], ["wait", "Wait"], ["script", "Script"], ["action", "Action"], ["replace", "Replace"]];
export const WAITS_ON = { user: "you", document: "a document's approval", plan: "the plan's approval", step: "another slot's task" };
// Each event a Runbook runs on, in words.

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
// A task's kind by name, with what it waits on, runs or does, in words.
export function detailOf(x) {
  if (x.kind === "wait" && x.with?.for === "document" && x.with.document) return `Wait for your approval of ${x.with.document}`;
  if (askOf(x)) return `Wait for you to ${askOf(x).says(x)}`;
  if (x.kind === "wait") return `Wait for ${WAITS_ON[x.with?.for] ?? x.with?.for ?? "nothing named"}`;
  if (x.kind === "script") return `Script: ${x.with?.script ?? "none named"}`;
  if (x.kind === "action" && x.waiting?.landing) return `Action: ${x.with?.action}, waiting for the landing`;
  if (x.kind === "action") return `Action: ${x.with?.action ?? "none named"}`;
  if (x.kind === "replace") return "Replace: the agent puts what fits in its place";
  return "Work for the agent";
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

// Each fact a task names in braces (shared/feature-runbook.js factsOf, and {source} from a created event): its label and what it is.
const FACTS = {
  repo: ["Repo", "the slot's repo"], slot: ["Slot", "its address, repo@group"], branch: ["Branch", "its branch"],
  worktree: ["Worktree", "its worktree's folder"], machine: ["Machine", "where its agent runs"], group: ["Group", "the group it works in"],
  lead: ["Lead", "its group's lead"], issue: ["Issue", "the issue it works on, repo#name"], issue_title: ["Issue title", "that issue's title"],
  leash: ["Leash", "that issue's leash: gated or free"],
  role: ["Role", "its part in its group: lead, follower (one-off), kept (a Kept Follower) or alone (no lead)"],
  source: ["Source", "created issue's source: feedback (its Feedback) or new (New issue in its Slot view), in a Runbook the created event added"],
};

// A skill named in a task, as words the agent reads, drawn as one pill.
export const skillToken = (full) => ({ id: `skill:${full}`, text: `the \`${full}\` skill`, label: `${full.split(":").pop()} skill` });

// A bus type named in a task, as the agent reads it (in backticks), drawn as code: something the agent sends, never a
// value filled in as a {reference} is.
export const busToken = (type) => ({ id: `bus:${type}`, text: `\`${type}\``, label: type });

// The hub's bus types an Action Step can run (`coord catalog --runbook`), read once while the mod is loaded and kept
// for every copy of it (`typesKnown`), asked again while none came.
let busKnown = [];
export async function knownTypes() {
  if (!busKnown.length) busKnown = [await busTypes().catch(() => [])].flat().filter((x) => x?.type);
  return busKnown;
}
export const typesKnown = () => busKnown;

// A reference's label in its pill: a fact by its name, an earlier task's result, note or Option by that task's id.
export function refLabel(ref) {
  if (FACTS[ref]) return FACTS[ref][0];
  if (ref === "original") return "Original text";
  const [address, field] = [ref.slice(0, ref.lastIndexOf(".")), ref.slice(ref.lastIndexOf(".") + 1)];
  return address ? `${address.split("/").pop()} ${field}` : ref;
}

// A task's text with each {reference} and each skill named in it made one pill (an inline token), labelled by `label`,
// and each bus type named in backticks (of `types`, their names) one token drawn as code.
export const tokenized = (text, label, types = []) => ({
  text,
  tokens: [...text.matchAll(/\{([^{}\s]+)\}|the `([^`\s]+:[^`\s]+)` skill|`([a-z_]+)`/g)]
    .filter((m) => !m[3] || types.includes(m[3]))
    .map((m) => ({
      range: { start: m.index, end: m.index + m[0].length },
      token: m[1] ? { id: m[1], text: m[0], label: label(m[1]) } : m[2] ? skillToken(m[2]) : busToken(m[3]),
    })),
});

const RESULT = { work: "what the agent closed it with", replace: "what the agent closed it with", script: "the script's whole output", action: "its answer", wait: "what it waited on" };
const firstSentence = (text) => (text ?? "").split(/(?<=\.)\s/)[0];

// What a token of a task's text stands for, in words: a bus type, what the agent sends it for; a reference, where its
// value comes from and when it's filled; a skill, what it is. `skills` the hub's skill groups, `types` its bus types,
// `earlier` the tasks before it.
export function explainRef(ref, { skills = [], types = [], earlier = [] } = {}) {
  if (ref.startsWith("bus:")) {
    const type = ref.slice(4);
    const about = firstSentence(types.find((x) => x.type === type)?.about);
    return `The bus type ${type}, which the agent sends${about ? `: ${about}` : "."}`;
  }
  if (ref.startsWith("skill:")) {
    const full = ref.slice(6);
    const [group, name] = [full.slice(0, full.lastIndexOf(":")), full.slice(full.lastIndexOf(":") + 1)];
    const about = (skills ?? []).find((g) => g.name === group)?.about?.[name];
    return `The agent is told to invoke the ${name} skill (${group})${about ? `: ${about}` : "."}`;
  }
  if (FACTS[ref]) {
    const what = FACTS[ref][1];
    return `${/^(the slot's|its) /.test(what) ? what.replace(/^(the slot's|its) /, "This slot's ") : what.charAt(0).toUpperCase() + what.slice(1)}, filled in as the task is handed out.`;
  }
  if (ref === "original") return "The text of the task this one replaces.";
  const [address, field] = [ref.slice(0, ref.lastIndexOf(".")), ref.slice(ref.lastIndexOf(".") + 1)];
  const x = earlier.find((i) => i.id === address.split("/").pop());
  if (!x) return `The ${field} of a task ${address}, which isn't before this one here: it's left as written until a task of that name has finished.`;
  const what = `“${x.text.length > 60 ? `${x.text.slice(0, 59)}…` : x.text}”`;
  if (field === "result") return `What ${what} gives once finished: ${RESULT[x.kind] ?? "its result"}.`;
  if (field === "note") return `What was said as ${what} closed.`;
  return `The ${field} Option chosen at ${what}: ${x.options?.[field]?.choices?.join(" or ") ?? "a value"}.`;
}

// A token's tooltip in a task's text: explainRef's words, a {reference} led by itself as written.
export function tipOf(token, given) {
  const words = explainRef(token.id, given);
  return token.text.startsWith("{") ? `${token.text}: ${words.charAt(0).toLowerCase()}${words.slice(1)}` : words;
}

class RunbooksDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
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
    this.stepText.on("change", (_e, cx) => this.typed(cx, "text"));
    // The reference picker while open: { brace (where the { typed to open it is, or null), query, at (the option
    // highlighted) }; it holds the keyboard itself.
    this.picking = null;
    this.pickHandle = cx.focus_handle();
    // The skill groups on the hub, read as a task is first edited, for the editor's Insert.
    this.skills = null;
    // The fields of a task's form, by what they set: each takes references as pills, a { opening the picker on it.
    this.fields = {};
    for (const [name, placeholder] of Object.entries(FORM_FIELDS)) this.withField(name, placeholder);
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
    closeOverlay(this.overlay);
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
        return on.length ? [label(t, `Runs when ${WHEN[ev]}`, { first: true, about: `Coordinator adds each of these to a slot's Runbooks when ${WHEN[ev]} there, in every repo but one with its own for this.` }), ...on.map((e) => item(e, ev))] : [];
      }),
      label(t, "Included or added by hand", { about: "Nothing runs these by itself: another Runbook includes them, or you or an agent add one to a slot." }),
      ...everyone.filter((e) => !e.on.length).map((e) => item(e)),
      ...repos.flatMap((repo) => [label(t, `In ${repo.split("/").pop()}`, { about: `${repo}'s own Runbooks: only ${repo.split("/").pop()}'s slots use them, over any other of the same name. Kept in its .coordinator/runbooks on its default branch, or on the hub when made here.` }), ...all.filter((e) => e.own && e.repo === repo).map((e) => item(e))]),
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
  // A form field: made once (in the constructor, or as an Action's bus type is picked), a { typed in it opening the
  // picker on it.
  withField(name, placeholder = "") {
    if (!this.fields[name]) {
      this.fields[name] = fieldState(`runbooks.with.${name}`, InputState, { placeholder });
      this.fields[name].on("change", (_e, cx) => this.typed(cx, `with:${name}`));
    }
    return this.fields[name];
  }

  // The task's settings from its form: its kind's `with`, and `if` from Only when; what the form doesn't show is kept.
  saveStep(cx, items) {
    const e = this.editing;
    const text = this.stepText.value().trim();
    const val = (name) => this.fields[name]?.value().trim() ?? "";
    if (!text) return this.fail(cx, "Say what the task is.");
    const w = e.kind === e.item?.kind ? { ...e.rest } : {};
    if (e.kind === "wait") {
      w.for = e.for;
      if (e.for === "user" && val("label")) w.label = val("label");
      if (e.for === "user" && val("document")) w.document = val("document");
      if (e.for === "document") {
        if (!val("document")) return this.fail(cx, "Name the document it waits on.");
        Object.assign(w, { document: val("document") }, val("title") ? { title: val("title") } : {});
      }
      if (e.for === "step") {
        if (!val("slot") || !val("step")) return this.fail(cx, "Name the slot and its task it waits on.");
        Object.assign(w, { slot: val("slot"), step: val("step") });
      }
    }
    if (e.kind === "script") {
      if (!e.script) return this.fail(cx, "Choose the script it runs.");
      Object.assign(w, { script: e.script }, val("args") ? { args: val("args").split(/\s+/) } : {});
    }
    if (e.kind === "action") {
      if (!e.action) return this.fail(cx, "Choose what it runs.");
      w.action = e.action;
      for (const [name, schema] of Object.entries(this.bodyOf(e.action))) {
        const v = val(`body.${name}`);
        if (v) w[name] = schema.type === "boolean" && /^(true|false)$/.test(v) ? v === "true" : (schema.type === "integer" || schema.type === "number") && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
      }
    }
    const condition = e.if?.subject && val("if") !== "" ? `{${e.if.subject}}${e.if.op}${val("if")}` : null;
    this.editing = null;
    this.error = null;
    const { with: _w, if: _if, ...base } = e.item ?? {};
    const step = { ...base, id: e.item?.id ?? this.freshId(items), kind: e.kind, text, ...(AGENT_ONLY.has(e.kind) || !Object.keys(w).length ? {} : { with: w }), ...(condition ? { if: condition } : {}) };
    if (e.item) this.ask(cx, { apply: this.name, op: { edit: e.item.id, step } });
    else this.ask(cx, { apply: this.name, op: { add: step, after: items.at(-1)?.id ?? null } });
  }

  fail(cx, why) {
    this.error = why;
    cx.notify();
  }

  // An Action's bus type's body fields, as the hub's catalog gives them.
  bodyOf(type) {
    return typesKnown().find((x) => x.type === type)?.body?.properties ?? {};
  }

  // Each body field of an Action's bus type, as a form field, filled from `given`.
  actionFields(type, given = {}) {
    for (const [name, schema] of Object.entries(this.bodyOf(type))) {
      const f = this.withField(`body.${name}`, schema.description ?? "");
      f.set_value(tokenized(given[name] === undefined ? "" : String(given[name]), (ref) => this.labelOf(ref)));
    }
  }

  edit(cx, item) {
    const w = item?.with ?? {};
    const managed = { wait: ["for", "label", "document", "title", "slot", "step"], script: ["script", "args"], action: null }[item?.kind] ?? [];
    const m = /^\{([^{}]+)\}(!=|=)(.*)$/s.exec(item?.if ?? "");
    this.editing = {
      item,
      kind: item?.kind ?? "work",
      for: w.for ?? "user",
      script: item?.kind === "script" ? w.script ?? null : null,
      action: item?.kind === "action" ? w.action ?? null : null,
      if: m ? { subject: m[1], op: m[2] } : null,
      // What the form doesn't show, kept as it was (an Action's body fields are all shown once its type is known).
      rest: managed ? Object.fromEntries(Object.entries(w).filter(([k]) => !managed.includes(k))) : {},
    };
    const fill = (name, v) => this.fields[name].set_value(tokenized(v == null ? "" : String(v), (ref) => this.labelOf(ref)));
    const text = item?.text ?? "";
    this.stepText.set_value(tokenized(text, (ref) => this.labelOf(ref), typesKnown().map((x) => x.type)));
    for (const name of ["label", "document", "title", "slot", "step"]) fill(name, w[name]);
    fill("args", Array.isArray(w.args) ? w.args.join(" ") : w.args);
    fill("if", m?.[3] ?? "");
    this.picking = null;
    this.error = null;
    this.stepText.focus();
    cx.spawn(async (cx) => {
      if (!this.skills) this.skills = (await skillsOf().catch(() => null))?.groups ?? [];
      const known = typesKnown().length;
      const names = (await knownTypes()).map((x) => x.type);
      const e = this.editing;
      // Bus types named in its text become code once they're known, unless it's been typed in since.
      if (!known && e?.item === item && this.stepText.value() === text) this.stepText.set_value(tokenized(text, (ref) => this.labelOf(ref), names));
      if (e?.item === item && e.action) {
        e.rest = Object.fromEntries(Object.entries(item.with ?? {}).filter(([k]) => k !== "action" && !(k in this.bodyOf(e.action))));
        this.actionFields(e.action, item.with);
      }
      cx.notify();
    });
    cx.notify();
  }


  // The field a picker on `target` inserts into: the task's text ("text") or a form field ("with:<name>").
  fieldOf(target) {
    return target === "text" ? this.stepText : target?.startsWith("with:") ? this.fields[target.slice(5)] : null;
  }

  // A { typed in a field opens the picker on it, its choice taking the {'s place.
  typed(cx, target) {
    const f = this.fieldOf(target);
    const { start, end } = f.selected_range();
    const inToken = f.tokens().some((x) => x.range.start < start && start <= x.range.end);
    if (this.picking || start !== end || f.value()[start - 1] !== "{" || inToken) return;
    this.open(cx, target, start - 1);
  }

  // The picker, on a field (what it picks is inserted there) or on a choice (script, action or if: what it picks is
  // chosen).
  open(cx, target = "text", brace = null) {
    this.picking = { target, brace, query: "", at: 0 };
    this.pickHandle.focus();
    cx.notify();
  }

  dismiss(cx) {
    const f = this.fieldOf(this.picking?.target);
    this.picking = null;
    (f ?? this.stepText).focus();
    cx.notify();
  }

  // Puts the option picked where the cursor is in the picker's field, over the { that opened it: one pill.
  pick(cx, token) {
    const f = this.fieldOf(this.picking?.target);
    const brace = this.picking?.brace;
    if (brace != null && f.value()[brace] === "{") f.set_selected_range({ start: brace, end: brace + 1 });
    f.replace_with_token(token);
    this.dismiss(cx);
  }

  // The picker's keys: typing searches, ↑ ↓ move, Enter or Tab picks, Esc closes, Backspace with nothing typed takes
  // the { that opened it back.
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
        const f = this.fieldOf(p.target);
        if (f && p.brace != null && f.value()[p.brace] === "{") {
          f.set_selected_range({ start: p.brace, end: p.brace + 1 });
          f.replace("");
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

  // The options matching what's typed, in their groups: every word typed in its name, what it is or its group's title.
  matching(items) {
    const words = (this.picking?.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    return this.options(items)
      .map((g) => ({ ...g, options: g.options.filter((o) => words.every((w) => `${o.name} ${o.detail ?? ""} ${g.title}`.toLowerCase().includes(w))) }))
      .filter((g) => g.options.length);
  }

  // A reference's label in its pill: a fact by its name, an earlier task's result, note or Option by that task's id.
  labelOf(ref) {
    return refLabel(ref);
  }

  // The tasks before the one edited, in its Runbook.
  earlier(items) {
    const e = this.editing;
    const at = e?.item ? items.findIndex((x) => x.id === e.item.id) : items.length;
    return items.slice(0, at < 0 ? items.length : at).filter((x) => KINDS.some(([k]) => k === x.kind));
  }

  // What the picker offers, by what it's open on: for a field, what can be inserted (each one pill), by where it comes
  // from in the order the Runbook runs: the slot's facts, each earlier task (its result, note, Options), the text it
  // replaces, the hub's skills, then apart the bus types the agent sends (as code); for a choice, the approved scripts,
  // the bus types, or what Only when can test.
  options(items) {
    const e = this.editing;
    const target = this.picking?.target ?? "text";
    if (target === "repo") return this.repoOptions(hubState() ?? {});
    if (target === "copy") return this.repoOptions(hubState() ?? {}, this.name);
    const short = (text) => (text.length > 56 ? `${text.slice(0, 55)}…` : text);
    if (target === "script") {
      const pool = poolOf(hubState());
      const repos = [...new Set(pool.map((x) => x.repo))];
      return repos.map((repo) => ({ icon: KIND_ICON.script, title: repo, options: pool.filter((x) => x.repo === repo).map((x) => ({ id: x.id.replace(/[^a-z0-9]+/gi, "-"), name: x.id, detail: x.approved.description ?? "", onPick: (cx) => {
        e.script = x.id;
        this.dismiss(cx);
      } })) }));
    }
    if (target === "action") {
      return [{ icon: KIND_ICON.action, title: "Bus types, run as the slot", options: typesKnown().map((x) => ({ id: x.type, name: x.type, detail: firstSentence(x.about), onPick: (cx) => {
        e.action = x.type;
        e.rest = {};
        this.actionFields(x.type);
        this.dismiss(cx);
      } })) }];
    }
    if (target === "if") {
      const choose = (subject) => (cx) => {
        e.if = { subject, op: e.if?.op ?? "=" };
        this.dismiss(cx);
        this.fields.if.focus();
      };
      return [
        { icon: "mods/coordinator/git-branch.svg", title: "This slot", options: Object.keys(FACTS).map((k) => ({ id: k, name: FACTS[k]?.[0] ?? k, detail: FACTS[k]?.[1], onPick: choose(k) })) },
        ...this.earlier(items).filter((x) => x.options).map((x) => ({ icon: KIND_ICON[x.kind], title: short(x.text), options: Object.keys(x.options).map((o) => ({ id: `${x.id}-${o}`.replace(/[^a-z0-9]+/gi, "-"), name: `${x.id} ${o}`, detail: x.options[o].choices.join(" or "), onPick: choose(`${x.id}.${o}`) })) })),
      ];
    }
    const option = (id, token, detail) => ({ id: id.replace(/[^a-z0-9]+/gi, "-"), name: token.label, detail, onPick: (cx) => this.pick(cx, token) });
    const ref = (r, detail) => option(r, { id: r, text: `{${r}}`, label: this.labelOf(r) }, detail);
    return [
      { icon: "mods/coordinator/git-branch.svg", title: "This slot", options: Object.keys(FACTS).map((k) => ref(k, FACTS[k]?.[1])) },
      ...this.earlier(items).map((x) => ({
        icon: KIND_ICON[x.kind],
        title: short(x.text),
        options: [
          ref(`${x.id}.result`, RESULT[x.kind] ?? "what it produced"),
          ref(`${x.id}.note`, "what was said as it closed"),
          ...Object.keys(x.options ?? {}).map((o) => ref(`${x.id}.${o}`, `the Option chosen there: ${x.options[o].choices.join(" or ")}`)),
        ],
      })),
      ...(e?.item ? [{ icon: "mods/coordinator/replace.svg", title: "This task", options: [ref("original", "the text of the task this one replaces")] }] : []),
      ...(target === "text" ? [{ icon: "mods/coordinator/skills.svg", title: "Skills", options: (this.skills ?? []).flatMap((g) => g.skills.map((name) => option(`skill-${g.name}-${name}`, skillToken(`${g.name}:${name}`), g.about?.[name] || g.title || g.name))) }] : []),
      // Apart from the references: a bus type is what the agent sends, never a value filled in.
      ...(target === "text" ? [{ icon: KIND_ICON.action, title: "Bus types, for the agent to send", options: typesKnown().map((x) => option(`bus-${x.type}`, busToken(x.type), firstSentence(x.about))) }] : []),
    ];
  }

  // The picker on `target`, anchored below `trigger`: one is open at a time.
  pickerOn(t, id, target, trigger, items) {
    const open = this.picking?.target === target;
    return picker(t, id, trigger, {
      open, handle: this.pickHandle, query: open ? this.picking.query : "", groups: open ? this.matching(items) : [], highlight: open ? this.picking.at : 0,
      onKey: (e, cx) => this.key(cx, e, items), onDismiss: (cx) => this.dismiss(cx),
    });
  }

  // A form field taking references as pills, a { in it (or its picker) inserting one, each pill in it explained
  // under it.
  refField(t, name, items) {
    const id = name.replace(/\./g, "-");
    return v_flex().w_full().min_w(0)
      .child(this.pickerOn(t, `tpl-insert-${id}`, `with:${name}`, inputField(t, `tpl-with-${id}`, this.fields[name], { pills: (tok) => tipOf(tok, this.given(items)) }), items))
      .child(this.keyOf(t, `tpl-key-${id}`, this.fields[name], items));
  }

  // What each pill in a field stands for, under it; nothing while it has none.
  keyOf(t, id, field, items) {
    const seen = new Set();
    const rows = field.tokens().map((x) => x.token).filter((x) => !seen.has(x.id) && seen.add(x.id)).map((x) => ({ label: x.label ?? x.text, text: explainRef(x.id, this.given(items)), code: x.id.startsWith("bus:") }));
    return rows.length ? pillKey(t, id, rows) : v_flex();
  }

  // What a token of a field stands for, in words (explainRef), and its tooltip (tipOf).
  given(items) {
    return { skills: this.skills ?? [], types: typesKnown(), earlier: this.earlier(items) };
  }


  // The task's form: what it is (its text, references as pills), its kind, what its kind needs, and Only when.
  editor(t, items) {
    const e = this.editing;
    e.items = items;
    const choice = (target, id, text, placeholder) => this.pickerOn(t, `tpl-pick-${target}`, target, chooser(t, id, text, placeholder, this.picking?.target === target, (cx) => this.open(cx, target)), items);
    const named = e.kind === "script" ? poolOf(hubState()).find((x) => x.id === e.script) : null;
    const body = e.kind === "action" ? this.bodyOf(e.action) : {};
    const required = typesKnown().find((x) => x.type === e.action)?.body?.required ?? [];
    const form = {
      wait: () => [
        formRow(t, "Waits for", segmented(t, "tpl-wait-for", [["user", "You"], ["document", "A document"], ["step", "Another slot's task"]], e.for, (v, cx) => {
          e.for = v;
          cx.notify();
        })),
        ...(e.for === "user" ? [formRow(t, "Its button says", this.refField(t, "label", items), "Approve when left empty; Land for a landing."), formRow(t, "What they read", this.refField(t, "document", items), "A document of the issue saying what they decide, opened beside the button.")] : []),
        ...(e.for === "document" ? [formRow(t, "Document", this.refField(t, "document", items), "Its name on the issue, usually an earlier task's result: you're shown it, and approve it on its page. It must be a plan."), formRow(t, "Shown as", this.refField(t, "title", items))] : []),
        ...(e.for === "step" ? [formRow(t, "Slot", this.refField(t, "slot", items)), formRow(t, "Its task", this.refField(t, "step", items), "The task's address in that slot's Runbooks, such as plan/approve.")] : []),
      ],
      script: () => [
        formRow(t, "Runs", choice("script", "tpl-script", e.script, "Choose an approved script")),
        formRow(t, "Arguments", this.refField(t, "args", items), named ? `${named.id} takes ${named.approved.args || "none"}. Left empty for one that takes some, the agent runs it, giving them.` : null),
      ],
      action: () => [
        formRow(t, "Runs", choice("action", "tpl-action", e.action, "Choose a bus type, run as the slot")),
        ...Object.entries(body).map(([name, schema]) => (this.fields[`body.${name}`] ? formRow(t, required.includes(name) ? name : `${name} (optional)`, this.refField(t, `body.${name}`, items)) : null)).filter(Boolean),
      ],
    }[e.kind];
    const when = e.if
      ? h_flex().gap(6).items_center().flex_wrap()
        .child(choice("if", "tpl-if-subject", e.if.subject ? this.labelOf(e.if.subject) : null, "Choose what it tests"))
        .child(segmented(t, "tpl-if-op", [["=", "is"], ["!=", "is not"]], e.if.op, (v, cx) => {
          e.if.op = v;
          cx.notify();
        }))
        .child(h_flex().flex_1().min_w(120).child(this.refField(t, "if", items)))
        .child(button(t, "tpl-if-remove", "Always", (cx) => {
          e.if = null;
          cx.notify();
        }, { kind: "quiet", tooltip: "Run it whatever the slot's values" }))
      : button(t, "tpl-if-add", "Only when…", (cx) => {
        e.if = { subject: null, op: "=" };
        this.open(cx, "if");
      }, { kind: "quiet", tooltip: "Run it only when one of the slot's values, or an Option chosen earlier, is what you say" });
    return v_flex().id("tpl-step-editor").flex_1().min_w(0).gap(10)
      .child(this.pickerOn(t, "tpl-insert", "text", textArea(t, this.stepText, false, "tpl-step-text", { pills: (tok) => tipOf(tok, this.given(items)) }), items))
      .child(this.keyOf(t, "tpl-key-text", this.stepText, items))
      .child(h_flex().gap(6).items_center()
        .child(words(t, "Type { to insert what the slot knows, an earlier task's result, a skill, or a bus type for the agent to send.", { size: "meta", tone: "dim", grow: true }))
        .child(button(t, "tpl-insert-open", "Insert", (cx) => this.open(cx, "text"), { kind: "quiet", tooltip: "Insert a reference or a bus type where the cursor is" })))
      .child(formRow(t, "Kind", segmented(t, "tpl-kind", KINDS, e.kind, (kind, cx) => {
        e.kind = kind;
        cx.notify();
      }), KIND_ABOUT[e.kind]))
      .children(form ? form() : [])
      .child(formRow(t, "Only when", when, "Skipped unless one of this slot's values, or an Option chosen earlier, is what you say here."))
      .when(Boolean(this.error), (el) => el.child(failure(t, this.error)))
      .child(h_flex().gap(6)
        .child(button(t, "tpl-step-save", `Save to ${this.name}`, (cx) => this.saveStep(cx, items), { kind: "primary" }))
        .child(button(t, "tpl-step-cancel", "Cancel", (cx) => {
          this.editing = null;
          this.picking = null;
          cx.notify();
        }, { kind: "quiet" })));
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
      onRemove: (cx) => this.confirm(cx, { title: `Remove ${x.text ?? x.include?.join(", ") ?? "these Lanes"} from ${this.name}?`, about: "Slots using it keep their own copy: their agents are told, and may Re-apply it there, as you can.", label: "Remove", change: { apply: this.name, op: { remove: x.id } } }),
    };
    if (x.include) return stepRow(t, id, { ...common, glyph: icon(t, KIND_ICON.section), tip: kindTip("section"), text: x.include.join(", "), detail: x.to ? "Runbook, run by a slot of its own" : "Runbook: click to open it", onClick: (cx) => this.go(cx, { template: x.include[0] }) });
    if (x.lanes) return stepRow(t, id, { ...common, glyph: icon(t, KIND_ICON.lanes), tip: kindTip("lanes"), text: x.lanes.map((l) => l.include.join(", ")).join(" · "), detail: "Lanes: run side by side" });
    const editing = this.editing?.item?.id === x.id;
    return stepRow(t, id, {
      ...common,
      glyph: icon(t, KIND_ICON[x.kind] ?? KIND_ICON.work),
      tip: kindTip(x.kind),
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
        .when(!e.kept, (el) => el.child(this.pickerOn(t, "tpl-for-repo-pick", "copy", button(t, "tpl-for-repo", "Copy for a repo", (cx) => this.open(cx, "copy"), { kind: "quiet", selected: this.picking?.target === "copy", tooltip: "Make a repo's own copy of this Runbook: only that repo's slots use it, instead of this one, and what you don't change in it follows this one" }), items)))
        .when(Boolean(mine) && !below, (el) => el.child(button(t, "tpl-delete", "Delete", (cx) => this.confirm(cx, { title: `Delete ${name}?`, about: "Slots using it keep their own copy.", label: "Delete", change: { remove: name }, then: { template: null } }), { kind: "quiet" })))
        .when(Boolean(mine) && Boolean(below), (el) => el.child(button(t, "tpl-reset", e.kept ? "Reset" : "Reset to Coordinator's", (cx) => {
          this.ask(cx, { remove: name });
          if (e.kept) this.go(cx, { template: null });
        }, { kind: "quiet", tooltip: e.kept ? `Remove ${short}'s own, so its slots use the one below` : "Remove your changes" }))),
      note(t, [`${count} task${count === 1 ? "" : "s"}.`, ...whose.filter(Boolean), `Changing it changes none of the ${used.length} slot${used.length === 1 ? "" : "s"} using it by itself: each one's agent is told, and may Re-apply it, as you can.`].join(" ")),
      label(t, "Runs when", { about: e.kept ? `When one of these happens in one of ${short}'s slots, Coordinator adds this Runbook to its Runbooks, instead of the default one for that event.` : "When one of these happens in a slot, Coordinator adds this Runbook to its Runbooks. With none chosen, it runs only when included or added by hand." }),
      h_flex().gap(6).flex_wrap()
        .children(EVENTS.map((ev) => {
          // Turning it off where the Templates Feature would refuse it (the only one keeping an event some Runbook
          // always runs on covered) is disabled, its refusal said before the click.
          const refused = e.on.includes(ev) && !e.kept ? refusalOf(state, this.binding(e, ev, false)) : null;
          return button(t, `tpl-on-${ev}`, WHEN[ev], (cx) => this.bind(cx, e, ev, !e.on.includes(ev)), { kind: "quiet", selected: e.on.includes(ev), disabled: Boolean(refused), tooltip: refused ?? (e.on.includes(ev) ? `Stop running it when ${WHEN[ev]}` : e.kept ? `Run it in ${short}'s slots whenever ${WHEN[ev]}, instead of the default` : `Add it to a slot's Runbook whenever ${WHEN[ev]}`) });
        })),
      label(t, "Tasks", { about: "Run top to bottom, one at a time: the agent does Work and Replace tasks; Coordinator runs Waits, Scripts and Actions itself. A slot copies them as it is given this Runbook or one including it, so editing here changes no slot by itself: each one using it has its agent told of it, which may Re-apply it, as you can." }),
      v_flex().id("tpl-steps").w_full().when(Boolean(this.dragging), (el) => el.on_window_mouse_up("left", (_e, cx) => this.drop(cx, items))).children(rows),
      ...this.adder(t, state, items),
      ...(used.length ? [label(t, "Used by", { about: "Slots holding this Runbook now, each with its own copy. Click one to see its Runbooks." }), ...used.map(([slot, tree]) => listRow(t, `tpl-used-${slot}`, { name: slot, detail: standing(tree), onClick: (cx) => this.openSlot(cx, slot) }))] : []),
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
  // The Runbooks repo: what's chosen, in a box opening a picker of the hub's repos by org, each with how many
  // Runbooks it holds, searched as typed.
  sharedRepo(t, state) {
    const now = state.hub?.runbooks_repo ?? null;
    const errors = (state.repos ?? []).flatMap((full) => state.repoOwn?.[full]?.runbookErrors ?? []);
    return [
      h_flex().gap(8).items_center().pt(8)
        .child(words(t, "Runbooks repo", { size: "small", tone: "muted" }))
        .child(info(t, "info-runbooks-repo", "A repo of Runbooks shared by every slot, in every repo: those in its .coordinator/runbooks folder, read from its default branch, so a change to them lands there like any change. They're used over yours and Coordinator's of the same name. A Runbook for one repo alone goes in that repo instead (Copy for a repo)."))
        .child(this.pickerOn(t, "runbooks-repo-pick", "repo", chooser(t, "runbooks-repo", now, "None: yours and Coordinator's only", this.picking?.target === "repo", (cx) => this.open(cx, "repo")), [])),
      ...errors.map((x) => failure(t, x)),
    ];
  }

  // The picker's options for the Runbooks repo: None, then the hub's repos by org, those holding Runbooks first.
  repoOptions(state, copy = null) {
    const now = copy ? null : state.hub?.runbooks_repo ?? null;
    const choose = (full) => copy ? (cx) => {
      this.picking = null;
      this.ask(cx, { save: copy, template: { from: copy } }, ["repo-runbooks", full.split("/").pop()]);
      this.go(cx, { template: `${full}:${copy}` });
    } : (cx) => {
      this.picking = null;
      cx.spawn(async (cx) => {
        await writeHubSettings({ runbooks_repo: full }).catch((err) => {
          this.error = err.message;
        });
        cx.notify();
      });
      cx.notify();
    };
    const count = (full) => Object.keys(state.repoOwn?.[full]?.runbooks ?? {}).length;
    const option = (full) => ({ id: full.replace(/[^a-z0-9]+/gi, "-"), name: full.slice(full.indexOf("/") + 1), detail: `${count(full) ? `${count(full)} Runbook${count(full) === 1 ? "" : "s"}` : "no Runbooks"}${full === now ? " · chosen" : ""}`, onPick: choose(full) });
    const repos = [...(state.repos ?? [])].sort((a, b) => count(b) - count(a) || a.localeCompare(b));
    const orgs = [...new Set(repos.map((full) => full.split("/")[0]))];
    return [
      ...(copy ? [] : [{ icon: "mods/coordinator/book-open-check.svg", title: "No Runbooks repo", options: [{ id: "none", name: "None", detail: `yours and Coordinator's only${now ? "" : " · chosen"}`, onPick: choose(null) }] }]),
      ...orgs.map((org) => ({ icon: "mods/coordinator/github.svg", title: org, options: repos.filter((full) => full.startsWith(`${org}/`)).map(option) })),
    ];
  }

  // Runs the Runbook `e` on the event `ev` too, or no longer; the others run on it stay.
  bind(cx, e, ev, on) {
    this.ask(cx, this.binding(e, ev, on));
  }

  binding(e, ev, on) {
    return { bind: e.name, on: on ? [...e.on, ev] : e.on.filter((x) => x !== ev) };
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
      .children(state ? uncovered(state).map((ev) => callout(t, `tpl-unbound-${ev}`, `Nothing runs when ${WHEN[ev]}: bind a Runbook to it.`)) : [])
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

// Why the Templates Feature would refuse the user's change, as the hub would, or null.
const refusalOf = (state, change) => {
  try {
    Templates.change(templatesOf(state), change, { refuse: (m) => { throw new Error(m); } });
    return null;
  } catch (err) {
    return err.message;
  }
};

// The events some Runbook always runs on that none is bound to now, for every slot.
const uncovered = (state) => ALWAYS.filter((ev) => !bound(libraryOf(state), ev).length);

// How many of the slots' Runbooks wait for the user now, worked out once per State: the panel's header draws it, and
// resolving every slot's Runbook on each draw ran the draw past Herdr's budget for one.
const waitingKept = new WeakMap();
function waitingCount(state) {
  if (!state) return 0;
  if (!waitingKept.has(state)) waitingKept.set(state, runbooks(state).filter(([slot, tree]) => tree.held || next(tree).running.some((x) => (x.kind === "wait" && x.with?.for === "user") || asksUser(state, slot, x))).length);
  return waitingKept.get(state);
}

prepare(waitingCount);

export default {
  name: "templates",
  headerButtons: (t) => [countButton(t, "co-runbooks", KIND_ICON.section, "Runbooks", waitingCount(hubState()), () => openRunbook())],
  dialogs: { runbooks: RunbooksDialog },
};
