// Managed scripts, their UI side (the data is shared/feature-scripts.js, the hub side hub/feature-scripts.js): the
// Scripts icon in the panel's header, with how many wait for the user's review, opening one popup that lists every
// script of the pool, those waiting first, then by repo, each with its state, the secret names it reads and its arguments, and a
// script's review: what it does, who proposed it, the slots waiting to run it, its content (when it changes an
// approved one, every line as a diff: removed red, added green), and Approve (exactly the content shown), Decline and Remove. A proposal or a Run
// Request newly waiting is told in the bell, its click opening that script's review.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { changeFeature } from "./hub-features.js";
import { usesOf } from "./shared/feature-scripts.js";
import { words, button, link, badge } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, listRow, note, progress, command, emptyList, countButton, sectionHeading, diffView } from "./ui.js";
import { lineDiff } from "./diff.js";

export const scriptsOverlay = (script = null) => ({ mod: "coordinator", kind: "dialog", width: 900, height: 0.85, props: { dialog: "scripts", ...(script ? { script } : {}) } });
export const openScripts = (script = null) => openOverlay(scriptsOverlay(script));

const STATES = { waiting: ["Waits for you", "warning"], changed: ["Changed since approval", "warning"], approved: ["Approved", "success"] };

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
const runWords = (r) => `${r.slot}${r.args.length ? ` with ${r.args.join(" ")}` : ""}`;

export class ScriptsDialog {
  constructor(_view, cx) {
    this.picked = props().script ?? null;
    this.busy = null;
    this.done = null;
    follow(cx);
  }

  close() {
    closeOverlay(props().overlay);
  }

  pick(cx, id) {
    this.picked = id;
    this.done = null;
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
      ...(waiting.length ? [sectionHeading(t, "Waiting for you"), ...waiting.map((s) => row(s, s.id))] : []),
      ...repos.flatMap((repo, i) => [label(t, repo, { first: i === 0 && !waiting.length }), ...approved.filter((s) => s.repo === repo).map((s) => row(s, s.name))]),
    ];
  }

  // One script's content, under a label naming which version and its path.
  version(t, id, title, v) {
    return v_flex().flex_1().min_w(0).child(label(t, `${title}: ${v.path}`)).child(command(t, id, v.content));
  }

  // What the proposal changes in what was approved, as one diff; worked out once per pair of versions.
  changes(t, id, a, p) {
    const key = `${a.hash}:${p.hash}`;
    if (this.diffed?.key !== key) this.diffed = { key, lines: lineDiff(a.content, p.content) };
    const path = a.path === p.path ? p.path : `${a.path} → ${p.path}`;
    return v_flex().min_w(0).child(label(t, `Changes from approved: ${path}`)).child(diffView(t, `scripts-diff-${id}`, this.diffed.lines));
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
      p && a ? this.changes(t, s.id, a, p) : this.version(t, `scripts-content-${s.id}`, p ? "Proposed" : "Approved", p ?? a),
      h_flex().pt(12).gap(8)
        .when(Boolean(p), (el) => el
          .child(button(t, "scripts-approve", "Approve", (cx) => this.decide(cx, s, `Approving ${s.id}`, { approve: { name: s.name, hash: p.hash } }), { kind: "primary" }))
          .child(button(t, "scripts-decline", "Decline", (cx) => this.decide(cx, s, `Declining ${s.id}`, { decline: s.name }))))
        .when(Boolean(a), (el) => el.child(button(t, "scripts-remove", "Remove", (cx) => this.decide(cx, s, `Removing ${s.id}`, { remove: s.name })))),
    ];
  }

  render(t) {
    const pool = poolOf(hubState());
    const s = this.picked ? pool.find((x) => x.id === this.picked) : null;
    const said = progress(t, this.busy, this.done);
    const body = s
      ? this.review(t, s)
      : [
          ...(this.picked ? [note(t, `${this.picked} isn't a managed script now.`)] : []),
          intro(t, "Every repo's managed scripts, the only ones that run with secrets: any repo's slot runs an approved one, exactly as you approved it, with its own repo's secrets. One waiting for you runs for the slots that asked once you approve it."),
          ...this.list(t, pool),
        ];
    return dialogFrame(v_flex().id("scripts").size_full().min_h(0).p(18), t)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        this.close();
      })
      .child(dialogHeader(t, s ? s.id : "Scripts", () => this.close()))
      .child(v_flex().id("scripts-body").flex_1().min_h(0).overflow_y_scrollbar().pt(6).gap(4).children(body).when(Boolean(said), (el) => el.child(div().pt(6).child(said))));
  }
}

// What the bell says of scripts newly waiting: a Run Request each, or a proposal none asked to run yet.
function notices(state) {
  return poolOf(state).filter((s) => s.proposed).flatMap((s) => {
    const action = { overlay: scriptsOverlay(s.id) };
    if (s.runs.length)
      return s.runs.map((r) => ({ key: `script-run:${s.repo}:${r.id}`, title: `${r.slot} asks to run ${s.id}`, body: `It waits for your review${s.approved ? " of a change" : ""}: open it to approve or decline, and it runs${r.args.length ? ` with ${r.args.join(" ")}` : ""}.`, action }));
    return [{ key: `script:${s.id}:${s.proposed.hash}`, title: `${s.id} waits for your review`, body: `Proposed by ${s.proposed.by ?? "the user"}: open it to approve or decline.`, action }];
  });
}

export default {
  headerButtons: (t) => [countButton(t, "co-scripts", "mods/coordinator/scripts.svg", "Scripts", poolOf(hubState()).filter((s) => s.proposed).length, () => openScripts())],
  dialogs: { scripts: ScriptsDialog },
  notices,
};
