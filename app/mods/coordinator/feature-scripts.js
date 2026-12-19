// Managed scripts, their UI side (the data is shared/feature-scripts.js, the hub side hub/feature-scripts.js): the
// Scripts icon in the panel's header, with how many wait for the user's review, opening one popup that lists every
// script of the pool, those waiting first, then by repo, each with its state, the secret names it reads and its arguments, and a
// script's review: what it does, who proposed it, the slots waiting to run it, its content (when it changes an
// approved one, every line as a diff: removed red, added green), and Approve (exactly the content shown), Decline and Remove. A proposal or a Run
// Request newly waiting is told in the bell, its click opening that script's review. And the Slot view's ask: each script
// the slot has a Run Request for, or proposed, waiting for the user, with that same content or diff, Approve and Decline.

import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { hubState, follow } from "./hub-state.js";
import { changeFeature } from "./hub-features.js";
import { usesOf } from "./shared/feature-scripts.js";
import { words, button, link, badge } from "./ui-controls.js";
import { dialogFrame, dialogHeader, intro, label, listRow, note, progress, command, emptyList, countButton, sectionHeading, diffView, callout, actionRow } from "./ui.js";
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
const withArgs = (args) => (args.length ? ` with ${args.join(" ")}` : "");
const runWords = (r) => `${r.slot}${withArgs(r.args)}`;

// The scripts waiting for the user that `slot` asked for: those it has a Run Request for, or proposed.
export const askedBy = (state, slot) => poolOf(state).filter((s) => s.proposed && (s.proposed.by === slot || s.runs.some((r) => r.slot === slot)));

// One script's content, under a label naming which version and its path.
const version = (t, id, title, v) => v_flex().flex_1().min_w(0).child(label(t, `${title}: ${v.path}`)).child(command(t, id, v.content));

// What a script waiting for review would run: its whole content, or for a change to an approved one every line as a
// diff from it, worked out once per pair of versions (kept in `memo`).
function contentOf(t, memo, s, ids) {
  const p = s.proposed;
  const a = s.approved;
  if (!p || !a) return version(t, ids.content, p ? "Proposed" : "Approved", p ?? a);
  const key = `${a.hash}:${p.hash}`;
  if (memo.diffed?.key !== key) memo.diffed = { key, lines: lineDiff(a.content, p.content) };
  const path = a.path === p.path ? p.path : `${a.path} → ${p.path}`;
  return v_flex().min_w(0).child(label(t, `Changes from approved: ${path}`)).child(diffView(t, ids.diff, memo.diffed.lines));
}

// The user's decision on a script waiting for review, as the user: exactly the content shown approved, or declined.
const approval = (s) => ({ approve: { name: s.name, hash: s.proposed.hash } });
const declining = (s) => ({ decline: s.name });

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
      contentOf(t, this, s, { content: `scripts-content-${s.id}`, diff: `scripts-diff-${s.id}` }),
      h_flex().pt(12).gap(8)
        .when(Boolean(p), (el) => el
          .child(button(t, "scripts-approve", "Approve", (cx) => this.decide(cx, s, `Approving ${s.id}`, approval(s)), { kind: "primary" }))
          .child(button(t, "scripts-decline", "Decline", (cx) => this.decide(cx, s, `Declining ${s.id}`, declining(s)))))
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

// The Slot view's ask for each script waiting for the user that its slot asked for (askedBy): what it asks, what the
// script does, the secret names it uses and its arguments, its content or diff, and Approve and Decline, which answer
// its Run Requests as the Scripts review's do. Gone once the user decides, since it draws from State.
class ScriptsSection {
  constructor(host) {
    this.host = host;
    this.busy = null;
    this.memos = {};
  }

  decide(cx, s, change) {
    if (this.busy) return;
    this.busy = s.id;
    cx.notify();
    cx.spawn(async (cx) => {
      await changeFeature("scripts", s.repo, change).catch((e) => this.host.fail(e));
      this.busy = null;
      cx.notify();
    });
  }

  render(t, { name }) {
    return askedBy(hubState(), name).flatMap((s) => {
      const p = s.proposed;
      const runs = s.runs.filter((r) => r.slot === name);
      const asks = runs.length ? runs.map((r) => `It asks to run ${s.id}${withArgs(r.args)}.`).join(" ") : `It proposed ${s.id}.`;
      const what = `${asks} ${s.approved ? "A change to the script you approved" : "A new script"}${p.description ? `: ${p.description.replace(/\.$/, "")}` : ""}. ${detailOf(p)}.`;
      const id = `slot-script-${s.id}`;
      const busy = this.busy === s.id;
      return [
        callout(t, id, what),
        contentOf(t, (this.memos[s.id] ??= {}), s, { content: `${id}-content`, diff: `${id}-diff` }),
        actionRow().pt(8)
          .child(button(t, `${id}-approve`, busy ? "Deciding…" : "Approve", (cx) => this.decide(cx, s, approval(s)), { kind: "primary", tooltip: "Lets any repo's slot run exactly this content with that repo's own secrets, and runs it now for each slot that asked" }))
          .child(button(t, `${id}-decline`, "Decline", (cx) => this.decide(cx, s, declining(s)))),
      ];
    });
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
  name: "scripts",
  headerButtons: (t) => [countButton(t, "co-scripts", "mods/coordinator/scripts.svg", "Scripts", poolOf(hubState()).filter((s) => s.proposed).length, () => openScripts())],
  dialogs: { scripts: ScriptsDialog },
  slotSection: ScriptsSection,
  notices,
};
