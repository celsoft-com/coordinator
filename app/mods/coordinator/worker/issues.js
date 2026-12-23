// Issues: the hub's own tracker, the record of each piece of work. Each repo has its own list of issues, each named by
// its slug, unique in that repo; elsewhere an issue is named by its id, repo#slug (a bare slug names the one issue by
// it in the repo given, else in any repo when only one has it). Slots of its repo work on it (each record's `issue`,
// records.js), any number at once, in any groups; an issue names no group or lead of its own. It keeps its history
// (plans, documents, comments, landings) whoever worked on it. Open until a slot works on it, held while one does,
// closed once each slot that worked on it has landed for it (or by hand). Kept in the hub's State (changed only by Events on its log). Read
// and written only by coord on the hub, for agents and the mod alike. Run by Node, never loaded by the mod.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { slugError, titleError, priorityError, PRIORITY, parseIssue, issueId, parseSlot } from "../shared/shared.js";
import { Refusal } from "./refusal.js";
import { readSlot, writeSlot, announce } from "./records.js";
import { hubLog } from "./hub-log.js";
import { issueOf, issuesOf, issueRefOf, workingOn } from "../shared/derive.js";

export const HUB = join(homedir(), ".local/state/coordinator/hub");
// Where coord keeps its state on a machine, and the hub's server's socket there.
export const STATE = join(homedir(), ".local/state/coordinator");
export const SOCKET = join(STATE, "coord.sock");
const REPO = /^[A-Za-z0-9._-]+$/;
export const TYPES = ["bug", "feature", "task", "chore"];

function hub() {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub; issues live on a hub, switched on in Coordinator's Settings.", 6);
}

// The issue's id that `ref` names (repo#slug, or a slug in `repo`, else in the one repo that has it), refused when
// none or several do.
export function idOf(ref, repo = null) {
  if (!ref) throw new Refusal("Name the issue: repo#name, or its name.", 2);
  if (!parseIssue(ref) && !/^[A-Za-z0-9._-]+$/.test(ref)) throw new Refusal(slugError(ref) ?? `${ref} isn't an issue's name.`, 2);
  const id = issueRefOf(hubLog().state(), ref, parseIssue(ref) ? null : repo);
  if (id && read(id)) return id;
  if (!parseIssue(ref) && !repo) {
    const many = Object.keys(hubLog().state().issues ?? {}).filter((r) => hubLog().state().issues[r]?.[ref]);
    if (many.length > 1) throw new Refusal(`${many.length} repos have an issue ${ref} (${many.map((r) => issueId(r, ref)).join(", ")}): name one as repo#${ref}.`, 2);
  }
  throw new Refusal(`No issue ${ref}${repo && !parseIssue(ref) ? ` in ${repo}` : ""}. \`coord issue ls\` lists them.`, 3);
}

const now = () => new Date().toISOString();


// The issue as the hub's State keeps it, viewed, by its id; null when there's none.
const read = (id) => issueOf(hubLog().state(), id);

// An issue's change, read and saved with no other process's change between: the work runs holding the log's lock.
const atomic = (work) => (...args) => hubLog().locked(() => work(...args));

// Saves what's kept (never the state worked out from the slots), then announces the change. Only closing and
// reopening change whether it's closed: any other save keeps what State has as it saves, so an edit made while
// its last slot lands never reopens it.
function save(issue, { changesState = false } = {}) {
  const { id: _id, repo, slug, body, slots, state, record, blocked, repos: _repos, ...meta } = issue;
  let kept = { state: state === "closed" ? "closed" : "open", closed: meta.closed ?? null };
  const was = hubLog().state().issues?.[repo]?.[slug];
  if (!changesState && was) kept = { state: was.state === "closed" ? "closed" : "open", closed: was.closed ?? null };
  hubLog().append({ type: "issue.saved", repo, slug, issue: { ...meta, ...kept, updated: now(), body: body ?? "" } });
  announce();
  const saved = read(issueId(repo, slug));
  return { ...saved, blocked: blockers(saved) };
}

// Open and held issues (all: closed ones too), held first, then newest.
export function list({ all = false } = {}) {
  hub();
  return issuesOf(hubLog().state(), { all });
}

// The issue `ref` names (idOf; `repo` for a bare slug), refused when there's none.
export function show(ref, repo = null) {
  hub();
  const issue = read(idOf(ref, repo));
  return { ...issue, blocked: blockers(issue) };
}

// A new issue in each repo given (its own list; the same name in each), the first answered. Refused for a name one of
// those repos has already, or a repo not on the hub's list.
function create_({ slug, title, body = "", repos: names = [], type = "task", priority = PRIORITY }) {
  hub();
  const wrong = slugError(slug) ?? titleError(title) ?? (TYPES.includes(type) ? null : `A type is ${TYPES.join(", ")}.`) ?? priorityError(priority);
  if (wrong) throw new Refusal(wrong, 2);
  const list = [...new Set((names ?? []).map((r) => r.trim()).filter(Boolean))];
  if (!list.length) throw new Refusal("Name its repo: an issue is one repo's.", 2);
  const listed = (hubLog().state().repos ?? []).map((r) => r.split("/").pop());
  const bad = list.find((r) => !REPO.test(r) || !listed.includes(r));
  if (bad) throw new Refusal(`${bad} isn't on the hub's list of repos: add it in Repos.`, 2);
  const taken = list.find((r) => hubLog().state().issues?.[r]?.[slug]);
  if (taken) throw new Refusal(`${taken} has an issue ${slug} already.`, 4);
  const made = list.map((repo) => save({ repo, slug, title: title.trim(), type, priority, links: [], created: now(), body, state: "open" }));
  return made[0];
}
export const create = atomic(create_);

// Changes what's given: title, body, type, priority (a new one goes last among its open issues). An issue stays in
// its repo's list.
function update_(ref, change) {
  const issue = show(ref);
  const wrong = (change.title !== undefined ? titleError(change.title) : null) ?? (change.type !== undefined && !TYPES.includes(change.type) ? `A type is ${TYPES.join(", ")}.` : null) ?? (change.priority !== undefined ? priorityError(change.priority) : null);
  if (wrong) throw new Refusal(wrong, 2);
  if (change.repos !== undefined && (change.repos.length !== 1 || change.repos[0] !== issue.repo)) throw new Refusal(`${issue.id} is ${issue.repo}'s issue: open another in each other repo it needs.`, 4);
  return save({
    ...issue,
    ...(change.title !== undefined ? { title: change.title.trim() } : {}),
    ...(change.body !== undefined ? { body: change.body } : {}),
    ...(change.type !== undefined ? { type: change.type } : {}),
    ...(change.priority !== undefined && change.priority !== issue.priority ? { priority: change.priority, order: null } : {}),
  });
}
export const update = atomic(update_);

// Closed by hand (or, with how "landed", once every slot has landed).
function close_(ref, { how = "closed", note = null } = {}) {
  const issue = show(ref);
  if (issue.state === "closed") return issue;
  return save({ ...issue, state: "closed", closed: { at: now(), how, note } }, { changesState: true });
}
export const close = atomic(close_);

function reopen_(ref) {
  const issue = show(ref);
  if (issue.state !== "closed") return issue;
  return save({ ...issue, state: "open", closed: null }, { changesState: true });
}
export const reopen = atomic(reopen_);

// After a slot's landing (recorded on its slot record, for the issue it works on): that issue closes, landed by it,
// once no other slot still works on it. Nothing when the slot works on no open issue. Says the issue as it stands after.
function settleLanding_(slot, id = readSlot(slot).issue) {
  if (!id || !existsSync(HUB)) return null;
  const issue = read(id);
  const mine = issue?.slots.find((s) => s.slot === slot);
  if (!issue || !mine || issue.state === "closed") return null;
  if (mine.status === "landed" && !workingOn(issue).length) return close(issue.id, { how: "landed", note: `${slot}: ${mine.landed?.note ?? "landed"}` });
  return issue;
}
export const settleLanding = atomic(settleLanding_);

// Every issue's name on this hub, in any repo.
export const takenNames = () => new Set(Object.values(hubLog().state().issues ?? {}).flatMap((list) => Object.keys(list ?? {})));

// The slot's issue: the one it works on now (an issue of its repo, by its id or name), set only as its Runbook's Goal
// says (hub/feature-runbook.js followGoal). Any number of slots, in any groups, work on one issue at once.
export function workOn(slot, ref) {
  const id = idOf(ref, parseSlot(slot)?.repo);
  if (parseIssue(id).repo !== parseSlot(slot)?.repo) throw new Refusal(`${id} is ${parseIssue(id).repo}'s issue; ${slot} works in ${parseSlot(slot)?.repo}.`, 4);
  if (readSlot(slot).issue !== id) writeSlot(slot, { issue: id });
  return id;
}

// When work on the issue last landed (its slots' landings), or null.
export function landedAt(issue) {
  const times = issue.slots.map((s) => s.landed?.at).filter(Boolean).sort();
  return times.at(-1) ?? null;
}

// The issue's plans, replaced (docs.js keeps their rules).
function setPlans_(ref, plans) {
  return save({ ...show(ref), plans });
}
export const setPlans = atomic(setPlans_);

// Gated (its agents ask before building and before landing) or free.
export const LEASHES = ["gated", "free"];
function setLeash_(ref, leash) {
  if (!LEASHES.includes(leash)) throw new Refusal(`A leash is ${LEASHES.join(" or ")}.`, 2);
  return save({ ...show(ref), leash });
}
export const setLeash = atomic(setLeash_);

// What a slot's agent starting afresh is given to do: its repo's part of the issue it works on, with what the issue
// is about (left out when it's the user's first task, given apart); "" when it works on none of its repo's.
export function workBrief(id, repo, task = "") {
  const issue = id ? read(id) : null;
  if (!issue || issue.repo !== repo) return "";
  const body = (issue.body ?? "").trim();
  return [`Work on the issue ${issue.slug} (${issue.id}): ${issue.title}.`, body && body !== task.trim() ? body : ""].filter(Boolean).join("\n\n");
}

// Links to an issue's work elsewhere (its ticket, a page): one per URL, oldest first.
function link_(ref, { label, url, by, remove = false }) {
  const issue = show(ref);
  if (!/^https?:\/\//.test(url ?? "")) throw new Refusal("A link is an http(s) URL.", 2);
  const links = (issue.links ?? []).filter((l) => l.url !== url);
  if (!remove) {
    if (!label?.trim()) throw new Refusal("Give the link a label, such as Ticket.", 2);
    links.push({ label: label.trim(), url, by, at: now() });
  }
  return save({ ...issue, links });
}
export const link = atomic(link_);

// A comment on the issue, by a slot or the user, named by when it was made (`at`, unique on its issue). Given `at`,
// that comment is edited (`text`, marked `edited`) or taken off (`remove`), only by its author or the user. Answers
// the issue and the comment as it was before (`was`, null for a new one). A new one may say which of the issue's
// documents it's about (`doc`, { name, version }).
function comment_(ref, { text, by, at, remove = false, doc = null }) {
  const issue = show(ref);
  const slug = issue.id;
  const comments = issue.comments ?? [];
  if (!remove && !text?.trim()) throw new Refusal("Say something.", 2);
  if (at === undefined) {
    let made = Date.now();
    while (comments.some((c) => c.at === new Date(made).toISOString())) made++;
    return { issue: save({ ...issue, comments: [...comments, { by, at: new Date(made).toISOString(), text: text.trim(), ...(doc ? { doc } : {}) }] }), was: null };
  }
  const found = comments.filter((c) => c.at === at);
  if (!found.length) throw new Refusal(`${slug} has no comment made at ${at}.`, 2);
  if (found.length > 1) throw new Refusal(`${slug} has ${found.length} comments made at ${at}; none was changed.`, 4);
  const [was] = found;
  if (by !== "the user" && by !== was.by) throw new Refusal(`Only ${was.by} or the user can change that comment.`, 4);
  const kept = remove ? comments.filter((c) => c !== was) : comments.map((c) => (c === was ? { ...c, text: text.trim(), edited: now() } : c));
  return { issue: save({ ...issue, comments: kept }), was };
}
export const comment = atomic(comment_);

// The user's comments on a plan still with its agent (hub/feature-plan-feedback.js), the document `name` of an issue.
export const openComments = (issue, name) => (issue.comments ?? []).filter((c) => c.doc?.open && c.doc.name === name);
// Those of them made at `ats`, handled in `version` of it: no longer open.
function handleComments_(ref, name, ats, version) {
  const issue = show(ref);
  const done = new Set(openComments(issue, name).filter((c) => ats.includes(c.at)));
  return save({ ...issue, comments: (issue.comments ?? []).map((c) => {
    if (!done.has(c)) return c;
    const { open: _open, ...doc } = c.doc;
    return { ...c, doc: { ...doc, handled: version } };
  }) });
}
export const handleComments = atomic(handleComments_);

const landed = (i) => i?.state === "closed" && i.closed?.how === "landed";

// What an issue waits on: its dependencies not landed yet.
export function blockers(issue) {
  return (issue.blocked_by ?? []).filter((d) => !landed(read(d)));
}

// The issue depends on another on this hub (a bare name: one in the same repo first), refused when that would never
// be met or would make a cycle.
function block_(ref, onRef) {
  const issue = show(ref);
  const slug = issue.id;
  const other = show(onRef, issue.repo);
  const on = other.id;
  if (on === slug) throw new Refusal("An issue can't wait on itself.", 4);
  if (other.state === "closed" && !landed(other)) throw new Refusal(`${on} was closed without landing: ${slug} would wait forever.`, 4);
  const waitsOn = (from, seen = new Set()) => {
    if (seen.has(from)) return false;
    seen.add(from);
    const i = read(from);
    return (i?.blocked_by ?? []).some((d) => d === slug || waitsOn(d, seen));
  };
  if (waitsOn(on)) throw new Refusal(`${on} already waits on ${slug}: that would be a cycle.`, 4);
  return save({ ...issue, blocked_by: [...new Set([...(issue.blocked_by ?? []), on])] });
}
export const block = atomic(block_);

function unblock_(ref, onRef) {
  const issue = show(ref);
  const on = parseIssue(onRef) ? onRef : issueId(issue.repo, onRef);
  return save({ ...issue, blocked_by: (issue.blocked_by ?? []).filter((d) => d !== on && d !== onRef) });
}
export const unblock = atomic(unblock_);

// Open issues' order among those of its repo with the same priority: top, up or down one; new ones go last.
function move_(ref, where) {
  const issue = show(ref);
  const slug = issue.id;
  if (issue.state !== "open") throw new Refusal("Only open issues are ordered.", 4);
  const open = list().filter((i) => i.repo === issue.repo && i.state === "open" && i.priority === issue.priority);
  const at = open.findIndex((i) => i.id === slug);
  const to = where === "top" ? 0 : where === "up" ? Math.max(0, at - 1) : where === "down" ? Math.min(open.length - 1, at + 1) : null;
  if (to === null) throw new Refusal("Move it top, up or down.", 2);
  const order = open.map((i) => i.id);
  order.splice(at, 1);
  order.splice(to, 0, slug);
  order.forEach((s, n) => {
    const i = read(s);
    if ((i.order ?? null) !== n) save({ ...i, order: n });
  });
  return show(slug);
}
export const move = atomic(move_);

// Issues on this hub waiting on this one that it was the last thing they waited on: ready now it has landed.
export function readied(id) {
  return list().filter((i) => (i.blocked_by ?? []).includes(id) && i.blocked.length === 0).map((i) => i.id);
}
