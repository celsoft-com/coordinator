// Managed scripts, their UI side (the data is shared/feature-scripts.js, the hub side hub/feature-scripts.js). A script
// waiting for the user is reviewed from the Runbook of a slot that waits on it, the one place it's decided: its kind of
// Wait's Review, in the task's row and popup, and the task's notice and its slot's waiting dot, all open that script
// alone (ScriptReviewDialog): what the slot asks, what the script does, its content (a change to an approved one every
// line as a diff: removed red, added green), and Approve (exactly the content shown) and Decline; for one that asks
// before each run, that run's arguments, with Run once and Decline; for one whose output they read first, what it printed,
// read from the hub, with Share and Keep private. And the Scripts icon in the panel's header opens the library of
// approved scripts, by repo, each with the secret names it reads and its arguments: read, written, edited and removed
// there, never approved or declined, its two switches set there as they are in a review.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Editor, EditorState } from "gpui-base";
import { openOverlay, closeOverlay, props, theme } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { changeFeature, featureAction } from "./hub-features.js";
import { fieldState } from "./drafts.js";
import { usesOf, askedOf, waitersOf, scriptTasks, withArgs } from "./shared/feature-scripts.js";
import { asksUser } from "./shared/waits.js";
import { words, button, link, inputField, box, segmented, toggle, code, codeOptions, codeColors } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, listRow, note, progress, command, emptyList, iconAction, diffView, actionRow, settingRow } from "./ui.js";
import { lineDiff } from "./diff.js";

export const scriptsOverlay = (script = null) => ({ mod: "coordinator", kind: "dialog", width: 900, height: 0.85, props: { dialog: "scripts", ...(script ? { script } : {}) } });
export const openScripts = (script = null) => openOverlay(scriptsOverlay(script));
const reviewOverlay = (slot, address) => ({ mod: "coordinator", kind: "dialog", width: 900, height: 0.85, props: { dialog: "script-review", slot, address } });

// Every approved script of the pool: { id (repo/name), repo, name, approved, proposed? }, by repo and name.
export const poolOf = (state) =>
  Object.entries(state?.repoPlugins ?? {})
    .flatMap(([repo, r]) => (r.plugins?.scripts?.items ?? []).filter((s) => s.approved).map((s) => ({ ...s, id: `${repo}/${s.name}`, repo })))
    .sort((a, b) => a.id.localeCompare(b.id));

// The secret names a script's content reads, and the arguments it takes, as a line.
export const detailOf = (v) => {
  const uses = usesOf(v.content, [], v.path);
  return [uses.length ? `Uses ${uses.join(", ")}` : "Uses no secrets", v.args ? `takes ${v.args}` : "names no arguments"].join(" · ");
};

// Scripts' content shown as code, each by the id it's drawn with: its editor state made only outside a draw (Herdr
// refuses one made while a view draws), as a view opens, State changes or the user picks one, and released as its
// content changes, it's no longer shown or the view closes.
export class CodeStates {
  constructor() {
    this.kept = new Map();
  }

  // Keeps a state for each of `shown` ([{ id, v }], v a script's version) and lets the rest go.
  keep(shown) {
    const t = theme();
    const ids = new Set(shown.map((x) => x.id));
    for (const [id, x] of this.kept) if (!ids.has(id)) this.drop(id, x);
    for (const { id, v } of shown) {
      const had = this.kept.get(id);
      if (had?.hash === v.hash) continue;
      if (had) this.drop(id, had);
      this.kept.set(id, { hash: v.hash, state: fieldState(`code:${id}`, EditorState, codeOptions(t, v.language ?? LANGUAGE[KIND_OF(v.path)], v.content)) });
    }
  }

  drop(id, x) {
    x.state.release();
    this.kept.delete(id);
  }

  // The state for `id` holding exactly the content of `hash`, or none: what's drawn is always what Approve approves.
  get(id, hash) {
    const x = this.kept.get(id);
    return x?.hash === hash ? x.state : null;
  }

  forget() {
    this.keep([]);
  }
}

// One script's content, under a label naming which version and its path: colored for its kind once a state holding
// exactly this content is made, else as plain text, so what's shown is always what State holds now.
export function version(t, codes, id, title, v) {
  const state = codes.get(id, v.hash);
  return v_flex().flex_1().min_w(0).child(label(t, `${title}: ${v.path}`)).child(state ? code(t, id, state) : v_flex().id(id).child(command(t, `${id}-text`, v.content)));
}

// What a script waiting for review would run: its whole content, or for a change to an approved one every line as a
// diff from it, worked out once per pair of versions (kept in `memo`).
// A change's lines from what's approved, kept on `memo` until either changes: worked out as State brings them, never
// while drawing.
function diffOf(memo, { proposed: p, approved: a }) {
  const key = `${a.hash}:${p.hash}`;
  if (memo.diffed?.key !== key) memo.diffed = { key, lines: lineDiff(a.content, p.content) };
  return memo.diffed.lines;
}

function contentOf(t, memo, codes, { proposed: p, approved: a }, ids) {
  if (!a) return version(t, codes, ids.content, "Proposed", p);
  diffOf(memo, { proposed: p, approved: a });
  const path = a.path === p.path ? p.path : `${a.path} → ${p.path}`;
  return v_flex().min_w(0).child(label(t, `Changes from approved: ${path}`)).child(diffView(t, ids.diff, memo.diffed.lines));
}

// A script's kind by its file name, and what a new one of each kind starts as.
// The language each kind's code is colored as.
const LANGUAGE = { shell: "sh", node: "js", python: "py" };
const KIND_OF = (path) => (/\.(mjs|js|cjs)$/.test(path ?? "") ? "node" : /\.py$/.test(path ?? "") ? "python" : "shell");
const STARTER = {
  shell: "#!/bin/sh\nset -eu\n\n",
  node: "// Node's own modules only (node:...).\n\n",
  python: "# /// script\n# dependencies = []\n# ///\n\n",
};

// A script's two switches, each set alone, at once (`flip`: which, and whether it's on).
const SWITCHES = [
  ["run", "Ask me before it runs", "Each run waits for you, with its arguments: Run once or Decline. A landing runs it without asking."],
  ["output", "Ask me before the agent sees its output", "It runs, and you read what it printed first: Share or Keep private."],
];
const switches = (t, id, item, busy, flip) =>
  v_flex().child(label(t, "When it's used")).children([
    ...SWITCHES.map(([key, title, about]) => settingRow(t, title, about, toggle(t, `${id}-asks-${key}`, Boolean(item.asks?.[key]), (_e, cx) => flip(cx, key, !item.asks?.[key]), !busy))),
    words(t, "Only you can change these. They stay as set when its code changes.", { size: "small", tone: "dim" }),
  ]);

export class ScriptsDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.picked = props().script ?? null;
    this.busy = null;
    this.done = null;
    this.codes = new CodeStates();
    this.keepCode();
    follow(cx, () => this.keepCode());
  }

  // The picked script's content as code, made here, never while drawing.
  keepCode() {
    const s = this.picked ? poolOf(hubState()).find((x) => x.id === this.picked) : null;
    this.codes.keep(s ? [{ id: `scripts-content-${s.id}`, v: s.approved }] : []);
  }

  close() {
    this.codes.forget();
    closeOverlay(this.overlay);
  }

  pick(cx, id) {
    this.picked = id;
    this.done = null;
    this.keepCode();
    cx.notify();
  }

  // A change to a script, as the user: `busy` said while it's made, `done` once it is, when there's something to say.
  change(cx, s, change, busy, done = null) {
    if (this.busy) return;
    this.busy = busy;
    this.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await changeFeature("scripts", s.repo, change);
        this.done = done && { ok: true, message: done };
      } catch (e) {
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      this.busy = null;
      cx.notify();
    });
  }

  // Each repo's scripts under its name.
  list(t, pool) {
    if (!pool.length) return [emptyList(t, "No approved scripts yet: an agent asks from its slot's Runbook, or you write one.")];
    return [...new Set(pool.map((s) => s.repo))].flatMap((repo, i) => [
      label(t, repo, { first: i === 0 }),
      ...pool.filter((s) => s.repo === repo).map((s) => listRow(t, `scripts-row-${s.id}`, { name: s.name, detail: detailOf(s.approved), onClick: (cx) => this.pick(cx, s.id) })),
    ]);
  }

  // One script, read whole; a change an agent proposed is only said, with the slots whose Runbooks wait on it.
  script(t, s) {
    const slots = s.proposed ? [...new Set(scriptTasks(hubState()).filter((w) => w.id === s.id && w.step.kind === "wait").map((w) => w.slot))] : [];
    return [
      h_flex().pt(4).gap(10).items_center().child(link(t, "scripts-back", "All scripts", (_e, cx) => this.pick(cx, null))),
      ...(s.approved.description ? [intro(t, s.approved.description)] : []),
      words(t, `${detailOf(s.approved)}.`, { size: "small", tone: "dim" }),
      ...(slots.length ? [words(t, `A change to it waits for your review in ${slots.map((x) => `${x}'s`).join(" and ")} Runbook${slots.length > 1 ? "s" : ""}.`, { size: "small", tone: "dim" })] : []),
      switches(t, "scripts", s, this.busy, (cx, key, on) => this.change(cx, s, { switch: { name: s.name, [key]: on } }, "Saving…")),
      version(t, this.codes, `scripts-content-${s.id}`, "Approved", s.approved),
      h_flex().pt(12).gap(8)
        .child(button(t, "scripts-edit", "Edit", (cx) => this.startWriting(cx, t, s), { kind: "quiet", tooltip: "Change it yourself: saving approves your version for use" }))
        .child(button(t, "scripts-remove", "Remove", (cx) => this.change(cx, s, { remove: s.name }, `Removing ${s.id}…`, `${s.id} is removed.`))),
    ];
  }

  // The form writing a script: a new one (its repo picked), or an edit of `s` (its repo and name kept), from what's
  // approved.
  startWriting(cx, t, s = null) {
    const v = s?.approved ?? null;
    const kind = v ? KIND_OF(v.path) : "shell";
    this.write = {
      repo: s?.repo ?? null,
      fixed: Boolean(s),
      path: v?.path ?? null,
      kind,
      name: fieldState("script-name", InputState, { placeholder: "deploy", value: s?.name ?? "" }),
      description: fieldState("script-description", InputState, { placeholder: "What it does, one line: how agents find it", value: v?.description ?? "" }),
      args: fieldState("script-args", InputState, { placeholder: "Its usage, such as <env> [files] (none when it takes none)", value: v?.args ?? "" }),
      content: this.contentField(t, v?.content ?? STARTER[kind], kind),
    };
    this.done = null;
    cx.notify();
  }

  // The content's editor, colored for `kind`; made again as the kind changes, since its language is fixed.
  contentField(t, value, kind) {
    return fieldState("script-content", EditorState, { value, language: LANGUAGE[kind], font_size: 12.5, syntax: codeColors(t) });
  }

  // Saves the form through the hub, which hashes it and keeps it approved for use.
  save(cx) {
    const w = this.write;
    const name = w.name.value().trim();
    if (!w.repo || !name) {
      this.done = { ok: false, message: w.repo ? "Name it first." : "Pick its repo first." };
      return cx.notify();
    }
    const text = (f) => f.value().trim() || null;
    const input = { name, kind: w.kind, content: w.content.value(), description: text(w.description), args: text(w.args), ...(w.fixed && w.path && KIND_OF(w.path) === w.kind ? { path: w.path } : {}) };
    this.busy = `Saving ${w.repo.split("/").pop()}/${name}…`;
    this.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await featureAction("scripts", w.repo.split("/").pop(), "write", input);
        this.write = null;
        this.picked = `${w.repo.split("/").pop()}/${name}`;
        this.done = { ok: true, message: "Saved and approved for use." };
      } catch (e) {
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      this.busy = null;
      cx.notify();
    });
  }

  writer(t, state) {
    const w = this.write;
    const row = (title, el) => v_flex().gap(4).pt(6).child(label(t, title)).child(el);
    return [
      h_flex().pt(4).gap(10).items_center().child(link(t, "scripts-write-cancel", "Cancel", (_e, cx) => {
        this.write = null;
        cx.notify();
      })),
      words(t, w.fixed ? `Edit ${w.repo.split("/").pop()}/${w.name.value()}` : "New script", { size: "title", weight: "bold" }),
      words(t, "Saving approves it for use: any repo's slot runs it, exactly as saved, with the secrets it names, and a Runbook's Script Step names it.", { size: "small", tone: "dim" }),
      ...(w.fixed ? [] : [row("Repo", h_flex().gap(6).flex_wrap().children((state?.repos ?? []).map((full) => button(t, `scripts-write-repo-${full.replace("/", "-")}`, full, (cx) => {
        w.repo = full;
        cx.notify();
      }, { kind: w.repo === full ? "secondary" : "quiet", selected: w.repo === full }))))]),
      ...(w.fixed ? [] : [row("Name", inputField(t, "scripts-write-name", w.name))]),
      row("Kind", segmented(t, "scripts-write-kind", [["shell", "Shell"], ["node", "Node"], ["python", "Python"]], w.kind, (kind, cx) => {
        const was = w.content.value();
        w.content.release();
        w.content = this.contentField(t, was === STARTER[w.kind] ? STARTER[kind] : was, kind);
        w.kind = kind;
        cx.notify();
      })),
      row("What it does", inputField(t, "scripts-write-description", w.description)),
      row("Arguments", inputField(t, "scripts-write-args", w.args)),
      row("Content", box(t, Editor.new(w.content).size_full()).h(320).flex_none()),
      words(t, "Shell, or Node importing only node: modules, or Python with uv's inline header (added when it has none). Read a secret from its environment by name ($API_KEY, process.env.API_KEY).", { size: "meta", tone: "dim" }),
      h_flex().pt(10).gap(8).child(button(t, "scripts-write-save", "Save and approve", (cx) => this.save(cx), { kind: "primary" })),
    ];
  }

  render(t) {
    const pool = poolOf(hubState());
    const s = this.picked ? pool.find((x) => x.id === this.picked) : null;
    const said = progress(t, this.busy, this.done);
    const body = this.write
      ? this.writer(t, hubState())
      : s
      ? this.script(t, s)
      : [
          ...(this.picked ? [note(t, `${this.picked} isn't an approved script.`)] : []),
          intro(t, "Every script you approved, the only ones that run with secrets: any repo's slot runs one, exactly as approved, with the secrets it names. One an agent needs approved waits for you in its slot's Runbook."),
          ...this.list(t, pool),
        ];
    return dialogFrame(v_flex().id("scripts").size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, s && !this.write ? s.id : "Scripts", () => this.close(), this.write ? null : button(t, "scripts-new", "New script", (cx) => this.startWriting(cx, t), { kind: "quiet", icon: "mods/workspace-chrome/plus.svg" })))
      .child(v_flex().id("scripts-body").flex_1().min_h(0).overflow_y_scrollbar().pt(6).gap(4).children(body).when(Boolean(said), (el) => el.child(div().pt(6).child(said))));
  }
}

// What one task of a slot's Runbook waits on for a script (a script Wait, or a Script Step), drawn from State as it asks
// (askedOf): its content, where Approve approves exactly what's shown and either decision answers every slot waiting on
// it; one run, exactly as shown; or its output, read from the hub, never from State. It closes once nothing more is asked.
export class ScriptReviewDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.slot = props().slot;
    this.address = props().address;
    this.busy = null;
    this.error = null;
    this.printed = null;
    this.codes = new CodeStates();
    this.keepCode();
    this.read(cx);
    follow(cx, () => {
      this.keepCode();
      this.read(cx);
      // Approved, its run asking next: that's shown in its place.
      if (this.deciding && this.asked() && this.what() !== this.deciding) this.busy = this.deciding = null;
      // Decided, with what it asked to run still running on the hub: nothing left to do here.
      if (this.busy && !this.asked()) this.close();
    });
  }

  // The task as it waits now, with its script, or null once it doesn't.
  asked() {
    const state = hubState();
    const w = scriptTasks(state).find((w) => w.slot === this.slot && w.step.address === this.address) ?? null;
    if (w) this.id = w.id;
    return w && asksUser(state, w.slot, w.step) ? w : null;
  }

  what() {
    const w = this.asked();
    return w && askedOf(w);
  }

  // What's shown as code, made here, never while drawing, and a change's diff worked out.
  keepCode() {
    const w = this.asked();
    const what = this.what();
    const out = this.printed;
    const shown = what === "output" ? out?.output && { path: null, language: "text", hash: out.id, content: out.output } : what === "run" ? w.item.approved : what === "content" && !w.item.approved && w.item.proposed;
    this.codes.keep(shown ? [{ id: "script-review-content", v: shown }] : []);
    if (what === "content" && w.item.approved) diffOf(this, w.item);
  }

  // The output it waits on, asked of the hub once.
  read(cx) {
    const id = this.what() === "output" ? this.asked().step.waiting.output : null;
    if (!id || this.printed?.id === id) return;
    this.printed = { id };
    cx.spawn(async (cx) => {
      let got;
      try {
        got = await featureAction("scripts", this.slot, "output", { address: this.address });
      } catch (e) {
        got = { error: String(e?.message ?? e) };
      }
      if (this.closed || this.printed.id !== id) return;
      this.printed = { id, ...got };
      this.keepCode();
      cx.notify();
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.codes.forget();
    closeOverlay(this.overlay);
  }

  // `next`: whether it asks something more once decided, which this then shows, State bringing it.
  decide(cx, busy, work, next = false) {
    if (this.busy) return;
    this.busy = busy;
    this.deciding = next ? this.what() : null;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work();
        if (!next) this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.deciding = null;
      }
      if (!this.deciding) this.busy = null;
      cx.notify();
    });
  }

  // One run of what's approved: exactly this content, with these arguments.
  run(t, { slot, step, item: { approved: v } }) {
    const args = [step.with.args ?? []].flat();
    return [
      intro(t, step.kind === "script" ? `${slot}'s Runbook runs it${withArgs(args)}.` : `${slot} asks to run it${withArgs(args)}.`),
      ...(args.length ? [label(t, "Arguments"), command(t, "script-review-args", args.join("\n"))] : []),
      words(t, `Running it now covers this one run, with these arguments. ${v.description ? `${v.description.replace(/\.$/, "")}. ` : ""}${detailOf(v)}.`, { size: "small", tone: "dim" }),
      version(t, this.codes, "script-review-content", "Approved", v),
    ];
  }

  // What it printed, whole, each secret's value masked before it reached the hub.
  output(t, { slot, step }) {
    const { ok, status } = step.waiting;
    const p = this.printed;
    const landing = step.kind === "wait" && !step.with.args;
    const state = this.codes.get("script-review-content", p?.id);
    return [
      intro(t, `${landing ? `${slot}'s landing` : step.kind === "script" ? `${slot}'s Runbook` : slot} ran it${withArgs([step.with.args ?? []].flat())}. ${ok ? "It succeeded." : `It failed (exit status ${status ?? "none"}).`} The agent hasn't seen this:`),
      p?.error ? note(t, p.error, "blocked") : p?.output === undefined ? note(t, "Reading it from the hub…") : state ? code(t, "script-review-content", state) : note(t, "It printed nothing."),
      words(t, `Keep private: the agent is told only that it ran and ${ok ? "succeeded" : "failed"}, and this is deleted.`, { size: "small", tone: "dim" }),
    ];
  }

  // What the user can do of what it asks.
  buttons(t, w) {
    const decide = (id, name, busy, kind, work, { next = false, disabled = false } = {}) =>
      button(t, `script-review-${id}`, this.busy === busy ? busy : name, (cx) => this.decide(cx, busy, work, next), { kind, disabled: Boolean(this.busy) || disabled });
    const act = (action, input) => () => featureAction("scripts", this.slot, action, { address: this.address, ...input });
    const { approved, proposed, asks } = w.item ?? {};
    if (askedOf(w) === "output") return [
      decide("share", "Share", "Sharing…", "primary", act("share", { share: true }), { disabled: this.printed?.output === undefined }),
      decide("private", "Keep private", "Keeping private…", "secondary", act("share", { share: false })),
    ];
    if (askedOf(w) === "run") return [
      decide("once", "Run once", "Running…", "primary", act("once", { hash: approved.hash, args: (w.step.with.args ?? []).map(String) })),
      decide("decline", "Decline", "Declining…", "secondary", act("once", { decline: true })),
    ];
    const change = (c) => () => changeFeature("scripts", w.repo, c);
    return [
      decide("approve", "Approve", "Approving…", "primary", change({ approve: { name: w.name, hash: proposed.hash } }), { next: Boolean(asks?.run && w.step.kind === "wait" && w.step.with.args) }),
      decide("decline", "Decline", "Declining…", "secondary", change({ decline: w.name })),
    ];
  }

  // A switch set from here, the review staying open.
  flip(cx, w, key, on) {
    if (this.busy) return;
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        await changeFeature("scripts", w.repo, { switch: { name: w.name, [key]: on } });
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  review(t, w) {
    const { approved, proposed: p } = w.item;
    const asks = ({ slot, step }) => (step.kind === "script" ? `${slot}'s Runbook runs it${withArgs([step.with.args ?? []].flat())}.` : step.with.args ? `${slot} asks to run it${withArgs(step.with.args)}.` : `${slot} asks you to approve it for later use.`);
    const others = waitersOf(hubState(), w.id).filter((x) => x.slot !== w.slot || x.step.address !== w.step.address);
    const too = ({ slot, step }) => `${slot} waits for it too${step.with.args ? `, to run it${withArgs([step.with.args].flat())}` : ""}: your decision answers it as well.`;
    return [
      intro(t, asks(w)),
      words(t, `${approved ? "A change to the script you approved" : "A new script"}${p.description ? `: ${p.description.replace(/\.$/, "")}` : ""}. ${detailOf(p)}.`),
      ...others.map((x) => words(t, too(x), { size: "small", tone: "dim" })),
      words(t, "Approving lets any repo's slot run exactly this content, with every secret it names and any arguments.", { size: "small", tone: "dim" }),
      switches(t, "script-review", w.item, this.busy, (cx, key, on) => this.flip(cx, w, key, on)),
      contentOf(t, this, this.codes, w.item, { content: "script-review-content", diff: "script-review-diff" }),
    ];
  }

  render(t) {
    const w = this.asked();
    const what = w && askedOf(w);
    return dialogFrame(v_flex().id("script-review").size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, what === "output" ? `Output of ${this.id}` : what === "run" ? `Run ${this.id}` : this.id ?? "Script", () => this.close()))
      .child(v_flex().id("script-review-body").flex_1().min_h(0).overflow_y_scrollbar().pt(6).gap(4)
        .children(w ? this[{ content: "review", run: "run", output: "output" }[what]](t, w) : [note(t, `${this.id ?? "This script"} isn't waiting for your review now.`)]))
      .when(Boolean(this.error), (el) => el.child(note(t, this.error, "blocked")))
      .when(Boolean(w), (el) => el.child(actionRow().pt(12).children(this.buttons(t, w))));
  }
}

const overlay = (slot, step) => reviewOverlay(slot, step.address);

export default {
  name: "scripts",
  headerButtons: (t) => [iconAction(t, "co-scripts", "mods/coordinator/scripts.svg", "Scripts", () => openScripts())],
  dialogs: { scripts: ScriptsDialog, "script-review": ScriptReviewDialog },
  wait: {
    for: "script",
    buttons: (_t, { slot, step }) => [{ id: "review", label: "Review", primary: true, tooltip: step.waiting?.output ? "Read what it printed, then share it or keep it private" : step.waiting === "once" || step.with.approved ? "Read the script and this run's arguments, then run it once or decline" : "Read the script, then approve or decline it", run: () => void openOverlay(overlay(slot, step)) }],
    overlay,
  },
};
