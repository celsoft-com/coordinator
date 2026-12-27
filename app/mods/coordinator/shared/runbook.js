// Runbooks, the pure model. A Runbook (kept as a Template, its name in code) is a reusable list of tasks (Steps) and
// other Runbooks it includes, only the source a slot's tasks are copied from. A slot's own Runbook is a tree: its
// Goals, each a Runbook added to it (a Section named for it after the last, called by its `goal` when it has one), and
// tasks added by hand. A Goal's Runbook is copied into the slot whole as it's added, every Runbook it includes with it,
// reached or not (`copies`, by its path), so a Runbook's edit changes no slot until it's re-applied there; a slot's own changes are its Overrides, kept per
// Section, and its progress is each reached Step's state. A slot's Runbook from before has a `template`, its root that
// Runbook itself.
// Pure: loaded by Node on the hub and machines, and by the mod.
//
// A Template: { from?, hold?, on?, items? (a base), overrides? (inheriting) }. An item is one of:
// - a Step: { id, kind, text, options?, skills?, with? }, `kind` one of KINDS, its `with` the form WITH gives (stepForm
//   tells agents; checked only as the hub appends a change) (a Replace Step's text says what's
//   wanted, its agent putting something fitting in its place, there and in the Runbook it came from); `options` by name, each
//   { choices, default?, owner? ("user" or "agent") }; `{name}` in its text or `with` is that Option's value.
// - an Include: { id, include: [template names], owner? }, a Section made from the first, or the one its `template`
//   Option picks.
// - Lanes: { id, lanes: [Includes] }, Sections run side by side, done once all are.
// A Step added with `beside` (only a Feature's kind of Wait, put in already running) holds up nothing after it, though
// its Runbook is done only once it is.
// An Override is one of { add, after?, into?, moved? } (`moved`, where the user moved it from: { from, address, added,
// by, edits }), { remove }, { move, after? }, { edit, step }, { choose, option, value, why? }, each with `by` and `at`;
// one whose item or anchor is gone is set aside, never placed by guesswork.

import { refusal } from "./refusal.js";
import { waitOf, waitForms } from "./waits.js";

export const KINDS = ["work", "wait", "script", "action", "replace"];
// The kinds an agent does, one at a time: Work, and Replace (instructions to put something fitting in its place).
export const AGENT_KINDS = ["work", "replace"];
export const agentsStep = (x) => AGENT_KINDS.includes(x.kind);
// Each kind's `with`, as a refusal names it, and the whole Step form as agents are told it (the runbooks and step
// catalog entries).
const WITH = {
  script: 'A Script Step\'s with is { script: "repo/name" (a bare name is your repo\'s), args?: [its arguments] }.',
  action: "An Action Step's with is { action: a bus type, ...that type's body }, run as the slot.",
  wait: 'A Wait Step\'s with is { for: "user", label?, document? } (the default; label is the word on the user\'s button, Approve when none, such as Land; document a document of the issue they read before deciding, opened beside the button; its text, or that document, says everything they decide, never what\'s only in chat), { for: "document", document, title? } or { for: "step", slot, step }.',
};
const STEP_FORM = `A Step is { id, kind, text, with?, options?, if? }, its kind one of: work (the agent does its text; no with); replace (its text says what's wanted, which the agent puts in its place; no with); script (an approved managed script run for the slot; one taking arguments the Step doesn't give is handed to the agent): ${WITH.script} action (a bus type run as the slot): ${WITH.action} wait: ${WITH.wait.replace("A Wait Step's with is ", "")} for "user" waits on the user's Approve, "document" on its approval (such as document "{write.result}"), which only a document in the plan format gets (any other goes beside the user's Approve, for "user" with document), "step" on another slot's Step finished. A Step's text and with name the slot's facts {repo} {slot} {branch} {worktree} {machine} {group} {lead} {issue} {issue_title} {leash} {role} (lead, follower, kept or alone) (and {source}, feedback or new, in a Runbook an issue's created event added), an Option {name}, or an earlier item's {id.result} or {id.note}; its if is {name}=value or {name}!=value.`;
// The whole Step form, with the Features' kinds of Wait there are now.
export const stepForm = () => STEP_FORM + waitForms();
const VERBS = ["add", "remove", "move", "edit", "choose"];
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FINISHED = new Set(["done", "skipped"]);

const refuse = (why) => {
  throw refusal(why);
};
const copy = (x) => JSON.parse(JSON.stringify(x));
const verbOf = (op) => VERBS.find((v) => v in op);

// Whether a slot has a Runbook: one from before, or Runbooks or tasks added to it.
export const onRunbook = (runbook) => Boolean(runbook?.template || runbook?.sections?.[""]?.length);

// The Templates a slot can use, highest scope first (a repo's, the user's, Coordinator's own), each a map by name.
// A name is found in the highest scope holding it; a Template inheriting its own name gets the next one below.
// `own`: how many of the first scopes are one repo's own, whose choice for an event replaces the rest's (bound).
export function library(...scopes) {
  const find = (name, below = -1) => {
    for (let i = below + 1; i < scopes.length; i++) if (scopes[i]?.[name]) return { template: scopes[i][name], scope: i };
    return null;
  };
  return { find, scopes, own: 0 };
}

// The Runbooks bound to an event, by name: each as the highest scope holding it has it, a copy of one below with its
// own name that sets no events keeping that one's. A repo that binds Runbooks of its own to the event (lib.own) runs
// those alone: its choice replaces the default for its slots.
export function bound(lib, event) {
  const mine = [...new Set(lib.scopes.slice(0, lib.own).flatMap((scope) => Object.entries(scope ?? {}).filter(([, t]) => (t.on ?? []).includes(event)).map(([name]) => name)))];
  if (mine.length) return mine.sort();
  const onOf = (name, below = -1) => {
    const found = lib.find(name, below);
    if (!found) return [];
    const t = found.template;
    return t.on ?? (t.from === name ? onOf(name, found.scope) : []);
  };
  const names = [...new Set(lib.scopes.flatMap((scope) => Object.keys(scope ?? {})))];
  return names.filter((name) => onOf(name).includes(event)).sort();
}

// A Template as it stands: its own items, or its parent's with its Overrides applied, and its hold, its own
// else its parent's.
export function templateOf(lib, name, below = -1, seen = []) {
  const found = lib.find(name, below) ?? refuse(`There's no Runbook ${name}.`);
  const key = `${found.scope}:${name}`;
  if (seen.includes(key)) refuse(`Runbook ${name} inherits from itself.`);
  const t = found.template;
  if (!t.from) return { hold: Boolean(t.hold), items: t.items ?? [], orphans: [] };
  const parent = templateOf(lib, t.from, t.from === name ? found.scope : -1, [...seen, key]);
  const { items, orphans } = applied(parent.items, t.overrides ?? []);
  return {
    hold: t.hold ?? parent.hold,
    items,
    orphans: [...parent.orphans, ...orphans.map((op) => ({ template: name, op }))],
  };
}

// Where an item of a Section is: its list (the Section's, or a Lanes item's) and its place in it.
function locate(items, id) {
  for (const [i, x] of items.entries()) {
    if (x.id === id) return { list: items, i };
    const j = (x.lanes ?? []).findIndex((l) => l.id === id);
    if (j >= 0) return { list: x.lanes, i: j };
  }
  return null;
}

// Puts an item just after `after` in the list holding it, or first in `list` when `after` is null; false when the
// anchor is gone.
function place(items, list, x, after) {
  if (after == null) return list.unshift(x), true;
  const at = locate(items, after);
  if (!at) return false;
  at.list.splice(at.i + 1, 0, x);
  return true;
}

// A Section's items with Overrides applied in order, and the Overrides set aside.
function applied(items, ops) {
  const out = copy(items);
  const orphans = [];
  for (const op of ops) {
    const verb = verbOf(op);
    if (verb === "add") {
      const lanes = op.into == null ? null : locate(out, op.into);
      const list = op.into == null ? out : lanes?.list[lanes.i].lanes;
      if (!list || !place(out, list, copy(op.add), op.after ?? null)) orphans.push(op);
      continue;
    }
    const at = locate(out, op[verb]);
    if (!at) {
      orphans.push(op);
      continue;
    }
    const x = at.list[at.i];
    if (verb === "remove") at.list.splice(at.i, 1);
    // An edit's {original} is the text of the task it replaces. It is the whole Step, what it leaves out taken off, but
    // its kind: one giving none keeps the kind it had, since a Step with none is no one's to do.
    if (verb === "edit") {
      const step = copy(op.step);
      if (typeof step.text === "string") step.text = step.text.replaceAll("{original}", x.text ?? "");
      at.list[at.i] = { ...(x.kind && !step.kind && !step.include && !step.lanes ? { kind: x.kind } : {}), ...step, id: x.id, ...(x.chosen ? { chosen: x.chosen } : {}) };
    }
    if (verb === "choose") at.list[at.i] = { ...x, chosen: { ...x.chosen, [op.option]: { value: op.value, by: op.by ?? null, why: op.why ?? null } } };
    if (verb === "move") {
      at.list.splice(at.i, 1);
      if (!place(out, at.list, x, op.after ?? null)) at.list.splice(at.i, 0, x), orphans.push(op);
    }
  }
  return { items: out, orphans };
}

// An item's Options, an Include's being the Template it's made from.
const optionsOf = (x) => (x.include ? { template: { choices: x.include, owner: x.owner } } : x.options ?? {});

const valuesOf = (x) =>
  Object.fromEntries(
    Object.entries(optionsOf(x)).map(([name, o]) => {
      const chosen = x.chosen?.[name];
      return [name, { ...o, owner: o.owner ?? "agent", value: chosen?.value ?? o.default ?? o.choices[0], by: chosen?.by ?? null, why: chosen?.why ?? null }];
    }),
  );

// `{name}` filled from `options` (Options and the slot's facts), `{address.field}` by `ref` (an earlier item's result,
// note or Option); what neither knows stays as written.
const render = (text, options, ref = () => undefined) =>
  typeof text === "string"
    ? text.replace(/\{([a-z0-9_-]+(?:\/[a-z0-9_-]+)*)(?:\.([a-z0-9_-]+))?\}/g, (all, name, field) => {
      const v = field ? ref(name, field) : name in options ? options[name].value : undefined;
      return v === undefined ? all : String(v);
    })
    : text;
// An item's `if` once filled: true or false, or null while a value it names isn't known yet.
const decide = (text) => {
  const m = /^(.*?)(!=|=)(.*)$/s.exec(text ?? "");
  if (!m) return null;
  const [, a, op, b] = m;
  if (/\{[a-z0-9_/.-]+\}/.test(a + b)) return null;
  return (a.trim() === b.trim()) === (op === "=");
};
// A value that is one reference alone keeps its value's own kind (an Option's true, not "true").
const REF = /^\{([a-z0-9_-]+(?:\/[a-z0-9_-]+)*)(?:\.([a-z0-9_-]+))?\}$/;
const whole = (v, options, ref) => {
  const m = REF.exec(v);
  if (!m) return undefined;
  return m[2] ? ref(m[1], m[2]) : m[1] in options ? options[m[1]].value : undefined;
};
const renderAll = (v, options, ref) => (typeof v === "string" ? whole(v, options, ref) ?? render(v, options, ref) : Array.isArray(v) ? v.map((x) => renderAll(x, options, ref)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, renderAll(x, options, ref)])) : v);

// A slot's Runbook as it stands: its tree of Sections, each item with its address and state, each Step's text and
// `with` filled from its Options, then the slot's `facts` (its repo, branch...), and the Overrides set aside. Each
// Section is read from the slot's copy of its Runbook, else from the library, the copy it would keep then put in
// `copying` by its path.
export function resolve(runbook, lib, { copying = null, facts = {}, issueFacts = null } = {}) {
  const knownOf = (f) => Object.fromEntries(Object.entries(f).filter(([, v]) => v != null).map(([k, v]) => [k, { value: v }]));
  const slotKnown = knownOf(facts);
  const orphans = [];
  const states = runbook.states ?? {};
  const read = new Set();
  // Each item's Options as it's reached, by address, so a later one names them.
  const optionsAt = {};
  // `{id.field}` from an item at `base`: the item `id` names, looked for in its Section, then each one holding it.
  const refFrom = (base) => (name, field) => {
    for (let at = base; ; at = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "") {
      const address = at ? `${at}/${name}` : name;
      if (states[address] || optionsAt[address]) {
        if (field === "result" || field === "note") return states[address]?.[field];
        return optionsAt[address]?.[field]?.value;
      }
      if (!at) return undefined;
    }
  };
  // `known`: the facts its items are filled with; a Goal added with facts of its own (an event's, such as {source})
  // fills its own with them, and one added for an issue with that issue's (`issueFacts(slug)`: {issue},
  // {issue_title}, {leash}), which win.
  const section = (path, name, stack, known = slotKnown) => {
    if (stack.includes(name)) refuse(`Runbook ${name} includes itself.`);
    read.add(path);
    const kept = runbook.copies?.[path];
    let t = { hold: false, items: [], orphans: [] };
    if (name && kept?.name === name) t = kept;
    else if (name) {
      t = templateOf(lib, name);
      if (copying) copying[path] = { name, ...copy(t) };
    }
    const ops = runbook.sections?.[path] ?? [];
    // The tasks added by hand here, each by whoever added it (its slot's agent, or null for the user), with the issue
    // its slot worked on then, and where it was moved from.
    const added = new Map(ops.filter((o) => o.add && o.into == null).map((o) => [o.add.id, { by: o.by ?? null, issue: o.issue ?? null, moved: o.moved ?? null }]));
    const { items, orphans: lost } = applied(t.items, ops);
    orphans.push(...t.orphans, ...lost.map((op) => ({ section: path, op })));
    // Every item knows the Section whose Overrides change it, a Lane's being the one holding its Lanes.
    const node = (x, base = path) => {
      const at = base ? `${base}/${x.id}` : x.id;
      let own = { id: x.id, address: at, section: path, by: x.by ?? null, ...(base === path && added.has(x.id) ? { added: true, addedBy: added.get(x.id).by, ...(added.get(x.id).issue && !x.include ? { issue: added.get(x.id).issue } : {}), ...(added.get(x.id).moved ? { moved: added.get(x.id).moved } : {}) } : {}), ...states[at] };
      // Its `if`, filled as its text is: false skips it by itself, undecided holds its path until it's known.
      if (x.if && !states[at]) {
        const yes = decide(render(x.if, { ...known, ...valuesOf(x) }, refFrom(base)));
        if (yes === false) own = { ...own, state: "skipped", why: `its if, ${x.if}, is false` };
        if (yes === null) own = { ...own, undecided: true };
      }
      if (x.lanes) return { ...own, kind: "lanes", lanes: x.lanes.map((l) => node(l, at)) };
      const options = valuesOf(x);
      optionsAt[at] = options;
      const filled = { ...known, ...options };
      const ref = refFrom(base);
      if (x.include) return { ...own, kind: "section", ...(x.to ? { to: x.to } : {}), ...(x.goal ? { goal: x.goal } : {}), ...(x.issue ? { issue: x.issue } : {}), options, ...section(at, options.template.value, [...stack, name], { ...known, ...knownOf(x.facts ?? {}), ...(x.issue && issueFacts ? knownOf(issueFacts(x.issue)) : {}) }) };
      const { chosen: _c, ...item } = x;
      return { ...item, ...own, item, options, text: render(x.text, filled, ref), with: renderAll(x.with, filled, ref) };
    };
    return { template: name, hold: t.hold, items: items.map((x) => node(x)) };
  };
  const root = section("", runbook.template ?? null, []);
  // The Overrides of a Section that's gone are set aside too, but those of one an Override took out.
  const takenOut = (path) => {
    const ids = path.split("/");
    return ids.some((_, i) => (runbook.sections[ids.slice(0, i).join("/")] ?? []).some((op) => op.remove && ids.slice(i, i + 2).includes(op.remove)));
  };
  for (const [path, ops] of Object.entries(runbook.sections ?? {})) if (!read.has(path) && !takenOut(path)) orphans.push(...ops.map((op) => ({ section: path, op })));
  return { ...root, held: Boolean(runbook.held), orphans };
}

// Resolved items with everything a skipped Section or Lanes holds skipped with it, as it's read and counted. Never the
// tree a change is made on: an Event that changed such a task replays as it was applied.
export const withSkipped = (items, skipped = false) =>
  items.map((x) => {
    const inner = skipped || x.state === "skipped";
    return {
      ...x,
      ...(skipped && !x.state ? { state: "skipped" } : {}),
      ...(x.items ? { items: withSkipped(x.items, inner) } : {}),
      ...(x.lanes ? { lanes: withSkipped(x.lanes, inner) } : {}),
    };
  });

// The item at an address in a resolved Runbook, or null.
export function itemAt(tree, address) {
  const walk = (items) => {
    for (const x of items) {
      if (x.address === address) return x;
      const found = walk(x.items ?? x.lanes ?? []);
      if (found) return found;
    }
    return null;
  };
  return walk(tree.items);
}

// Every Step in resolved items, wherever it sits.
export const stepsIn = (items) => (items ?? []).flatMap((x) => (x.kind === "section" ? stepsIn(x.items) : x.kind === "lanes" ? stepsIn(x.lanes) : [x]));

// The address of the item whose result `value` names, being one reference to it alone (such as {write.result}), as the
// item `x` naming it would find it: in its Section, then each one holding it. null for anything else.
export function resultNamed(tree, x, value) {
  const [, name, field] = REF.exec(value ?? "") ?? [];
  if (field !== "result") return null;
  for (let at = x.address; at.includes("/"); ) {
    at = at.slice(0, at.lastIndexOf("/"));
    if (itemAt(tree, `${at}/${name}`)) return `${at}/${name}`;
  }
  return itemAt(tree, name) ? name : null;
}

// Whether what a Script Step is marked waiting on is the user: its script's review, one run of it, or its output.
export const onUser = (waiting) => waiting === "review" || waiting === "once" || Boolean(waiting?.output);
// Whether a Step waits on someone: a Wait running, or a Script Step waiting on the user.
const asks = (x) => x.state === "running" && (x.kind === "wait" || onUser(x.waiting));
// Whether a landing is a Goal's next thing: its land Step running or stopped short (its fix Step then the agent's), or
// such a wait running with nothing left to its agent before that Step, so what lands is what the user saw as they answered.
const lands = (x) => x.kind === "action" && x.with?.action === "land";
function landing(goal) {
  const left = stepsIn(withSkipped([goal])).filter((x) => !FINISHED.has(x.state) && !x.beside);
  return left.some((x, i) => (lands(x) ? x.state === "running" || Boolean(x.failed) : asks(x) && lands(left.slice(i + 1).find((y) => agentsStep(y) || lands(y)) ?? {})));
}
// Whether all a Goal runs now is waits, so the slot's agent goes on to the next one.
const waits = (running) => running.length > 0 && running.every(asks);

// Where a resolved Runbook stands: every Step running, wherever it sits (one may be added or moved ahead of a running
// Step), every Step ready (the first unfinished one of each path, none while the Runbook is held), and whether all is
// done. A slot's Goals run in order, but a Wait holds only its own Goal: the ones after go on meanwhile. The slot has
// one branch, so a Goal whose landing is next holds them all: those after it, and any before it whose Wait is over since.
// A Wait in no Goal holds what follows it. Worked out once per tree, which is never changed in place.
const nexts = new WeakMap();
export function next(tree) {
  if (!nexts.has(tree)) nexts.set(tree, nextOf(tree));
  return nexts.get(tree);
}

function nextOf(tree) {
  const ready = [];
  const running = [];
  // One beside the rest is passed by, only keeping its Runbook from being done.
  let open = false;
  const walk = (items) => {
    for (const x of items) {
      if (FINISHED.has(x.state)) continue;
      if (x.beside) {
        open = true;
        if (x.state !== "running") ready.push(x);
        continue;
      }
      // A Section handed to another slot is one Step here, run by Coordinator.
      if (x.kind === "section" && !x.to) {
        if (!walk(x.items)) return false;
        continue;
      }
      if (x.kind === "lanes") {
        if (!x.lanes.map((l) => walk([l])).every(Boolean)) return false;
        continue;
      }
      if (x.undecided && x.state !== "running") return false;
      if (x.state !== "running") ready.push(x);
      return false;
    }
    return true;
  };
  const find = (items, into) => {
    for (const x of items) {
      if (x.state === "running" && (x.kind !== "section" || x.to)) into.push(x);
      else if (!x.to) find(x.kind === "section" ? x.items : (x.lanes ?? []), into);
    }
    return into;
  };
  find(tree.items, running);
  // A Runbook from before (`template`) is one Goal itself.
  const goal = (x) => !tree.template && x.kind === "section" && !x.to;
  const lander = tree.items.findIndex((x) => goal(x) && landing(x));
  let done = true;
  for (const [i, x] of tree.items.entries()) {
    if (i < lander && goal(x) && stepsIn([x]).some((s) => s.kind === "wait" && s.state === "done")) {
      done &&= finished(x);
      continue;
    }
    const before = ready.length;
    if (walk([x])) continue;
    done = false;
    if (!goal(x) || ready.length > before || i === lander || !waits(find([x], []))) break;
  }
  return { done: done && !open, running, ready: tree.held ? [] : ready };
}

// The Steps to start now: every ready Step Coordinator runs itself, and the first ready Work Step while none runs,
// since an agent does one at a time.
export function due(tree) {
  const { ready, running } = next(tree);
  const working = running.some(agentsStep);
  return [...ready.filter((x) => !agentsStep(x)), ...(working ? [] : ready.filter(agentsStep).slice(0, 1))];
}

// A slot's Runbook with its every Section's Runbook copied into it that isn't yet (as its Goal is added, or re-applied),
// and copies no Section reads any more let go.
export function copied(runbook, lib) {
  const copying = {};
  const tree = resolve(runbook, lib, { copying });
  const paths = new Set();
  const walk = (items) => items.forEach((x) => (x.kind === "section" ? (paths.add(x.address), walk(x.items)) : walk(x.lanes ?? [])));
  if (runbook.template) paths.add("");
  walk(tree.items);
  const copies = Object.fromEntries(Object.entries({ ...runbook.copies, ...copying }).filter(([path]) => paths.has(path)));
  return { ...runbook, copies };
}

// A slot's Runbook with the Runbook `name` added after the rest, or with `next` ahead of the first item not finished, a
// Goal (a Section named for it, numbered when the slot has one of that name already, called by `goal` when given, and
// `issue` the name of the issue it's for). One
// with none, or a done one from before, starts afresh, held when that Runbook says so.
export function adding(runbook, name, { at, by = null, lib, next: soon = false, goal = null, issue = null, facts = null }) {
  const t = templateOf(lib, name);
  const fresh = !onRunbook(runbook) || (runbook.template && next(resolve(runbook, lib)).done);
  const base = fresh ? { template: null, held: t.hold, sections: {}, states: {}, next: 1, ...(runbook?.for ? { for: runbook.for } : {}) } : runbook;
  if (base.template) refuse("This slot's Runbook from before isn't done, so nothing can be added to it.");
  const items = resolve(base, lib).items;
  let id = name;
  for (let n = 2; items.some((x) => x.id === id); n++) id = `${name}-${n}`;
  const open = soon ? items.findIndex((x) => !finished(x)) : -1;
  const after = open < 0 ? items.at(-1) : items[open - 1];
  const op = { add: { id, include: [name], ...(goal ? { goal } : {}), ...(issue ? { issue } : {}), ...(facts ? { facts } : {}) }, after: after?.id ?? null, by, at };
  return copied({ ...base, sections: { ...base.sections, "": [...(base.sections[""] ?? []), op] } }, lib);
}

// Whether a resolved item is finished: a task done or skipped, a Section or Lanes skipped or once all they hold is.
export const finished = (x) => FINISHED.has(x.state) || (x.kind === "section" && !x.to && x.items.every(finished)) || (x.kind === "lanes" && x.lanes.every(finished));

// A new Runbook from a Template, held when the Template says so.
export function make(template, lib) {
  const runbook = { template, held: false, sections: {}, states: {}, next: 1 };
  return copied({ ...runbook, held: resolve(runbook, lib).hold }, lib);
}

// A value that is one reference alone, only known as its Step is handed out.
const reference = (v) => typeof v === "string" && /^\{[^{}]+\}$/.test(v);
const named = (v) => typeof v === "string" && v.trim() !== "";
const only = (w, keys) => Object.keys(w).every((k) => keys.includes(k));

// Refuses a Script, Action or Wait Step whose with isn't its kind's form (WITH, or its Feature's), naming that form.
function checkWith(x) {
  const w = x.with ?? {};
  const kind = waitOf(x);
  if (kind) return kind.check(w) || refuse(`Step ${x.id}: this Wait's with is ${kind.form}.`);
  const ok = (() => {
    if (typeof w !== "object" || Array.isArray(w)) return false;
    if (x.kind === "script") return named(w.script) && (w.args === undefined || Array.isArray(w.args) || reference(w.args)) && only(w, ["script", "args"]);
    if (x.kind === "action") return named(w.action);
    if (x.kind !== "wait" || reference(w.for)) return true;
    const f = w.for ?? "user";
    if (f === "user") return (w.label === undefined || named(w.label)) && (w.document === undefined || named(w.document)) && only(w, ["for", "label", "document"]);
    if (f === "document") return named(w.document) && only(w, ["for", "document", "title"]);
    if (f === "step") return named(w.slot) && named(w.step) && only(w, ["for", "slot", "step"]);
    return false;
  })();
  if (!ok) refuse(`Step ${x.id}: ${WITH[x.kind]}${x.kind === "wait" ? waitForms() : ""}`);
}

// Refuses an item that isn't a well-formed Step, Include or Lanes; `strict` (a change the hub appends now): its with
// too, which a change from before replays without.
function checkItem(x, strict = false) {
  if (!x || typeof x !== "object") refuse("An item must be a Step, an Include or Lanes.");
  if (!ID.test(x.id ?? "")) refuse(`An item's id is lowercase words joined by dashes, not ${JSON.stringify(x.id)}.`);
  if (x.lanes) return x.lanes.forEach((l) => (l.include ? checkItem(l, strict) : refuse(`Lanes ${x.id} holds only Includes.`)));
  if (x.include) {
    if (!Array.isArray(x.include) || !x.include.length) refuse(`Include ${x.id} names at least one Runbook.`);
    if (x.to !== undefined && x.to !== "slot") refuse(`Include ${x.id}'s to is slot, handing it to a slot of its own.`);
    return;
  }
  if (!KINDS.includes(x.kind)) refuse(`Step ${x.id}'s kind is one of ${KINDS.join(", ")}.`);
  if (typeof x.text !== "string" || !x.text.trim()) refuse(`Step ${x.id} needs its text.`);
  for (const [name, o] of Object.entries(x.options ?? {})) if (!Array.isArray(o.choices) || !o.choices.length) refuse(`Option ${name} of ${x.id} needs its choices.`);
  if (strict && WITH[x.kind]) checkWith(x);
}


// A Template with one more Override: an inheriting one keeps it among its Overrides, a base has it applied to its
// items, refused when what it names isn't there.
export function withOverride(t, op) {
  if (t.from) return { ...t, overrides: [...(t.overrides ?? []), op] };
  const { items, orphans } = applied(t.items ?? [], [op]);
  if (orphans.length) refuse("That Step isn't in the Runbook.");
  return { ...t, items };
}

// Refuses a Template that isn't well formed: a base's items each well formed, their ids unique; an inheriting one's
// Overrides each of a known kind, a Step one adds (or an edit's, when it gives its kind) well formed. `strict`: a change
// the hub appends now, its Steps' with checked too.
export function checkTemplate(name, t, { strict = false } = {}) {
  if (!ID.test(name ?? "")) refuse(`A Runbook's name is lowercase words joined by dashes, not ${JSON.stringify(name)}.`);
  if (t.from) {
    if (t.items) refuse(`Runbook ${name} inherits from ${t.from}, so it changes it by Overrides, not items.`);
    for (const op of t.overrides ?? []) {
      if (!verbOf(op)) refuse(`Runbook ${name} has an Override that's none of ${VERBS.join(", ")}.`);
      if (strict && op.add?.kind && WITH[op.add.kind]) checkWith(op.add);
      if (strict && op.step?.kind && WITH[op.step.kind]) checkWith({ id: op.edit, ...op.step });
    }
    return;
  }
  const ids = new Set();
  for (const x of [...(t.items ?? []), ...(t.items ?? []).flatMap((x) => x.lanes ?? [])]) {
    checkItem(x, strict);
    if (ids.has(x.id)) refuse(`Runbook ${name} has two items ${x.id}.`);
    ids.add(x.id);
  }
}

// Whether two values are the same, whatever the order of their keys.
const same = (a, b) => {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && same(a[k], b[k]));
};
// `name`, numbered when the Section at `path` has one of that name already.
function freshId(tree, path, name) {
  let id = name;
  for (let n = 2; itemAt(tree, path ? `${path}/${id}` : id); n++) id = `${name}-${n}`;
  return id;
}

// The issue an item is for: a task added by hand, the one its slot worked on as it was added; else its Goal's (the
// issue a Runbook was added for); null when neither says, for the slot's own issue.
export function issueOf(tree, x) {
  for (let at = x; at; at = at.section ? itemAt(tree, at.section) : null) if (at.issue) return at.issue;
  return null;
}

// A slot's Runbook with the Section at `address` re-applied: its Runbook and those it includes to be copied again as they
// are now (copied). What has started stays, with its progress: a task the Runbook no longer has is put where it was, as
// one added by hand, and an Include with what it holds. Every Override on what hasn't started is dropped, but, re-applied
// by its agent (`by`), the user's, with the agent's own tasks those stand on.
function reapplied(runbook, address, lib, { by, at }) {
  const within = (a) => (key) => key === a || key.startsWith(`${a}/`);
  const out = { ...runbook, sections: { ...runbook.sections }, copies: Object.fromEntries(Object.entries(runbook.copies ?? {}).filter(([k]) => !within(address)(k))) };
  const begun = (a) => Object.entries(runbook.states).some(([k, s]) => s.state && within(a)(k));
  const fresh = {};
  resolve(out, lib, { copying: fresh });
  const paths = [...new Set([...Object.keys(runbook.copies ?? {}), ...Object.keys(runbook.sections)])].filter(within(address)).sort((a, b) => a.length - b.length);
  const whole = [];
  for (const path of paths) {
    if (whole.some((a) => within(a)(path))) {
      if (runbook.copies[path]) out.copies[path] = runbook.copies[path];
      continue;
    }
    const ops = runbook.sections[path] ?? [];
    const added = new Map(ops.filter((op) => op.add).map((op) => [op.add.id, op]));
    const stays = [];
    const keep = (items, base, into) => {
      let after = null;
      for (const x of items) {
        if (locate(fresh[path].items, x.id)) {
          if (x.lanes) keep(x.lanes, `${base}/${x.id}`, x.id);
        } else if (begun(`${base}/${x.id}`)) {
          stays.push({ by, at, ...added.get(x.id), add: x, after, ...(into ? { into } : {}) });
          if (x.include || x.lanes) whole.push(`${base}/${x.id}`);
        } else continue;
        after = x.id;
      }
    };
    if (fresh[path]) keep(applied(runbook.copies?.[path]?.items ?? [], ops).items, path, null);
    // Read from the last, since each stands only on those before it.
    const there = new Set(stays.map((op) => op.add.id));
    const on = new Set();
    const kept = [];
    for (const op of [...ops].reverse()) {
      const id = op.add?.id ?? op[verbOf(op)];
      if (there.has(id) || !(begun(op.into ? `${path}/${op.into}/${id}` : `${path}/${id}`) || (by && !op.by) || (op.add && on.has(id)))) continue;
      kept.unshift(op);
      for (const name of [id, op.after, op.into]) if (name) on.add(name);
    }
    if (stays.length || kept.length) out.sections[path] = [...stays, ...kept];
    else delete out.sections[path];
  }
  if (out.told) out.told = Object.fromEntries(Object.entries(out.told).filter(([k]) => !within(address)(k)));
  return out;
}

// What changed in the Runbooks of a slot since it copied them: each unfinished Section whose Runbook now differs from its
// copy, as { address, name, added, changed, removed (its items' ids), moved (whether their order changed), now (what each
// is now, by its id: the item, null for one removed, and under * the order) }, leaving out what's finished in the slot;
// none for a Runbook that's gone or can't be read.
export function outdated(runbook, lib, tree = resolve(runbook, lib)) {
  const out = [];
  const parts = (items, base) => new Map(items.flatMap((x) => [[`${base}/${x.id}`, x.lanes ? { ...x, lanes: [] } : x], ...(x.lanes ? parts(x.lanes, `${base}/${x.id}`) : [])]));
  const open = (address) => {
    const x = itemAt(tree, address);
    return x && !finished(x);
  };
  const latest = (name) => {
    try {
      return copy(templateOf(lib, name));
    } catch (e) {
      if (!e.refused) throw e;
      return null;
    }
  };
  const walk = (items) => {
    for (const x of items) {
      if (x.kind === "lanes") walk(x.lanes);
      if (x.kind !== "section" || x.to || finished(x)) continue;
      const was = runbook.copies?.[x.address];
      const now = was?.name === x.template ? latest(x.template) : null;
      const [a, b] = [parts(was?.items ?? [], x.address), parts(now?.items ?? [], x.address)];
      const removed = now ? [...a.keys()].filter((k) => !b.has(k) && open(k)) : [];
      if (now) {
        const both = (from, to) => [...from.keys()].filter((k) => to.has(k) && open(k));
        const id = (k) => k.slice(x.address.length + 1);
        const found = {
          added: [...b.keys()].filter((k) => !a.has(k) && !itemAt(tree, k)).map(id),
          changed: both(a, b).filter((k) => !same(a.get(k), b.get(k))).map(id),
          removed: removed.map(id),
          moved: both(a, b).join() !== both(b, a).join(),
        };
        const is = { ...Object.fromEntries([...found.added, ...found.changed].map((i) => [i, b.get(`${x.address}/${i}`)])), ...Object.fromEntries(found.removed.map((i) => [i, null])), ...(found.moved ? { "*": [...b.keys()].filter((k) => a.has(k)) } : {}) };
        if (Object.keys(is).length) out.push({ address: x.address, name: x.template, ...found, now: is });
      }
      walk(x.items.filter((i) => !removed.includes(i.address)));
    }
  };
  walk(withSkipped(tree.items));
  return out;
}

// The Runbook after one change by `by` (the slot's own agent, or null for the user and the hub's executor), never
// touching `runbook`. The slot's agent has the user's control of its Runbooks (Tenet 5): it adds, edits, skips, removes
// and moves any Step that hasn't started (and skips a running Wait for the user, on a document or of a Feature's kind
// it added itself), removes or re-applies a whole Runbook, holds and releases, and chooses any Option but one the user
// owns; it closes only its running Work Step, and only the hub's executor begins, fails, marks
// waiting or hands a Step over.
// `reapplyBefore`: a Re-apply from before, replayed as it was then, dropping every Override on what hadn't started and
// a started Step its Runbook no longer had.
export function change(runbook, c, { at, by = null, lib, facts = {}, issueFacts = null, strict = false, reapplyBefore = false }) {
  const tree = resolve(runbook, lib, { facts, issueFacts });
  const find = (address) => itemAt(tree, address) ?? refuse(`There's no ${address} in this Runbook.`);
  const user = (what) => by && refuse(`Only the user can ${what}.`);
  const unstarted = (x, words) => (x.state === "running" || FINISHED.has(x.state)) && refuse(`${x.address} has started, so it can't be ${words}.`);
  const out = { ...runbook, sections: { ...runbook.sections }, states: { ...runbook.states }, copies: { ...runbook.copies } };
  // What's at an address and under it.
  const under = (address) => (key) => key === address || key.startsWith(`${address}/`);
  const forget = (map, address) => Object.keys(map).filter(under(address)).forEach((k) => delete map[k]);
  const override = (path, op) => {
    out.sections[path] = [...(out.sections[path] ?? []), { ...op, by, at }];
  };
  // Whether what follows a Step's beginning or finishing is kept as `owed` on it until it's done (`given`): its agent
  // told of it, or its document put before the user, so a process gone in between leaves it to be seen. On from the
  // first Step begun so (`owes`), never for what replays from before.
  const owed = (yes) => (out.owes && yes ? { owed: true } : {});
  // A Step's new state keeps the documents published on it, so it shows them however it ends.
  const state = (address, s) => {
    const docs = out.states[address]?.docs;
    out.states[address] = { ...s, ...(docs ? { docs } : {}), at, by };
  };

  if (c.release || c.hold) {
    out.held = Boolean(c.hold);
  } else if (c.begin) {
    user("begin a Step");
    const x = find(c.begin);
    // One the hub began is never checked again as it replays, since what is due then may be ruled otherwise now.
    if (strict && !due(tree).some((d) => d.address === c.begin)) refuse(`${c.begin} isn't due.`);
    // One Coordinator runs keeps the process running it: 0 until one takes it up (`taken`).
    if (c.owes) out.owes = true;
    state(x.address, { state: "running", ...(c.pid !== undefined ? { pid: c.pid } : {}), ...owed(c.owes && (agentsStep(x) || (x.kind === "wait" && x.with?.for === "document"))) });
  } else if (c.given) {
    // What was owed of these Steps done, all of them or none, so it's never done twice.
    user("say what a Step owed is done");
    if (strict && !c.given.every((a) => out.states[a]?.owed)) refuse(`${c.given.join(", ")} was seen to already.`);
    for (const a of c.given) {
      const { owed: _o, ...kept } = out.states[a] ?? {};
      if (out.states[a]) out.states[a] = kept;
    }
  } else if (c.seen) {
    // What its agent was told changed in its Runbooks since the slot copied them, or changed itself: each item's mark, by
    // its Runbook's address and its id (hub/runbook-changes.js), so it's told once.
    user("note what a slot's agent was told changed");
    const told = (a) => out.told?.[a] ?? {};
    if (strict && Object.entries(c.seen).every(([a, marks]) => same({ ...told(a), ...marks }, told(a)))) refuse("Its agent was told of these changes already.");
    out.told = { ...out.told, ...Object.fromEntries(Object.entries(c.seen).map(([a, marks]) => [a, { ...told(a), ...marks }])) };
  } else if (c.close) {
    const x = find(c.close);
    if (by && (!agentsStep(x) || x.state !== "running")) refuse(`An agent closes only its running Work Step, not ${c.close}.`);
    if (FINISHED.has(x.state)) refuse(`${c.close} is finished already.`);
    if (c.result != null && typeof c.result !== "string") refuse("A result is text.");
    state(x.address, { state: "done", ...(c.note ? { note: c.note } : {}), ...(c.result != null ? { result: c.result } : {}), ...owed(!by) });
  } else if (c.skip) {
    const x = find(c.skip);
    // An ask of the user (their word, their approval of a document, a Feature's kind) the agent added itself, not
    // answered yet, it may take back (badly put, or stale, say); an ask of a document's approval too in a Goal it added
    // itself.
    const mine = (at) => at.added && at.addedBy === by;
    const goalMine = () => {
      for (let at = x.section ? itemAt(tree, x.section) : null; at; at = at.section ? itemAt(tree, at.section) : null) if (mine(at)) return true;
      return false;
    };
    const takeBack = by && x.state === "running" && x.kind === "wait" && !["step", "plan"].includes(x.with?.for) && (mine(x) || (x.with?.for === "document" && goalMine()));
    if (!takeBack) unstarted(x, "skipped");
    state(x.address, { state: "skipped", ...(c.why ? { why: c.why } : {}), ...owed(!by) });
  } else if (c.ask) {
    // A running Script Step handed to the agent as a Work Step with `text`, begun again as one.
    user("hand a Step to the agent");
    const x = find(c.ask);
    if (x.kind !== "script" || x.state !== "running") refuse(`${c.ask} isn't a running Script Step.`);
    override(x.section, { edit: x.id, step: { ...x.item, kind: "work", text: c.text } });
    delete out.states[x.address];
  } else if (c.waiting) {
    user("mark a Step waiting");
    const x = find(c.waiting);
    if (x.state !== "running") refuse(`${c.waiting} isn't running.`);
    const { pid: _p, ...kept } = out.states[x.address];
    out.states[x.address] = { ...kept, waiting: c.on };
  } else if (c.taken) {
    // A Step taken up to be carried out, by one process alone (`pid`), however long it takes: in place of the one its
    // asker saw gone (`was`, `cut` counting those), refused when another took it meanwhile. One that waited on the user
    // is marked `run`.
    user("take up a Step");
    const x = find(c.taken);
    if (x.state !== "running") refuse(`${c.taken} isn't running.`);
    if (x.waiting === "run") refuse(`${c.taken} is being run already.`);
    if (c.pid && (x.pid ?? 0) !== (c.was ?? 0)) refuse(`${c.taken} is being run already.`);
    out.states[x.address] = { ...out.states[x.address], ...(!c.pid || x.kind === "wait" || onUser(x.waiting) ? { waiting: "run" } : {}), ...(c.pid ? { pid: c.pid } : {}), ...(c.was ? { cut: (x.cut ?? 0) + 1 } : {}) };
  } else if (c.published) {
    // A document of the slot's issue published while the Step `in` ran: noted on it, once.
    user("note a document on a Step");
    const x = find(c.in);
    if (x.state !== "running") refuse(`${c.in} isn't running.`);
    const docs = out.states[x.address].docs ?? [];
    if (docs.includes(c.published)) return runbook;
    out.states[x.address] = { ...out.states[x.address], docs: [...docs, c.published] };
  } else if (c.fail) {
    user("fail a Step");
    const x = find(c.fail);
    if (x.state !== "running") refuse(`${c.fail} isn't running.`);
    const why = c.why ?? "it failed";
    const id = `fix-${out.next}`;
    const path = x.section;
    const siblings = path ? find(path).items : tree.items;
    const before = siblings[siblings.findIndex((s) => s.address === x.address) - 1];
    out.next += 1;
    override(path, { add: { id, kind: "work", text: `${x.address} failed: ${why}. Fix what made it fail, then close this Step; ${x.address} runs again after it.` }, after: before?.id ?? null });
    const { at: _a, by: _b, state: _s, pid: _p, cut: _c, owed: _o, ...kept } = out.states[x.address] ?? {};
    out.states[x.address] = { ...kept, failed: [...(kept.failed ?? []), { at, why }] };
  } else if (c.reapply) {
    const x = find(c.reapply);
    if (x.kind !== "section" || x.to) refuse(`${c.reapply} isn't a Runbook in this slot.`);
    if (!reapplyBefore) return copied(reapplied(runbook, x.address, lib, { by, at }), lib);
    forget(out.copies, x.address);
    const started = (address) => Boolean(out.states[address]?.state);
    for (const path of Object.keys(out.sections).filter((p) => p === x.address || p.startsWith(`${x.address}/`))) {
      const kept = out.sections[path].filter((op) => {
        const verb = verbOf(op);
        const id = verb === "add" ? op.add.id : op[verb];
        return started(op.into ? `${path}/${op.into}/${id}` : `${path}/${id}`);
      });
      if (kept.length) out.sections[path] = kept;
      else delete out.sections[path];
    }
  } else if (c.add) {
    if (strict && c.now && !waitOf(c.add)) refuse("Only a Feature's kind of Wait is added with now, starting beside what runs; any other task takes its place in the order.");
    // One asking the same already running isn't asked twice.
    if (c.now && next(tree).running.some((x) => x.beside && x.item?.text === c.add.text && same(x.item?.with, c.add.with))) return runbook;
    // One the user moved here from another slot keeps where it came from (`moved`), so its history goes with it.
    if (c.moved) user("move a task in from another slot");
    const anchor = c.after ? find(c.after) : null;
    const lanes = c.into ? find(c.into) : null;
    if (lanes && lanes.kind !== "lanes") refuse(`${c.into} isn't Lanes.`);
    const path = (anchor ?? lanes)?.section ?? c.section ?? "";
    const { beside: _beside, ...asked } = c.add;
    const item = { ...asked, id: c.add.id ?? (c.now ? freshId(tree, path, c.add.with.for) : `s${out.next}`), ...(by ? { by } : {}), ...(c.now ? { beside: true } : {}) };
    checkItem(item, strict);
    out.next += 1;
    if (itemAt(tree, path ? `${path}/${item.id}` : item.id)) refuse(`There's already a ${item.id} there.`);
    // With no after, after the rest of its Section; after null, first.
    const last = "after" in c || lanes ? null : (path ? find(path).items : tree.items).at(-1);
    override(path, { add: item, after: anchor?.id ?? last?.id ?? null, ...(lanes ? { into: lanes.id } : {}), ...(facts.issue && !item.include && !(c.now && path && issueOf(tree, find(path))) ? { issue: facts.issue } : {}), ...(c.moved ? { moved: c.moved } : {}) });
    if (c.now) state(path ? `${path}/${item.id}` : item.id, { state: "running" });
  } else if (c.remove) {
    const x = find(c.remove);
    // A Goal removed goes whole, started or not, its progress with it.
    const goal = x.kind === "section" && x.section === "";
    if (!goal) unstarted(x, "removed");
    if (goal) [out.states, out.sections].forEach((map) => forget(map, x.address));
    override(x.section, { remove: x.id });
  } else if (c.move) {
    const x = find(c.move);
    unstarted(x, "moved");
    const after = c.after ? find(c.after) : null;
    if (after && after.section !== x.section) refuse("A Step moves only within its Section.");
    override(x.section, { move: x.id, after: after?.id ?? null });
  } else if (c.edit) {
    const x = find(c.edit);
    if (x.kind === "section" || x.kind === "lanes") refuse(`${c.edit} isn't a Step.`);
    if (FINISHED.has(x.state)) refuse(`${x.address} is finished, so it can't be edited.`);
    const step = { ...x.item, ...c.step, id: x.id };
    checkItem(step, strict);
    override(x.section, { edit: x.id, step });
  } else if (c.choose) {
    const x = find(c.choose);
    const o = x.options?.[c.option] ?? refuse(`${c.choose} has no Option ${c.option}.`);
    // A choice named as text (true for true) is that choice.
    const value = o.choices.find((x) => x === c.value || String(x) === String(c.value));
    if (value === undefined) refuse(`${c.option} is one of ${o.choices.join(", ")}.`);
    if (by && o.owner === "user") refuse(`Option ${c.option} of ${c.choose} is the user's to choose.`);
    unstarted(x, "changed");
    override(x.section, { choose: x.id, option: c.option, value, ...(c.why ? { why: c.why } : {}) });
  } else {
    return runbook;
  }
  return copied(out, lib);
}
