// The hub's commands on issues and their documents and plans (coord.js main).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { commentReaders, issueRefOf } from "../shared/derive.js";
import { documentIssues, forApproval, unpublishable } from "../shared/feature-runbook.js";
import { PRIORITIES, PRIORITY, commentText, docUrl, parseSlot, slotGroupOf } from "../shared/shared.js";
import { hubLog } from "../worker/hub-log.js";
import * as issues from "../worker/issues.js";
import { handlersFor } from "../worker/profiles.js";
import { changeFeature } from "../worker/records.js";
import { Refusal } from "../worker/refusal.js";
import { USAGE, fail, failed, flags, io, me, print } from "../worker/run.js";
import { attempt, call } from "../worker/server-link.js";
import { here, machineOf, stepsOn } from "../worker/steps.js";
import { reach } from "./api.js";
import * as docs from "./docs.js";
import { draft } from "./draft.js";
import { waitingOn } from "./feature-runbook.js";
import { admit, kept } from "./sending.js";
import * as work from "./work.js";

// The issue the slot running this works on now (its record's), or null.
const issueOfMe = () => {
  const slot = me().slot;
  return slot ? hubLog().state().slots?.[slot]?.issue ?? null : null;
};

// An issue `ref` names, as the slot running this means it: a bare name is its own repo's issue by that name when there's
// one, else as the hub resolves it (repo#name, or the one repo that has it).
const issueRef = (ref) => {
  const repo = parseSlot(me().slot ?? "")?.repo;
  return (ref && repo && issueRefOf(hubLog().state(), ref, repo)) || ref;
};

// The one issue the slot running this has its document `name` on now, as its Runbook says (a running Wait on it, or
// with `working` the Work Step its agent is on), null when none; refused when it could be several.
const documentIssue = (state, name, { working = false } = {}) => {
  const at = documentIssues(state, me().slot, name, { working });
  if (at.length > 1) fail(`${name} could be on ${at.join(" or ")}: name its issue with slug.`, 2);
  return at[0] ?? null;
};

// --priority as given (a number, 1 to 4), or undefined; anything else is refused by the hub's issues.
const priorityOf = (text) => (text === undefined ? undefined : Number(text));

const split = (text) => (text === undefined ? undefined : text.split(",").map((r) => r.trim()).filter(Boolean));

// A document's page on the hub, the link the user opens it at in a paired browser; null while the hub has no API.
function docLink(issue, name) {
  const r = reach();
  return r ? docUrl(r.url, issue, name) : null;
}

function printIssue(i, json) {
  if (json) return print(JSON.stringify(i, null, 2));
  const closed = i.closed ? ` (${i.closed.how}${i.closed.note ? `: ${i.closed.note}` : ""})` : "";
  print(`${i.id}: ${i.title}, ${i.state}${closed} · ${i.type ?? "task"} · ${PRIORITIES[i.priority] ?? i.priority} · ${i.leash ?? "gated"}`);
  if (i.blocked?.length) print(`  waits on ${i.blocked.join(", ")}`);
  for (const l of i.links ?? []) print(`  ${l.label}: ${l.url}`);
  for (const c of i.comments ?? []) print(`  ${c.by}, ${c.at}${c.edited ? ` (edited ${c.edited})` : ""}${c.doc?.open ? ` (open on ${c.doc.name})` : ""}: ${commentText(c)}`);
  for (const d of i.docs ?? []) print(`  document ${d.name} (version ${d.version}): ${d.url}`);
  for (const p of i.plans ?? []) print(`  plan "${p.name}": ${p.target}${p.approved ? `, approved${p.approved.session ? " in the session" : ""}${p.approved.version ? ` (version ${p.approved.version})` : ""}` : ", not approved yet"}`);
  for (const s of i.slots) print(`  ${s.slot ?? s.repo}: ${s.status}${s.group ? `, in the group ${s.group}` : ""}${s.machine ? ` on ${s.machine}` : ""}${s.branch ? `, branch ${s.branch}` : ""}${s.landed?.note ? ` (${s.landed.note})` : ""}`);
  if (!i.slots.length) print("  no slot has worked on it yet");
  print(`\n${i.body.trim() || "(no description)"}`);
}

async function issue(args) {
  const [sub, ...rest] = args;
  const f = flags(rest);
  const named = ["new", "draft", "ls"].includes(sub);
  const slug = named ? f.rest[0] : issueRef(f.rest[0]);
  const title = ["block", "unblock"].includes(sub) ? issueRef(f.rest[1]) : f.rest[1];
  try {
    if (sub === "ls") {
      const g = flags(args);
      const found = issues.list({ all: Boolean(g.all) });
      if (g.json) return print(JSON.stringify(found, null, 2));
      for (const i of found) print(`${i.id}\t${i.state}\t${i.title}\t${i.slots.map((s) => `${s.slot}: ${s.status}`).join(", ")}`);
    } else if (sub === "link") {
      printIssue(issues.link(slug, { label: title, url: f.rest[2] ?? f.url, by: me().slot ?? "the user", remove: Boolean(f.remove) }), f.json);
    } else if (sub === "comment") {
      // A new comment, or with --at the one made then edited (or --remove'd), told by its writer to whoever
      // commentReaders names (an edit or removal only when its writer makes it).
      const by = me().slot ?? "the user";
      const text = f.rest.slice(1).join(" ");
      const { issue, was } = issues.comment(slug, { text, by, at: f.at, remove: Boolean(f.remove) });
      if (!was || was.by === by) {
        const who = me().slot ?? "The user";
        const told = !was ? `Comment on ${issue.id}: ${text}` : f.remove ? `${who} removed their comment on ${issue.id}: ${was.text}` : `${who} edited their comment on ${issue.id}: ${text}`;
        const r = commentReaders(hubLog().state(), issue, me().slot);
        const from = me().slot ? me() : { name: "the user" };
        const said = r.lead ? `${told}\n\nNo slot works on ${issue.id}, so it's told to you as a lead of a group with ${issue.repo}'s slots: pick it up or hand it on.` : told;
        for (const to of r.user ? ["user"] : r.slots) await attempt("send", { from, to, about: issue.id, message: said });
      }
      printIssue(issue, f.json);
    } else if (sub === "block") printIssue(issues.block(slug, title), f.json);
    else if (sub === "unblock") printIssue(issues.unblock(slug, title), f.json);
    else if (sub === "move") printIssue(issues.move(slug, title), f.json);
    else if (sub === "leash") {
      printIssue(issues.setLeash(slug, title), f.json);
    } else if (sub === "draft") {
      const d = draft(f.rest.join(" "));
      if (f.json) return print(JSON.stringify(d, null, 2));
      print(`${d.slug}\t${d.type}\t${d.priority}\t${d.title}\n\n${d.body}`);
    } else if (sub === "new") printIssue(issues.create({ slug, title, body: f.body ?? "", repos: split(f.repos) ?? [], type: f.type ?? "task", priority: priorityOf(f.priority) ?? PRIORITY }), f.json);
    else if (sub === "edit") {
      printIssue(issues.update(slug, { title: f.title, body: f.body, repos: split(f.repos), type: f.type, priority: priorityOf(f.priority) }), f.json);
    }
    else if (sub === "start") {
      // The issue started in a slot of its repo (--slot; else the one work.js slotFor picks, of --group when one is named
      // or the caller works in one; else a new one in --group, the default group when none, on --branch, else its name),
      // on the machine picked (--on, else the preset); --task: the first task, on stdin, signed by whoever starts it,
      // given as a message when that slot's agent already runs.
      const task = f.task ? io().input().trim() : "";
      // --keep yes: a Kept Follower, left for the repo's next issue as it lands; no: one-off again.
      const keep = f.keep === undefined ? null : f.keep === "yes";
      const i = issues.show(slug);
      // No group named: the group the calling slot works in, when State has that slot.
      const state = hubLog().state();
      const group = f.group || (state.slots?.[me().slot] ? slotGroupOf(state, me().slot) : null);
      const at = f.slot || work.slotFor(i, { group, by: me().slot }, state);
      let said;
      const from = me().slot ? me() : { name: "the user" };
      if (task && at && hubLog().state().agents?.[at]) {
        await work.workOnIssue(at, i.id, kept());
        work.setKeep(at, keep);
        // A slot starting it in itself has its own words already.
        if (at !== from.slot) await call("send", { from, to: at, about: i.id, message: task });
        said = `${at}: running${at === from.slot ? "" : ", given the task as a message"}`;
      } else said = await work.startIssue(i.id, { slot: at, group, branch: f.branch || null, on: f.on || null, task, from, keep, kept: kept(), admit });
      print(f.json ? JSON.stringify({ said }) : said);
    }
    else if (sub === "close") printIssue(issues.close(slug, { note: f.note ?? null }), f.json);
    else if (sub === "reopen") printIssue(issues.reopen(slug), f.json);
    else {
      const g = flags(args);
      const which = issueRef(g.rest[0]) ?? issueOfMe();
      if (!which) fail("Name the issue: this slot works on no issue now.", 2);
      const i = issues.show(which);
      printIssue({ ...i, docs: docs.list(i.id).map((d) => ({ name: d.name, title: d.title, version: d.versions.at(-1)?.n ?? 1, url: docLink(i.id, d.name) })) }, g.json);
    }
  } catch (e) {
    failed(e);
  }
}

async function doc(args) {
  const [sub, ...rest] = args;
  const f = flags(rest);
  let slug = issueRef(f.issue) ?? issueOfMe();
  if (!slug && sub !== "publish") fail("Name the issue (--issue <slug>): this slot works on no issue now.", 2);
  try {
    if (sub === "publish") {
      let path = resolve(f.rest[0] ?? "");
      let tmp = null;
      // A page on the slot's own machine (an agent's doc with a path): read there, published here.
      if (f["from-slot"]) {
        const tree = await stepsOn(machineOf(f["from-slot"])).readTree({ name: f["from-slot"], path: f.rest[0] });
        tmp = mkdtempSync(join(tmpdir(), "coord-doc-"));
        path = join(tmp, tree.name);
        for (const x of tree.files) {
          const to = tree.kind === "file" ? path : join(path, x.rel);
          mkdirSync(dirname(to), { recursive: true });
          writeFileSync(to, Buffer.from(x.b64, "base64"));
        }
      }
      let r;
      try {
        const name = f.name ?? docs.docName(path);
        let approval = false;
        const state = hubLog().state();
        if (state.slots?.[me().slot]) {
          slug = issueRef(f.issue) ?? documentIssue(state, name, { working: true }) ?? slug;
          const why = unpublishable(state, me().slot, name, slug);
          if (why) throw new Refusal(why, 3);
          approval = forApproval(state, me().slot, name, slug);
        }
        if (!slug) throw new Refusal("Name the issue (--issue <slug>): this slot works on no issue now.", 2);
        r = docs.publish({ slug, name, path, title: f.title, by: me().slot ?? "the user", approval, handled: (f.handled ?? "").split(",").map((x) => x.trim()).filter(Boolean) });
      } finally {
        if (tmp) rmSync(tmp, { recursive: true, force: true });
      }
      // Published by a slot: its agent's current Step made it, so that Step opens it.
      if (me().slot) changeFeature(me().slot, "runbook", { published: r.name }, null);
      const url = docLink(r.slug, r.name);
      print(f.json ? JSON.stringify({ ...r, url }, null, 2) : `Published ${r.name} on ${r.slug}, version ${r.version}${url ? `: ${url}. Give the user this link, or they open it` : ". The user opens it"} from the Step you're on in the Slot view, or the issue's popup.` + (r.open.length ? `\n${docs.stillOpen(r.open)}` : ""));
    } else if (sub === "ls") {
      const all = docs.list(slug).map((d) => ({ ...d, url: docLink(slug, d.name) }));
      if (f.json) print(JSON.stringify(all, null, 2));
      else for (const d of all) print(`${d.name}\tversion ${d.versions.at(-1)?.n}\t${d.title}\t${d.url}`);
    } else if (sub === "files") {
      // Asked by a slot whose agent runs on another machine: kept there too, its folder there given.
      const got = docs.files(slug, f.rest[0], f.version ? Number(f.version) : undefined);
      const steps = me().slot ? stepsOn(machineOf(me().slot)) : here;
      print(JSON.stringify(steps === here ? got : await docs.filesOn(got, steps), null, 2));
    }
    else fail(USAGE, 2);
  } catch (e) {
    failed(e);
  }
}

async function plan(args) {
  const approving = args[0] === "approve" || args[0] === "approved";
  const withdrawing = args[0] === "withdraw";
  const f = flags(approving || withdrawing ? args.slice(1) : args);
  const state = hubLog().state();
  // An approval in an agent's session is of the plan its Runbook's Wait puts before the user, on that Wait's issue.
  const slug = issueRef(f.issue) ?? (args[0] === "approved" && state.slots?.[me().slot] && f.rest[0] ? documentIssue(state, f.rest[0]) : null) ?? issueOfMe();
  if (!slug && f.rest[0]) fail("Name the issue (--issue <slug>): this slot works on no issue now.", 2);
  if (!slug || !f.rest[0]) fail(USAGE, 2);
  try {
    if (approving) {
      // approved: the user's approval given in an agent's own session, recorded by that slot with what they said.
      const session = args[0] === "approved" ? { by: me().slot, words: f.words ?? "" } : undefined;
      if (session && !session.by) fail("Only a slot's agent records an approval the user gave in its session.", 2);
      if (session && !session.words.trim()) fail("Give the user's words: what they said, or the answer they chose.", 2);
      const seen = f.version !== undefined ? { n: Number(f.version), at: f.at } : undefined;
      const { plan, tell } = docs.approvePlan({ slug, plan: f.rest[0], seen, session });
      // What comes next is the slot's Runbook's: one waiting on this document is handed its next Step by its Wait
      // closing, so it isn't told again.
      const what = [plan.doc ? `document ${plan.target}` : plan.target, plan.approved.version ? `version ${plan.approved.version}` : null].filter(Boolean).join(", ");
      if (tell && !waitingOn(hubLog().state(), tell, plan.target)) await attempt("send", { from: { name: "the user" }, to: tell, about: slug, message: `${plan.by === tell ? "Your" : "The"} plan "${plan.name}" (${what}) on ${slug} is approved.${handlersFor(tell, "plan_approved")}` });
      print(f.json ? JSON.stringify(plan, null, 2) : `Approved ${plan.name} on ${slug}.`);
    } else {
      // A plan its slot's Runbook waits on is revised by republishing it, never withdrawn from under its Wait.
      const waiting = (slot, target) => /@/.test(slot ?? "") && waitingOn(hubLog().state(), slot, target);
      if (withdrawing) {
        const { plan } = docs.withdrawPlan({ slug, plan: f.rest[0], by: me().slot, waiting });
        print(f.json ? JSON.stringify(plan, null, 2) : `Withdrew ${plan.name} (${plan.target}) from ${slug}.`);
      } else {
        const issue = docs.recordPlan({ slug, target: f.rest[0], name: f.name, by: me().slot ?? "the user", replaces: f.replaces, waiting });
        print(f.json ? JSON.stringify(issue.plans, null, 2) : `Recorded on ${slug}${f.replaces ? `, replacing ${f.replaces}` : ""}; the user approves it from the issue.`);
      }
    }
  } catch (e) {
    failed(e);
  }
}

export default { issue, doc, plan };
