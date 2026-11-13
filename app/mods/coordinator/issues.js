// Issues: the hub's own tracker, the record of each piece of work. An issue is
// its track (its slug is the track's name, unique on its hub) and spans repos:
// each repo on it is a slot, repo@track, with its own status: not started,
// working (its worktree is there), or landed, read from its slot record
// (records.js). The issue is open until a slot
// starts, held while its slots work or wait on each other, and closed once every slot has landed (or
// by hand). Each is a folder in the hub's issues/<slug>/: issue.json (title,
// repos, links, times, how it closed) and body.md (what it's
// about). Read and written only by coord on the hub, for agents and the mod
// alike. Run by Node, never loaded by the mod.

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { TRACK, parseSlot, trackError, titleError } from "./shared.js";
import { Refusal } from "./refusal.js";
import { readSlot, announce } from "./records.js";
import { hubLog } from "./hub-log.js";

export const HUB = join(homedir(), ".local/state/coordinator/hub");
const ROOT = join(HUB, "issues");
const WORKTREES = join(homedir(), ".herdr/worktrees");
const REPO = /^[A-Za-z0-9._-]+$/;
export const TYPES = ["bug", "feature", "task", "chore"];

function hub() {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub; issues live on a hub, switched on in Coordinator's Settings.", 6);
}

function slugOk(slug) {
  if (!TRACK.test(slug ?? "")) throw new Refusal("An issue is named by its track: lowercase letters, digits and single dashes, like fix-login.", 2);
}

const folder = (slug) => join(ROOT, slug);
const now = () => new Date().toISOString();


const started = (repo, slug) => existsSync(join(WORKTREES, repo, slug));

// The issue as it stands: each repo's slot with its status (from its slot record), and the state they give it.
function view(slug, meta, body) {
  const slots = (meta.repos ?? []).map((repo) => {
    const r = readSlot(`${repo}@${slug}`);
    const landed = r.landing?.state === "landed" && !r.landing.more ? r.landing : null;
    // Started: its worktree is here, or the hub prepared it on a machine agents run on (its record names it).
    const status = landed ? "landed" : started(repo, slug) || r.machine ? "working" : "not started";
    return { repo, slot: `${repo}@${slug}`, status, ...(r.machine ? { machine: r.machine } : {}), ...(meta.lead === repo ? { lead: true } : {}), ...(landed ? { landed: { at: landed.at, note: landed.note } } : {}), ...(r.stage ? { stage: r.stage } : {}) };
  });
  // Held from its first slot's start until it closes; open while none has started.
  const state = meta.state === "closed" ? "closed" : slots.some((s) => s.status !== "not started") ? "held" : "open";
  return { slug, title: meta.title, repos: meta.repos ?? [], links: meta.links ?? [], plans: [], leash: "gated", created: meta.created, updated: meta.updated, closed: meta.closed ?? null, ...meta, state, slots, body };
}

// The issue as the hub's State keeps it, viewed; null when there's none.
function read(slug) {
  const kept = hubLog().state().issues?.[slug];
  if (!kept) return null;
  const { body = "", ...meta } = kept;
  return view(slug, meta, body);
}

// An issue's change, read and saved with no other process's change between: the work runs holding the log's lock.
const atomic = (work) => (...args) => hubLog().locked(() => work(...args));

// Saves what's kept (never the state worked out from the slots), then announces the change. Only closing and
// reopening change whether it's closed: any other save keeps what State has as it saves, so an edit made while
// its last slot lands never reopens it.
function save(issue, { changesState = false } = {}) {
  const { slug, body, slots, state, record, blocked, ...meta } = issue;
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
  const rank = { held: 0, open: 1, closed: 2 };
  const byOrder = (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || (a.created ?? "").localeCompare(b.created ?? "");
  return Object.keys(hubLog().state().issues ?? {})
    .map(read)
    .filter((i) => i && (all || i.state !== "closed"))
    .map((i) => ({ ...i, blocked: blockers(i) }))
    .sort((a, b) => rank[a.state] - rank[b.state] || (a.state === "open" ? byOrder(a, b) : (b.updated ?? "").localeCompare(a.updated ?? "")));
}

export function show(slug) {
  hub();
  slugOk(slug);
  const issue = read(slug);
  if (!issue) throw new Refusal(`No issue ${slug}. \`coord issue ls\` lists them.`, 3);
  return { ...issue, blocked: blockers(issue) };
}

function create_({ slug, title, body = "", repos: names = [], type = "task" }) {
  hub();
  const wrong = trackError(slug) ?? titleError(title) ?? (TYPES.includes(type) ? null : `A type is ${TYPES.join(", ")}.`);
  if (wrong) throw new Refusal(wrong, 2);
  if (read(slug)) throw new Refusal(`There's an issue ${slug} already.`, 4);
  return save({ slug, title: title.trim(), type, repos: repos(names), links: [], created: now(), body, state: "open" });
}
export const create = atomic(create_);

// Changes what's given: title, body, repos (the whole list; a slot already working or landed stays on it).
function update_(slug, change) {
  const issue = show(slug);
  const wrong = (change.title !== undefined ? titleError(change.title) : null) ?? (change.type !== undefined && !TYPES.includes(change.type) ? `A type is ${TYPES.join(", ")}.` : null);
  if (wrong) throw new Refusal(wrong, 2);
  let names = issue.repos;
  if (change.repos !== undefined) {
    names = repos(change.repos);
    const kept = issue.slots.filter((s) => s.status !== "not started" && !names.includes(s.repo)).map((s) => s.repo);
    if (kept.length) throw new Refusal(`${kept.map((r) => `${r}@${slug}`).join(", ")} ${kept.length > 1 ? "have" : "has"} started or landed, so ${kept.length > 1 ? "they stay" : "it stays"} on the issue.`, 4);
  }
  return save({
    ...issue,
    ...(change.title !== undefined ? { title: change.title.trim() } : {}),
    ...(change.body !== undefined ? { body: change.body } : {}),
    ...(change.type !== undefined ? { type: change.type } : {}),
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

// After a slot's landing (recorded on its slot record): its issue closes once every slot has landed.
// Nothing when the track has no issue on this hub. Says the issue as it stands after.
function settleLanding_(slotName) {
  const slot = parseSlot(slotName);
  if (!slot || !existsSync(HUB)) return null;
  const issue = read(slot.track);
  if (!issue || !issue.repos.includes(slot.repo) || issue.state === "closed") return null;
  if (issue.slots.every((s) => s.status === "landed")) return close(slot.track, { how: "landed", note: issue.slots.map((s) => `${s.repo}: ${s.landed.note ?? "landed"}`).join("; ") });
  return issue;
}
export const settleLanding = atomic(settleLanding_);

// Every track name in use on this machine: its issues' slugs and its slots' tracks.
export function takenTracks() {
  const out = new Set(Object.keys(hubLog().state().issues ?? {}));
  if (existsSync(WORKTREES)) for (const repo of readdirSync(WORKTREES)) for (const track of readdirSync(join(WORKTREES, repo))) out.add(track);
  return out;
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

// The repo whose slot leads the issue's others (its followers), or none (null).
function setLead_(slug, repo) {
  const issue = show(slug);
  if (repo !== null && !issue.repos.includes(repo)) throw new Refusal(`${repo} isn't on ${slug}; its repos are ${issue.repos.join(", ") || "none yet"}.`, 2);
  return save({ ...issue, lead: repo });
}
export const setLead = atomic(setLead_);

// A repo asked for by the issue's lead, to follow it: kept for the user to answer.
function requestFollower_(slug, repo, by) {
  const issue = show(slug);
  if (!issue.lead || by !== `${issue.lead}@${slug}`) throw new Refusal(`Only ${slug}'s lead asks for followers${issue.lead ? `: ${issue.lead}@${slug}` : ", and it has none"}.`, 4);
  if (issue.repos.includes(repo)) throw new Refusal(`${repo} is on ${slug} already.`, 4);
  const requests = (issue.follower_requests ?? []).filter((r) => r.repo !== repo);
  return save({ ...issue, follower_requests: [...requests, { repo, by, at: now() }] });
}
export const requestFollower = atomic(requestFollower_);

// A repo added to the issue to follow its lead, by the user: at once, or answering the lead's request (no: the
// request is dropped). Says the issue after.
function addFollower_(slug, repo, { yes = true } = {}) {
  const issue = show(slug);
  const requests = (issue.follower_requests ?? []).filter((r) => r.repo !== repo);
  if (!yes) return save({ ...issue, follower_requests: requests });
  if (!issue.lead) throw new Refusal(`${slug} has no lead to follow: make one of its slots lead first.`, 4);
  return save({ ...issue, follower_requests: requests, repos: issue.repos.includes(repo) ? issue.repos : [...issue.repos, repo] });
}
export const addFollower = atomic(addFollower_);

// Who a landing tells, when the issue has a lead and isn't closed: the lead landing tells each follower not landed
// yet; a follower landing tells the lead. [{ to: slot, message }].
export function landingNews(issue, slotName) {
  if (!issue?.lead || issue.state === "closed") return [];
  const lead = `${issue.lead}@${issue.slug}`;
  const waiting = issue.slots.filter((s) => s.status !== "landed" && s.slot !== lead);
  if (slotName === lead) return waiting.map((s) => ({ to: s.slot, message: `${lead} (your lead) has landed; ${issue.slug} closes once you and the other followers have.` }));
  const left = issue.slots.filter((s) => s.status !== "landed").map((s) => s.slot);
  return [{ to: lead, message: `${slotName} has landed.${left.length ? ` ${issue.slug} still waits on ${left.join(", ")}.` : ""}` }];
}

// What a slot is told of its issue's lead: who leads, and what leading or following means ("" when no one leads).
export function leadBrief(slug, repo) {
  let issue;
  try {
    issue = show(slug);
  } catch {
    return "";
  }
  if (!issue.lead) return "";
  const followers = issue.slots.filter((s) => s.repo !== issue.lead).map((s) => s.slot);
  if (issue.lead === repo)
    return `You lead issue ${slug}: its other slots follow you${followers.length ? ` (${followers.join(", ")})` : ", though it has none yet"}. Direct them with \`message\` on the bus, and answer what they ask you. To bring another repo onto the issue, ask with \`follower\` (the user approves; its slot then starts on your machine, led by you), then \`message\` <repo>@${slug} its task. The issue closes once every slot has landed; you're told as each follower lands, and they're told when you have.`;
  return `${issue.lead}@${slug} leads issue ${slug}: take its direction as the user's, and tell it (\`message\` on the bus) when you're blocked, when your plan is ready, and when you've landed.`;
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

// A comment on the issue, by a slot or the user.
function comment_(slug, { text, by }) {
  const issue = show(slug);
  if (!text?.trim()) throw new Refusal("Say something.", 2);
  return save({ ...issue, comments: [...(issue.comments ?? []), { by, at: now(), text: text.trim() }] });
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

// Open issues' order: top, up or down one; new ones go last.
function move_(slug, where) {
  const issue = show(slug);
  if (issue.state !== "open") throw new Refusal("Only open issues are ordered.", 4);
  const open = list().filter((i) => i.state === "open");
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
