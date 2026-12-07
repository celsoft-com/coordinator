// Issues: the hub's own tracker, the record of each piece of work, named by its slug (unique on its hub). An issue
// spans repos and is taken on by a group (groups.js): each of its repos is that group's slot, repo@group, with its own
// status on it: not started, working, stopped, or landed for it, read from its slot record (records.js). The issue
// is open until a slot starts on it, held while its slots work or wait on each other, and closed once each slot has
// landed for it (or by hand). Kept in the hub's State (changed only by Events on its log). Read and written only by
// coord on the hub, for agents and the mod alike. Run by Node, never loaded by the mod.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { slugError, titleError, priorityError, PRIORITY, slotName, DEFAULT_GROUP } from "../shared/shared.js";
import { Refusal } from "./refusal.js";
import { readSlot, writeSlot, announce } from "./records.js";
import { hubLog } from "./hub-log.js";
import { issueOf, issuesOf, groupNameOf } from "../shared/derive.js";
import * as groups from "./groups.js";

export const HUB = join(homedir(), ".local/state/coordinator/hub");
// Where coord keeps its state on a machine, and the hub's server's socket there.
export const STATE = join(homedir(), ".local/state/coordinator");
export const SOCKET = join(STATE, "coord.sock");
const REPO = /^[A-Za-z0-9._-]+$/;
export const TYPES = ["bug", "feature", "task", "chore"];

function hub() {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub; issues live on a hub, switched on in Coordinator's Settings.", 6);
}

function slugOk(slug) {
  if (!/^[A-Za-z0-9._-]+$/.test(slug ?? "")) throw new Refusal(slugError(slug ?? "") ?? `${slug} isn't an issue's name.`, 2);
}

const now = () => new Date().toISOString();


// The issue as the hub's State keeps it, viewed; null when there's none.
const read = (slug) => issueOf(hubLog().state(), slug);

// An issue's change, read and saved with no other process's change between: the work runs holding the log's lock.
const atomic = (work) => (...args) => hubLog().locked(() => work(...args));

// Saves what's kept (never the state worked out from the slots), then announces the change. Only closing and
// reopening change whether it's closed: any other save keeps what State has as it saves, so an edit made while
// its last slot lands never reopens it.
function save(issue, { changesState = false } = {}) {
  const { slug, body, slots, state, record, blocked, lead, ...meta } = issue;
  let kept = { state: state === "closed" ? "closed" : "open", closed: meta.closed ?? null };
  const was = hubLog().state().issues?.[slug];
  if (!changesState && was) kept = { state: was.state === "closed" ? "closed" : "open", closed: was.closed ?? null };
  hubLog().append({ type: "issue.saved", slug, issue: { ...meta, ...kept, updated: now(), body: body ?? "" } });
  announce();
  const saved = read(slug);
  return { ...saved, blocked: blockers(saved) };
}

function repos(list) {
  const out = [...new Set((list ?? []).map((r) => r.trim()).filter(Boolean))];
  const bad = out.find((r) => !REPO.test(r));
  if (bad) throw new Refusal(`${bad} isn't a repo name (the folder under repos/<org>/).`, 2);
  return out;
}

// Open and held issues (all: closed ones too), held first, then newest.
export function list({ all = false } = {}) {
  hub();
  return issuesOf(hubLog().state(), { all });
}

export function show(slug) {
  hub();
  slugOk(slug);
  const issue = read(slug);
  if (!issue) throw new Refusal(`No issue ${slug}. \`coord issue ls\` lists them.`, 3);
  return { ...issue, blocked: blockers(issue) };
}

function create_({ slug, title, body = "", repos: names = [], type = "task", priority = PRIORITY }) {
  hub();
  const wrong = slugError(slug) ?? titleError(title) ?? (TYPES.includes(type) ? null : `A type is ${TYPES.join(", ")}.`) ?? priorityError(priority);
  if (wrong) throw new Refusal(wrong, 2);
  if (read(slug)) throw new Refusal(`There's an issue ${slug} already.`, 4);
  return save({ slug, title: title.trim(), type, priority, repos: repos(names), links: [], created: now(), body, state: "open" });
}
export const create = atomic(create_);

// Changes what's given: title, body, type, priority (a new one goes last among its open issues), repos (the whole
// list; a slot already working or landed stays on it).
function update_(slug, change) {
  const issue = show(slug);
  const wrong = (change.title !== undefined ? titleError(change.title) : null) ?? (change.type !== undefined && !TYPES.includes(change.type) ? `A type is ${TYPES.join(", ")}.` : null) ?? (change.priority !== undefined ? priorityError(change.priority) : null);
  if (wrong) throw new Refusal(wrong, 2);
  let names = issue.repos;
  if (change.repos !== undefined) {
    names = repos(change.repos);
    const kept = issue.slots.filter((s) => s.status !== "not started" && !names.includes(s.repo)).map((s) => s.repo);
    if (kept.length) throw new Refusal(`${kept.map((r) => slotName(r, issue.group)).join(", ")} ${kept.length > 1 ? "have" : "has"} started or landed on it, so ${kept.length > 1 ? "they stay" : "it stays"} on the issue.`, 4);
  }
  // A repo new to an issue its group took on comes into the group too.
  if (issue.group) for (const repo of names.filter((r) => !issue.repos.includes(r))) groups.addRepo(issue.group, repo, { branch: slug });
  return save({
    ...issue,
    ...(change.title !== undefined ? { title: change.title.trim() } : {}),
    ...(change.body !== undefined ? { body: change.body } : {}),
    ...(change.type !== undefined ? { type: change.type } : {}),
    ...(change.priority !== undefined && change.priority !== issue.priority ? { priority: change.priority, order: null } : {}),
    repos: names
  });
}
export const update = atomic(update_);

// Closed by hand (or, with how "landed", once every slot has landed).
function close_(slug, { how = "closed", note = null } = {}) {
  const issue = show(slug);
  if (issue.state === "closed") return issue;
  return save({ ...issue, state: "closed", closed: { at: now(), how, note } }, { changesState: true });
}
export const close = atomic(close_);

function reopen_(slug) {
  const issue = show(slug);
  if (issue.state !== "closed") return issue;
  return save({ ...issue, state: "open", closed: null }, { changesState: true });
}
export const reopen = atomic(reopen_);

// After a slot's landing (recorded on its slot record, for the issue it works on): that issue closes once each of its
// slots has landed for it. Nothing when the slot works on no open issue of its group. Says the issue as it stands after.
function settleLanding_(slot, slug = readSlot(slot).issue) {
  if (!slug || !existsSync(HUB)) return null;
  const issue = read(slug);
  if (!issue || !issue.slots.some((s) => s.slot === slot) || issue.state === "closed") return null;
  if (issue.slots.every((s) => s.status === "landed")) return close(slug, { how: "landed", note: issue.slots.map((s) => `${s.repo}: ${s.landed.note ?? "landed"}`).join("; ") });
  return issue;
}
export const settleLanding = atomic(settleLanding_);

// Every issue's name on this hub.
export const takenNames = () => new Set(Object.keys(hubLog().state().issues ?? {}));

// The issue taken on by the group `ref` names, by its id or its name (made, named so, when none does; none, or the
// default group: a loose group of its own, named for it, in the default group): its repos put in the group (a new slot's
// branch the issue's name, or `branch`), each slot's issue this one as it starts (start). Refused once the issue has
// started under another group.
function takeOn_(slug, ref = null, { branch = null } = {}) {
  const issue = show(slug);
  const named = ref ? groups.idOf(ref) : DEFAULT_GROUP;
  // Into the default group: a loose group of the issue's own (the one it's in already, when that's loose).
  const loose = named === DEFAULT_GROUP;
  const id = loose && hubLog().state().groups?.[issue.group]?.loose ? issue.group : named;
  if (issue.group && issue.group !== id && issue.slots.some((s) => s.status !== "not started"))
    throw new Refusal(`${slug} has started in the group ${groupNameOf(hubLog().state(), issue.group)}: it stays there.`, 4);
  const g = id && id !== DEFAULT_GROUP ? groups.show(id) : groups.create({ name: loose ? slug : ref, loose });
  for (const repo of issue.repos) if (!g.repos.includes(repo)) groups.addRepo(g.id, repo, { branch: branch || slug });
  if (issue.group !== g.id) save({ ...issue, group: g.id });
  return show(slug);
}
export const takeOn = atomic(takeOn_);

// The slot's issue: the one it works on now, set as it starts on one.
export function workOn(slot, slug) {
  if (readSlot(slot).issue !== slug) writeSlot(slot, { issue: slug });
}

// When work on the issue last landed (its slots' landings), or null.
export function landedAt(issue) {
  const times = issue.slots.map((s) => s.landed?.at).filter(Boolean).sort();
  return times.at(-1) ?? null;
}

// The issue's plans, replaced (docs.js keeps their rules).
function setPlans_(slug, plans) {
  return save({ ...show(slug), plans });
}
export const setPlans = atomic(setPlans_);

// Gated (its agents ask before building and before landing) or free.
export const LEASHES = ["gated", "free"];
function setLeash_(slug, leash) {
  if (!LEASHES.includes(leash)) throw new Refusal(`A leash is ${LEASHES.join(" or ")}.`, 2);
  return save({ ...show(slug), leash });
}
export const setLeash = atomic(setLeash_);

// What a slot's agent starting afresh is given to do: its repo's part of the issue it works on, with what the issue
// is about (left out when it's the user's first task, given apart); "" when it works on none of its repo's.
export function workBrief(slug, repo, task = "") {
  const issue = read(slug);
  if (!issue || !(issue.repos ?? []).includes(repo)) return "";
  const body = (issue.body ?? "").trim();
  return [`Work on ${repo}'s part of the issue ${slug}: ${issue.title}.`, body && body !== task.trim() ? body : ""].filter(Boolean).join("\n\n");
}

// Links to an issue's work elsewhere (its ticket, a page): one per URL, oldest first.
function link_(slug, { label, url, by, remove = false }) {
  const issue = show(slug);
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
// the issue and the comment as it was before (`was`, null for a new one).
function comment_(slug, { text, by, at, remove = false }) {
  const issue = show(slug);
  const comments = issue.comments ?? [];
  if (!remove && !text?.trim()) throw new Refusal("Say something.", 2);
  if (at === undefined) {
    let made = Date.now();
    while (comments.some((c) => c.at === new Date(made).toISOString())) made++;
    return { issue: save({ ...issue, comments: [...comments, { by, at: new Date(made).toISOString(), text: text.trim() }] }), was: null };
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

const landed = (i) => i?.state === "closed" && i.closed?.how === "landed";

// What an issue waits on: its dependencies not landed yet.
export function blockers(issue) {
  return (issue.blocked_by ?? []).filter((d) => !landed(read(d)));
}

// The issue depends on another on this hub, refused when that would never be met or would make a cycle.
function block_(slug, on) {
  const issue = show(slug);
  const other = show(on);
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

function unblock_(slug, on) {
  const issue = show(slug);
  return save({ ...issue, blocked_by: (issue.blocked_by ?? []).filter((d) => d !== on) });
}
export const unblock = atomic(unblock_);

// Open issues' order among those of the same priority: top, up or down one; new ones go last.
function move_(slug, where) {
  const issue = show(slug);
  if (issue.state !== "open") throw new Refusal("Only open issues are ordered.", 4);
  const open = list().filter((i) => i.state === "open" && i.priority === issue.priority);
  const at = open.findIndex((i) => i.slug === slug);
  const to = where === "top" ? 0 : where === "up" ? Math.max(0, at - 1) : where === "down" ? Math.min(open.length - 1, at + 1) : null;
  if (to === null) throw new Refusal("Move it top, up or down.", 2);
  const order = open.map((i) => i.slug);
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
export function readied(slug) {
  return list().filter((i) => (i.blocked_by ?? []).includes(slug) && i.blocked.length === 0).map((i) => i.slug);
}
