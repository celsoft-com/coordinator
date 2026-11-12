// Issues: the hub's own tracker, the record of each piece of work. An issue is
// its track (its slug is the track's name, unique on its hub) and spans repos:
// each repo on it is a slot, repo@track, with its own status: not started,
// working (its worktree is there), or landed. The issue is open until a slot
// starts, held while its slots work or wait on each other, and closed once every slot has landed (or
// by hand). Each is a folder in the hub's issues/<slug>/: issue.json (title,
// repos, each slot's record, links, times, how it closed) and body.md (what it's
// about). Read and written only by coord on the hub, for agents and the mod
// alike. Run by Node, never loaded by the mod.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { TRACK, parseSlot } from "./shared.js";
import { Refusal } from "./land.js";

export const HUB = join(homedir(), ".local/state/coordinator/hub");
const ROOT = join(HUB, "issues");
const WORKTREES = join(homedir(), ".herdr/worktrees");
const REPO = /^[A-Za-z0-9._-]+$/;

function hub() {
  if (!existsSync(HUB)) throw new Refusal("This machine isn't a hub; issues live on a hub, switched on in Coordinator's Settings.", 6);
}

function slugOk(slug) {
  if (!TRACK.test(slug ?? "")) throw new Refusal("An issue's slug is its track's name: letters, digits, dot, dash and underscore.", 2);
}

const folder = (slug) => join(ROOT, slug);
const now = () => new Date().toISOString();

// Every herdr-core client sees terminals' labels live: a change bumps one on this machine's server
// terminal (named coordinator), so the app reads issues again at once. No server running, no push.
export const CHANGED = "coord.issues";
function announce() {
  const hc = [...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local/bin")].map((d) => join(d, "hc")).find(existsSync) ?? "hc";
  try {
    execFileSync(hc, ["label", "coordinator", `${CHANGED}=${Date.now()}`], { stdio: "ignore" });
  } catch {}
}

const started = (repo, slug) => existsSync(join(WORKTREES, repo, slug));

// The issue as it stands: each repo's slot with its status, and the state they give it.
function view(slug, meta, body) {
  const record = meta.slots ?? {};
  const slots = (meta.repos ?? []).map((repo) => {
    const r = record[repo] ?? {};
    const status = r.landed ? "landed" : started(repo, slug) ? "working" : "not started";
    return { repo, slot: `${repo}@${slug}`, status, ...(r.landed ? { landed: r.landed } : {}), ...(r.stage ? { stage: r.stage } : {}) };
  });
  // Held from its first slot's start until it closes; open while none has started.
  const state = meta.state === "closed" ? "closed" : slots.some((s) => s.status !== "not started") ? "held" : "open";
  return { slug, title: meta.title, repos: meta.repos ?? [], links: meta.links ?? [], created: meta.created, updated: meta.updated, closed: meta.closed ?? null, ...meta, state, slots, record, body };
}

function read(slug) {
  try {
    const meta = JSON.parse(readFileSync(join(folder(slug), "issue.json"), "utf8"));
    let body = "";
    try {
      body = readFileSync(join(folder(slug), "body.md"), "utf8");
    } catch {}
    return view(slug, meta, body);
  } catch {
    return null;
  }
}

// Saves what's kept (never the state worked out from the slots), then announces the change.
function save(issue) {
  const { slug, body, slots, state, ...meta } = issue;
  const record = Object.fromEntries((issue.repos ?? []).filter((r) => issue.record?.[r]).map((r) => [r, issue.record[r]]));
  delete meta.record;
  mkdirSync(folder(slug), { recursive: true });
  writeFileSync(join(folder(slug), "issue.json"), `${JSON.stringify({ ...meta, state: state === "closed" ? "closed" : "open", slots: record, updated: now() }, null, 2)}\n`);
  writeFileSync(join(folder(slug), "body.md"), body ?? "");
  announce();
  return read(slug);
}

// Each slot's kept record (landed, stage, later properties and badges), by repo.
const recordOf = (issue) => ({ ...(issue.record ?? {}) });

function repos(list) {
  const out = [...new Set((list ?? []).map((r) => r.trim()).filter(Boolean))];
  const bad = out.find((r) => !REPO.test(r));
  if (bad) throw new Refusal(`${bad} isn't a repo name (the folder under repos/<org>/).`, 2);
  return out;
}

// Open and held issues (all: closed ones too), held first, then newest.
export function list({ all = false } = {}) {
  hub();
  if (!existsSync(ROOT)) return [];
  const rank = { held: 0, open: 1, closed: 2 };
  return readdirSync(ROOT)
    .map(read)
    .filter((i) => i && (all || i.state !== "closed"))
    .sort((a, b) => rank[a.state] - rank[b.state] || (b.updated ?? "").localeCompare(a.updated ?? ""));
}

export function show(slug) {
  hub();
  slugOk(slug);
  const issue = read(slug);
  if (!issue) throw new Refusal(`No issue ${slug}. \`coord issue ls\` lists them.`, 3);
  return issue;
}

export function create({ slug, title, body = "", repos: names = [] }) {
  hub();
  slugOk(slug);
  if (!title?.trim()) throw new Refusal("An issue needs a title.", 2);
  if (read(slug)) throw new Refusal(`There's an issue ${slug} already.`, 4);
  return save({ slug, title: title.trim(), repos: repos(names), links: [], created: now(), body, state: "open", record: {} });
}

// Changes what's given: title, body, repos (the whole list; a slot already working or landed stays on it).
export function update(slug, change) {
  const issue = show(slug);
  if (change.title !== undefined && !change.title.trim()) throw new Refusal("An issue needs a title.", 2);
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
    repos: names,
    record: recordOf(issue),
  });
}

// Closed by hand (or, with how "landed", once every slot has landed).
export function close(slug, { how = "closed", note = null } = {}) {
  const issue = show(slug);
  if (issue.state === "closed") return issue;
  return save({ ...issue, state: "closed", closed: { at: now(), how, note }, record: recordOf(issue) });
}

export function reopen(slug) {
  const issue = show(slug);
  if (issue.state !== "closed") return issue;
  return save({ ...issue, state: "open", closed: null, record: recordOf(issue) });
}

// A slot's work landed (note: its commit or PR): recorded on its issue, which closes once every slot has.
// Nothing when the track has no issue on this hub. Says the issue's state after.
export function landed(slotName, note) {
  const slot = parseSlot(slotName);
  if (!slot || !existsSync(HUB)) return null;
  const issue = read(slot.track);
  if (!issue || !issue.repos.includes(slot.repo) || issue.state === "closed") return null;
  const record = recordOf(issue);
  record[slot.repo] = { ...(record[slot.repo] ?? {}), landed: { at: now(), note } };
  const next = save({ ...issue, record });
  if (next.slots.every((s) => s.status === "landed")) return close(slot.track, { how: "landed", note: next.slots.map((s) => `${s.repo}: ${s.landed.note ?? "landed"}`).join("; ") });
  return next;
}

// A slot's stage, as its agent names it (with what it's doing), kept on its track's issue so it outlives the agent.
// Nothing when the track has no issue on this hub or the repo isn't on it.
export function setStage(slotName, stage) {
  const slot = parseSlot(slotName);
  if (!slot || !existsSync(HUB)) return null;
  const issue = read(slot.track);
  if (!issue || !issue.repos.includes(slot.repo)) return null;
  const record = recordOf(issue);
  record[slot.repo] = { ...(record[slot.repo] ?? {}), stage: { ...stage, at: now() } };
  return save({ ...issue, record });
}
