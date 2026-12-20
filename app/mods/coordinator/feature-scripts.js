// Managed scripts, their UI side (the data is shared/feature-scripts.js, the hub side hub/feature-scripts.js): the
// Scripts icon in the panel's header, with how many wait for the user's review, opening one popup that lists every
// script of the pool, those waiting first, then by repo, each with its state, the secret names it reads and its arguments, and a
// script's review: what it does, who proposed it, the slots waiting to run it, its content (when it changes an
// approved one, every line as a diff: removed red, added green), and Approve (exactly the content shown), Decline and Remove. A proposal or a Run
// Request newly waiting is told in the bell, its click opening that script's review. And the Slot view's ask: each script
// the slot has a Run Request for, or proposed, waiting for the user, with that same content or diff, Approve and Decline.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Editor, EditorState } from "gpui-base";
import { openOverlay, closeOverlay, props, theme } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { changeFeature, featureAction } from "./hub-features.js";
import { fieldState } from "./drafts.js";
import { usesOf } from "./shared/feature-scripts.js";
import { words, button, link, badge, inputField, box, segmented, code, codeOptions, codeColors } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, listRow, note, progress, command, emptyList, countButton, sectionHeading, diffView, callout, actionRow } from "./ui.js";
import { lineDiff } from "./diff.js";

export const scriptsOverlay = (script = null) => ({ mod: "coordinator", kind: "dialog", width: 900, height: 0.85, props: { dialog: "scripts", ...(script ? { script } : {}) } });
export const openScripts = (script = null) => openOverlay(scriptsOverlay(script));

const STATES = { waiting: ["Needs review", "warning"], changed: ["Changed since approval", "warning"], approved: ["Approved", "success"] };

// Every script of the pool: { id (repo/name), repo, name, approved, proposed, runs (its Run Requests), state }, those
// waiting for the user first, then by repo and name.
export function poolOf(state) {
  const all = Object.entries(state?.repoPlugins ?? {}).flatMap(([repo, r]) => {
    const d = r.plugins?.scripts;
    return (d?.items ?? []).map((s) => ({ ...s, id: `${repo}/${s.name}`, repo, runs: (d.runs ?? []).filter((x) => x.name === s.name), state: s.proposed ? (s.approved ? "changed" : "waiting") : "approved" }));
  });
  return all.sort((a, b) => Number(Boolean(b.proposed)) - Number(Boolean(a.proposed)) || a.id.localeCompare(b.id));
}

// The secret names a script's content reads, and the arguments it takes, as a line.
const detailOf = (v) => {
  const uses = usesOf(v.content, [], v.path);
  return [uses.length ? `Uses ${uses.join(", ")}` : "Uses no secrets", v.args ? `takes ${v.args}` : "names no arguments"].join(" · ");
};
const withArgs = (args) => (args.length ? ` with ${args.join(" ")}` : "");
const runWords = (r) => `${r.slot}${withArgs(r.args)}`;

// The scripts waiting for the user that `slot` asked for: those it has a Run Request for, or proposed.
export const askedBy = (state, slot) => poolOf(state).filter((s) => s.proposed && (s.proposed.by === slot || s.runs.some((r) => r.slot === slot)));

// Scripts' content shown as code, each by the id it's drawn with: its editor state made only outside a draw (Herdr
// refuses one made while a view draws), as a view opens, State changes or the user picks one, and released as its
// content changes, it's no longer shown or the view closes.
class CodeStates {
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
      this.kept.set(id, { hash: v.hash, state: fieldState(`code:${id}`, EditorState, codeOptions(t, LANGUAGE[KIND_OF(v.path)], v.content)) });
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

// The version of a script shown whole (none, when it's a change shown as a diff), for CodeStates.
const shownOf = (s, id) => (s && !(s.proposed && s.approved) ? [{ id, v: s.proposed ?? s.approved }] : []);

// One script's content, under a label naming which version and its path: colored for its kind once a state holding
// exactly this content is made, else as plain text, so what's shown is always what State holds now.
function version(t, codes, id, title, v) {
  const state = codes.get(id, v.hash);
  return v_flex().flex_1().min_w(0).child(label(t, `${title}: ${v.path}`)).child(state ? code(t, id, state) : v_flex().id(id).child(command(t, `${id}-text`, v.content)));
}

// What a script waiting for review would run: its whole content, or for a change to an approved one every line as a
// diff from it, worked out once per pair of versions (kept in `memo`).
function contentOf(t, memo, codes, s, ids) {
  const p = s.proposed;
  const a = s.approved;
  if (!p || !a) return version(t, codes, ids.content, p ? "Proposed" : "Approved", p ?? a);
  const key = `${a.hash}:${p.hash}`;
  if (memo.diffed?.key !== key) memo.diffed = { key, lines: lineDiff(a.content, p.content) };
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

// The user's decision on a script waiting for review, as the user: exactly the content shown approved, or declined.
const approval = (s) => ({ approve: { name: s.name, hash: s.proposed.hash } });
const declining = (s) => ({ decline: s.name });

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
    this.codes.keep(shownOf(s, `scripts-content-${s?.id}`));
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

  // The user's decision on a script, as the user: what the hub then does with its waiting runs comes back as State.
  decide(cx, s, what, change) {
    if (this.busy) return;
    this.busy = `${what}…`;
    this.done = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await changeFeature("scripts", s.repo, change);
        this.done = { ok: true, message: `${what} done.` };
      } catch (e) {
        this.done = { ok: false, message: String(e?.message ?? e) };
      }
      this.busy = null;
      cx.notify();
    });
  }

  // Those waiting for the user first, each named with its repo, then each repo's approved.
  list(t, pool) {
    if (!pool.length) return [emptyList(t, "No managed scripts yet: an agent proposes one, or runs one from its worktree.")];
    const row = (s, name) => listRow(t, `scripts-row-${s.id}`, { name, detail: detailOf(s.proposed ?? s.approved), right: badge(t, ...STATES[s.state]), onClick: (cx) => this.pick(cx, s.id) });
    const waiting = pool.filter((s) => s.proposed);
    const approved = pool.filter((s) => !s.proposed);
    const repos = [...new Set(approved.map((s) => s.repo))];
    return [
      ...(waiting.length ? [sectionHeading(t, "Needs review"), ...waiting.map((s) => row(s, s.id))] : []),
      ...repos.flatMap((repo, i) => [label(t, repo, { first: i === 0 && !waiting.length }), ...approved.filter((s) => s.repo === repo).map((s) => row(s, s.name))]),
    ];
  }

  review(t, s) {
    const p = s.proposed;
    const a = s.approved;
    const what = (p ?? a).description;
    const lines = [
      p ? `Proposed by ${p.by ?? "the user"}${a ? ", a change to what you approved" : ""}.` : null,
      `${detailOf(p ?? a)}.`,
      p ? "Approving lets any repo's slot run exactly this content with that repo's own secrets and any arguments." : null,
    ].filter(Boolean);
    return [
      h_flex().pt(4).gap(10).items_center()
        .child(link(t, "scripts-back", "All scripts", (_e, cx) => this.pick(cx, null)))
        .child(badge(t, ...STATES[s.state])),
      ...(what ? [intro(t, what)] : []),
      ...lines.map((l) => words(t, l, { size: "small", tone: "dim" })),
      ...(s.runs.length ? [label(t, "Waiting to run it"), ...s.runs.map((r) => words(t, runWords(r), { size: "small", mono: true }))] : []),
      contentOf(t, this, this.codes, s, { content: `scripts-content-${s.id}`, diff: `scripts-diff-${s.id}` }),
      h_flex().pt(12).gap(8)
        .when(Boolean(p), (el) => el
          .child(button(t, "scripts-approve", "Approve", (cx) => this.decide(cx, s, `Approving ${s.id}`, approval(s)), { kind: "primary" }))
          .child(button(t, "scripts-decline", "Decline", (cx) => this.decide(cx, s, `Declining ${s.id}`, declining(s)))))
        .child(button(t, "scripts-edit", "Edit", (cx) => this.startWriting(cx, t, s), { kind: "quiet", tooltip: "Change it yourself: saving approves your version for use" }))
        .when(Boolean(a), (el) => el.child(button(t, "scripts-remove", "Remove", (cx) => this.decide(cx, s, `Removing ${s.id}`, { remove: s.name })))),
    ];
  }

  // The form writing a script: a new one (its repo picked), or an edit of `s` (its repo and name kept), from what it
  // would run now.
  startWriting(cx, t, s = null) {
    const v = s ? s.proposed ?? s.approved : null;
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
      words(t, "Saving approves it for use: any repo's slot runs it, exactly as saved, with that repo's own secrets, and a Runbook's Script Step names it.", { size: "small", tone: "dim" }),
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
      ? this.review(t, s)
      : [
          ...(this.picked ? [note(t, `${this.picked} isn't a managed script now.`)] : []),
          intro(t, "Every repo's managed scripts, the only ones that run with secrets. You review each and approve it for use: any repo's slot then runs it, exactly as approved, with its own repo's secrets. A slot that asks to run one still needing review gets its result once you approve it."),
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

// A slot's own popup reviewing each script waiting for the user that it asked for (askedBy): what it asks, what the
// script does, the secret names it uses and its arguments, its content or diff, and Approve and Decline, which answer
// its Run Requests as the Scripts review's do. Drawn from State, so a script decided leaves it; with none left it says
// so.
export const slotScriptsOverlay = (slot) => ({ mod: "coordinator", kind: "dialog", width: 900, height: 0.85, props: { dialog: "slot-scripts", slot } });
export const openSlotScripts = (slot) => openOverlay(slotScriptsOverlay(slot));

export class SlotScriptsDialog {
  constructor(_view, cx) {
    this.overlay = props()?.overlay;
    this.slot = props().slot;
    this.busy = null;
    this.error = null;
    this.memos = {};
    this.codes = new CodeStates();
    this.keepCode();
    follow(cx, () => this.keepCode());
  }

  // Each asked script's content as code, made here, never while drawing.
  keepCode() {
    this.codes.keep(askedBy(hubState(), this.slot).flatMap((s) => shownOf(s, `slot-script-${s.id}-content`)));
  }

  close() {
    this.codes.forget();
    closeOverlay(this.overlay);
  }

  decide(cx, s, change) {
    if (this.busy) return;
    this.busy = s.id;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      await changeFeature("scripts", s.repo, change).catch((e) => {
        this.error = e.message;
      });
      this.busy = null;
      cx.notify();
    });
  }

  render(t) {
    const asked = askedBy(hubState(), this.slot);
    const body = asked.length
      ? asked.flatMap((s) => {
        const p = s.proposed;
        const runs = s.runs.filter((r) => r.slot === this.slot);
        const asks = runs.length ? runs.map((r) => `It asks to run ${s.id}${withArgs(r.args)}.`).join(" ") : `It proposed ${s.id}.`;
        const what = `${asks} ${s.approved ? "A change to the script you approved" : "A new script"}${p.description ? `: ${p.description.replace(/\.$/, "")}` : ""}. ${detailOf(p)}.`;
        const id = `slot-script-${s.id}`;
        const busy = this.busy === s.id;
        return [
          sectionHeading(t, s.id),
          callout(t, id, what),
          contentOf(t, (this.memos[s.id] ??= {}), this.codes, s, { content: `${id}-content`, diff: `${id}-diff` }),
          actionRow().pt(8).pb(12)
            .child(button(t, `${id}-approve`, busy ? "Deciding…" : "Approve", (cx) => this.decide(cx, s, approval(s)), { kind: "primary", tooltip: "Lets any repo's slot run exactly this content with that repo's own secrets, and runs it now for each slot that asked" }))
            .child(button(t, `${id}-decline`, "Decline", (cx) => this.decide(cx, s, declining(s)))),
        ];
      })
      : [note(t, `Nothing of ${this.slot} waits for your review now.`)];
    return dialogFrame(v_flex().id("slot-scripts").size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, `${this.slot} asks you`, () => this.close()))
      .child(v_flex().id("slot-scripts-body").flex_1().min_h(0).overflow_y_scrollbar().pt(6).gap(4).children(body).when(Boolean(this.error), (el) => el.child(note(t, this.error, "blocked"))));
  }
}

// The Slot view's line for the scripts its slot asked for that wait for the user, opening its popup to review them.
class ScriptsSection {
  render(t, { name }) {
    const asked = askedBy(hubState(), name);
    if (!asked.length) return [];
    const what = asked.length === 1 ? `${asked[0].id} waits for your review.` : `${asked.length} scripts wait for your review: ${asked.map((s) => s.id).join(", ")}.`;
    return [callout(t, "slot-scripts-ask", what, [button(t, "slot-scripts-open", "Review", () => openSlotScripts(name), { kind: "primary" })])];
  }
}

// What the bell says of scripts newly waiting: a Run Request each, or a proposal none asked to run yet.
function notices(state) {
  return poolOf(state).filter((s) => s.proposed).flatMap((s) => {
    const action = { overlay: scriptsOverlay(s.id) };
    if (s.runs.length)
      return s.runs.map((r) => ({ action: { overlay: slotScriptsOverlay(r.slot) }, key: `script-run:${s.repo}:${r.id}`, title: `${r.slot} asks to run ${s.id}`, body: `It waits for your review${s.approved ? " of a change" : ""}: open it to approve or decline, and it runs${r.args.length ? ` with ${r.args.join(" ")}` : ""}.` }));
    return [{ key: `script:${s.id}:${s.proposed.hash}`, title: `${s.id} waits for your review`, body: `Proposed by ${s.proposed.by ?? "the user"}: open it to approve or decline.`, action: state.slots?.[s.proposed.by] ? { overlay: slotScriptsOverlay(s.proposed.by) } : action }];
  });
}

export default {
  name: "scripts",
  headerButtons: (t) => [countButton(t, "co-scripts", "mods/coordinator/scripts.svg", "Scripts", poolOf(hubState()).filter((s) => s.proposed).length, () => openScripts())],
  dialogs: { scripts: ScriptsDialog, "slot-scripts": SlotScriptsDialog },
  slotSection: ScriptsSection,
  notices,
  // Each slot with a script it asked to run, or proposed, waiting for the user's review.
  waiting: (state) => {
    const out = {};
    for (const s of poolOf(state).filter((x) => x.proposed)) {
      for (const slot of new Set([s.proposed.by, ...s.runs.map((r) => r.slot)].filter((x) => state.slots?.[x]))) out[slot] = [...(out[slot] ?? []), { what: `review the script ${s.id}`, overlay: slotScriptsOverlay(slot) }];
    }
    return out;
  },
};
