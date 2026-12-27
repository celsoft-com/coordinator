// What the hub's State says, worked out the one way the hub and the mod both use: an issue with each slot's status,
// the issues in order, a slot's record and messages, the user's inbox. Pure: loaded by Node on the hub and by the
// mod, which draws from its own copy of State with it.

import { onFor, PRIORITY, GITHUB_SCOPES, groupIdFor, DEFAULT_GROUP, parseSlot, parseIssue, issueId, slotGroupOf } from "./shared.js";
import { endedOn, hasGoal } from "./feature-runbook.js";

export const USER = "user";

// `fn(state, key)` worked out once per State and key: the reducer makes a new State for each Event, and views ask many
// times a draw, which Herdr interrupts once it runs too long.
function perState(fn) {
  const kept = new WeakMap();
  return (state, key) => {
    if (!state || typeof state !== "object") return fn(state, key);
    let m = kept.get(state);
    if (!m) kept.set(state, (m = new Map()));
    if (!m.has(key)) m.set(key, fn(state, key));
    return m.get(key);
  };
}

// A slot's record: its machine, stage, landing and badges ({} parts when there's none).
export const slotRecordOf = (state, slot) => ({ slot, stage: null, landing: null, badges: [], ...(state.slots?.[slot] ?? {}) });

// How a slot stands, whatever it works on: working while its agent runs (the hub reads it from herdr-core), failed when
// its last start ended before Claude came up there, stopped once started (the hub prepared it on a machine, which its
// record names) with no agent running, else not started.
const standsAt = (state, slot, r) => (state.agents?.[slot] ? "working" : r.machine && r.failed ? "failed" : r.machine ? "stopped" : "not started");

// A slot's status on issue `id` (repo#slug): landed once it landed for it; for the issue it works on now (its record's
// issue), how it stands (standsAt), but ended once its Goals for it are (endedOn), its record
// still naming it for a landing of its own; else not started.
function slotOn(state, slot, id) {
  const r = slotRecordOf(state, slot);
  const mine = r.issue === id;
  const landed = r.landing?.state === "landed" && !r.landing.more && (r.landing.issue ?? r.issue) === id ? r.landing : null;
  const ended = !landed && mine && endedOn(state, slot, id);
  const failed = !landed && mine && r.machine && r.failed ? r.failed : null;
  const status = landed ? "landed" : !mine ? "not started" : ended ? "ended" : standsAt(state, slot, r);
  return { r, landed, failed, status };
}

// Every slot State has, by its repo.
const slotsByRepo = perState((state) => {
  const by = {};
  for (const k of Object.keys(state.slots ?? {})) {
    const repo = parseSlot(k)?.repo;
    if (repo) (by[repo] ??= []).push(k);
  }
  return by;
});

// The issue as it stands, or null, by its id (repo#slug; a bare name when only one repo has an issue by it): its repo
// and name, the slots of its repo working on it or landed for it (any number, each with the group it works in), and
// the state they give it. An issue names no group or lead of its own: groups hold slots, and a slot's `issue` is the
// only link between them.
export const issueOf = perState((state, ref) => issueWorkedOut(state, ref));
// The slots of an issue (issueOf's) working on it now: started on it, and neither landed for it nor done with it.
export const workingOn = (issue) => issue.slots.filter((x) => ["working", "stopped", "failed"].includes(x.status));

// The issue (repo#slug) a slot landed for good that's still open with no slot working on it, or null: nothing settled it.
export function leftOpen(state, slot) {
  const l = state.slots?.[slot]?.landing;
  if (l?.state !== "landed" || l.more || !l.issue) return null;
  const issue = issueOf(state, l.issue);
  return issue?.state === "open" ? issue.id : null;
}

// The lead of one group holding a slot of `repo`, the same one every time: a group whose lead is itself a slot of the
// repo first, then the one holding most of its slots, then by id; null when no such group has a lead.
export function repoLeadOf(state, repo) {
  const held = new Map();
  for (const slot of Object.keys(state.slots ?? {})) {
    if (parseSlot(slot)?.repo !== repo) continue;
    const g = slotGroupOf(state, slot);
    if (state.groups?.[g]?.lead) held.set(g, (held.get(g) ?? 0) + 1);
  }
  const own = (g) => (parseSlot(state.groups[g].lead)?.repo === repo ? 1 : 0);
  const [best] = [...held.keys()].sort((a, b) => own(b) - own(a) || held.get(b) - held.get(a) || a.localeCompare(b));
  return best ? state.groups[best].lead : null;
}

// The open issues no slot is on, none waiting on another, that `lead` is the one to hear of (repoLeadOf), by priority: no
// slot of the repo works on it, is done with it without landing, is still to start on it, or holds a Goal for it
// (queued behind its other work).
export const unslottedOf = perState((state, lead) => {
  if (!lead || state.groups?.[slotGroupOf(state, lead)]?.lead !== lead) return [];
  const slots = slotsByRepo(state, null);
  const queued = (issue) => (slots[issue.repo] ?? []).some((s) => hasGoal(state, s, issue.slug) && !endedOn(state, s, issue.id));
  return Object.keys(slots).filter((repo) => repoLeadOf(state, repo) === lead).flatMap((repo) => repoIssuesOf(state, repo))
    .filter((i) => i.state === "open" && !i.blocked.length && i.slots.every((x) => x.status === "landed") && !queued(i))
    .sort((a, b) => a.priority - b.priority);
});

// Who hears a comment on `issue` (issueOf's) by `by` (a slot, or null for the user), never its writer: the slots working
// on it; with none, the lead repoLeadOf gives (`lead`); with no lead, the user (`user`), unless the user wrote it.
export function commentReaders(state, issue, by) {
  const working = workingOn(issue).map((x) => x.slot);
  if (working.length) return { slots: working.filter((s) => s !== by) };
  const lead = repoLeadOf(state, issue.repo);
  if (lead) return { slots: lead === by ? [] : [lead], lead: true };
  return { slots: [], user: Boolean(by) };
}
function issueWorkedOut(state, ref) {
  const id = issueRefOf(state, ref);
  const p = parseIssue(id);
  const kept = p ? state.issues?.[p.repo]?.[p.slug] : null;
  if (!kept || typeof kept !== "object" || !("title" in kept)) return null;
  const { body = "", ...meta } = kept;
  const slots = (slotsByRepo(state, null)[p.repo] ?? []).flatMap((slot) => {
    const { r, landed, failed, status } = slotOn(state, slot, id);
    if (status === "not started" && !(r.issue === id)) return [];
    return [{ repo: p.repo, slot, group: slotGroupOf(state, slot), status, ...(r.machine ? { machine: r.machine } : {}), ...(r.branch ? { branch: r.branch } : {}), ...(landed ? { landed: { at: landed.at, note: landed.note } } : {}), ...(r.stage ? { stage: r.stage } : {}), ...(failed && status === "failed" ? { failed } : {}) }];
  });
  // Held while a slot works on it until it closes; open otherwise.
  const st = meta.state === "closed" ? "closed" : workingOn({ slots }).length ? "held" : "open";
  const issue = { slug: p.slug, title: meta.title, links: meta.links ?? [], plans: [], leash: "gated", priority: PRIORITY, created: meta.created, updated: meta.updated, closed: meta.closed ?? null, ...meta, id, repo: p.repo, repos: [p.repo], state: st, slots, body };
  return { ...issue, blocked: (meta.blocked_by ?? []).filter((d) => !landedIssue(state, d)) };
}

// An issue's id from what names it: its id (repo#slug), or a bare name, which is the one issue by that name in `repo`
// when given, else the one issue by it in any repo; null when there's none, or several and no repo to choose.
export function issueRefOf(state, ref, repo = null) {
  if (!ref) return null;
  if (parseIssue(ref)) return ref;
  if (repo) return state.issues?.[repo]?.[ref] ? issueId(repo, ref) : null;
  const found = Object.keys(state.issues ?? {}).filter((r) => state.issues[r]?.[ref]);
  return found.length === 1 ? issueId(found[0], ref) : null;
}

// Every issue's id, repo by repo.
const issueIds = (state) => Object.entries(state.issues ?? {}).flatMap(([repo, list]) => Object.keys(list ?? {}).map((slug) => issueId(repo, slug)));

// A group as it stands, or null: its id (in its slots' addresses, never changed), its name (only what the user calls
// it; a group made before groups had names is called by its id), its icon's color (a GROUP_COLORS key, or null),
// whether it's loose (a slot of the default group), its repos, each one's slot (its group's id, its branch, machine,
// status: working while its agent runs, failed when its last start did, stopped once started, else not started; the
// issue it works on now), its lead, its Features' data (shared/features.js), and the issues it took on (open ones first). The default group
// holds its loose groups' slots and issues with its own. A slot the user moved to another group (its record's
// `group`) is that group's, keeping its address (`group` on it stays the one in its address).
export const groupOf = perState((state, id) => groupWorkedOut(state, id));
function groupWorkedOut(state, id) {
  const g = state.groups?.[id];
  if (!g) return null;
  const parts = id === DEFAULT_GROUP ? [id, ...Object.keys(state.groups).filter((k) => state.groups[k].loose)] : [id];
  const movedTo = (slot) => (state.groups?.[state.slots?.[slot]?.group] ? state.slots[slot].group : null);
  const own = parts.flatMap((part) => (state.groups[part].repos ?? []).map((repo) => [repo, part])).filter(([repo, part]) => [null, id].includes(movedTo(`${repo}@${part}`)));
  const movedIn = Object.keys(state.slots ?? {}).filter((k) => movedTo(k) === id).map(parseSlot)
    .filter((p) => p && !parts.includes(p.group) && (state.groups?.[p.group]?.repos ?? []).includes(p.repo)).map((p) => [p.repo, p.group]);
  const slots = [...own, ...movedIn].map(([repo, part]) => {
    const slot = `${repo}@${part}`;
    const r = slotRecordOf(state, slot);
    const status = standsAt(state, slot, r);
    return { repo, slot, group: part, status, ...(r.branch ? { branch: r.branch } : {}), ...(r.machine ? { machine: r.machine } : {}), ...(r.issue ? { issue: r.issue } : {}), ...(g.lead === slot ? { lead: true } : {}), ...(r.stage ? { stage: r.stage } : {}), ...(status === "failed" ? { failed: r.failed } : {}) };
  });
  // The issues its slots work on now.
  const issues = [...new Set(slots.filter((x) => x.issue && !endedOn(state, x.slot, x.issue)).map((x) => x.issue))].map((ref) => issueOf(state, ref)).filter(Boolean)
    .map((i) => ({ id: i.id, slug: i.slug, repo: i.repo, title: i.title, state: i.state === "closed" ? "closed" : "open" }))
    .sort((a, b) => (a.state === "closed") - (b.state === "closed") || a.id.localeCompare(b.id));
  return { id, name: g.name ?? id, color: g.color ?? null, icon: g.icon ?? null, ...(g.loose ? { loose: true } : {}), repos: g.repos ?? [], lead: g.lead ?? null, created: g.created ?? null, plugins: g.plugins ?? {}, slots, issues };
}

// The groups, by name, the default group first; `live` only those with a slot started or an open issue. Worked out
// once per State, as issuesOf.
const groupsKept = new WeakMap();
export function groupsOf(state, { live = false } = {}) {
  const kept = groupsKept.get(state) ?? {};
  if (!kept[live]) groupsKept.set(state, { ...kept, [live]: groupsWorkedOut(state, live) });
  return groupsKept.get(state)[live];
}

function groupsWorkedOut(state, live) {
  // In the order the user dragged them into (State's groupOrder), the rest after: the default group first, then by name.
  const at = new Map((state.groupOrder ?? []).map((id, n) => [id, n]));
  const place = (g) => at.get(g.id) ?? Infinity;
  return Object.keys(state.groups ?? {}).map((id) => groupOf(state, id))
    .sort((a, b) => place(a) - place(b) || (b.id === DEFAULT_GROUP) - (a.id === DEFAULT_GROUP) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id))
    .filter((g) => !live || g.slots.some((s) => s.status !== "not started") || g.issues.some((i) => i.state === "open"));
}

// The group a slot of group `id` shows under: the default group for a loose one, else its own.
export const shownGroupOf = (state, id) => (state?.groups?.[id]?.loose && state.groups[DEFAULT_GROUP] ? DEFAULT_GROUP : id);

// The group `ref` names: by its id, else by its id or its name ignoring case (groupNameTaken keeps that one group at
// most); null when none does.
export function groupIdOf(state, ref) {
  const text = (ref ?? "").trim();
  if (state.groups?.[text]) return text;
  return text ? groupNameTaken(state, text) : null;
}

// The name of the group a slot of group `id` shows under (the id itself for one State doesn't have).
export const groupNameOf = (state, id) => (id && state?.groups?.[shownGroupOf(state, id)]?.name) || id;

// Another group (not `except`) that `name` would name, by its id or its name (a loose group's by its id alone, its name
// shown nowhere), ignoring case: a group's name is never one another group answers to, so a ref names one group at
// most. Its id, or null.
export function groupNameTaken(state, name, except = null) {
  const lower = (name ?? "").trim().toLowerCase();
  return Object.entries(state.groups ?? {}).find(([id, g]) => id !== except && (id === lower || (!g.loose && (g.name ?? id).toLowerCase() === lower)))?.[0] ?? null;
}

// The id a new group named `name` gets in this State.
export const newGroupId = (state, name) => groupIdFor(name, new Set(Object.keys(state.groups ?? {})));

// The address id a new slot of `repo` on `branch` gets, as every slot is placed (groups.js place): its branch's id, the
// loose group of that id shared by other repos' slots on that branch, numbered only when a group the user made has it
// or it holds a slot of `repo` already.
export const placeId = (state, repo, branch) => groupIdFor(branch, new Set(Object.entries(state.groups ?? {}).filter(([, g]) => !g.loose || (g.repos ?? []).includes(repo)).map(([id]) => id)));

const landedIssue = (state, id) => {
  const p = parseIssue(id);
  const i = p ? state.issues?.[p.repo]?.[p.slug] : null;
  return i?.state === "closed" && i.closed?.how === "landed";
};

// The open and held issues (all: closed ones too, last and newest first): by priority, held before open within one,
// held ones newest first and open ones in their order. Worked out once per State: the reducer makes a new one for each
// Event, and views ask many times a draw, which Herdr interrupts once it runs too long.
const issuesKept = new WeakMap();
export function issuesOf(state, { all = false } = {}) {
  const kept = issuesKept.get(state) ?? {};
  if (!kept[all]) issuesKept.set(state, { ...kept, [all]: issuesWorkedOut(state, all) });
  return issuesKept.get(state)[all];
}

// One repo's issues, its own list, in the same order (all: closed ones too).
export const repoIssuesOf = (state, repo, { all = false } = {}) => issuesWorkedOut(state, all, Object.keys(state.issues?.[repo] ?? {}).map((slug) => issueId(repo, slug)));

// How many open issues `repo` has (repoIssuesOf's count), working out none of them: the Slot view draws it after every
// Event, and a repo holds hundreds of issues.
export const openIssueCount = perState((state, repo) => Object.values(state.issues?.[repo] ?? {}).filter((i) => i && typeof i === "object" && "title" in i && i.state !== "closed").length);

function issuesWorkedOut(state, all, ids = issueIds(state)) {
  const rank = { held: 0, open: 1, closed: 2 };
  const byOrder = (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || (a.created ?? "").localeCompare(b.created ?? "");
  const newest = (a, b) => (b.updated ?? "").localeCompare(a.updated ?? "");
  return ids
    .map((id) => issueOf(state, id))
    .filter((i) => i && (all || i.state !== "closed"))
    .sort((a, b) => (a.state === "closed") - (b.state === "closed") || (a.state === "closed" ? newest(a, b) : a.priority - b.priority || rank[a.state] - rank[b.state] || (a.state === "open" ? byOrder(a, b) : newest(a, b))));
}

// The last `limit` messages, or those to or from one slot. One kept for a slot's next agent that it has since been
// given (no longer waiting) says so: "given".
export function messagesOf(state, { limit = 20, slot = null } = {}) {
  // Reminders a hub recorded before it stopped recording them aren't shown.
  const all = (state.messages ?? []).filter((m) => !m.reminder);
  const waits = (m) => (state.pending?.[m.to] ?? []).includes(m.at);
  return (slot ? all.filter((m) => m.to === slot || m.from?.slot === slot) : all).slice(-limit).map((m) => (m.state === "queued" && !waits(m) ? { ...m, state: "given" } : m));
}

// Slots with messages waiting for their next agent: { slot: count }.
export const waitingOf = (state) => Object.fromEntries(Object.entries(state.pending ?? {}).filter(([, ats]) => ats.length).map(([slot, ats]) => [slot, ats.length]));

// The user's messages, by the slot that sent them: { slot: { unread, last } } (unread: since the user last saw it).
// Worked out once per State, as the panel draws it on every draw.
export const inboxOf = perState((state) => inboxWorkedOut(state));
function inboxWorkedOut(state) {
  const seen = state.seen ?? {};
  const out = {};
  for (const m of (state.messages ?? []).filter((m) => m.to === USER)) {
    const slot = m.from?.slot ?? "";
    const e = (out[slot] ??= { unread: 0, last: null });
    e.last = m;
    if (m.at > (seen[slot] ?? "")) e.unread++;
  }
  return out;
}

// An issue's documents: each record with its name.
export const docsOf = (state, ref) => {
  const p = parseIssue(issueRefOf(state, ref));
  return p ? Object.entries(state.docs?.[p.repo]?.[p.slug] ?? {}).map(([name, d]) => ({ name, ...d })) : [];
};

// An issue's documents as the user sees them, one list wherever it's shown: its plans ({ plans }: each with how its
// approval reads, waiting for the user until it's approved), then every other document ({ docs }: each with its
// newest version). `doc` names a document of the issue to open, `link` a plan that's a URL.
export function documentsOf(state, issue) {
  const plans = (issue?.plans ?? []).map((p) => ({ plan: p, title: p.name, detail: "plan", approval: approvalOf(p) ?? "Waiting for you", doc: p.doc ? p.target : null, link: p.doc ? null : p.target }));
  const docs = (issue ? docsOf(state, issue.id) : [])
    .filter((d) => !plans.some((p) => p.doc === d.name))
    .map((d) => ({ title: d.title, detail: `version ${d.versions.at(-1)?.n ?? 1}`, doc: d.name, link: null }));
  return { plans, docs };
}

// Where a slot stands in its repo's Landing Queue: { step } while it holds the Turn, { place, behind } while it
// waits, else null.
export function queueOf(state, slot) {
  const q = state?.queues?.[slot.split("@")[0]];
  if (q?.turn?.slot === slot) return { step: q.turn.step };
  const n = (q?.waiting ?? []).findIndex((w) => w.slot === slot);
  return n < 0 ? null : { place: n + 1, behind: q.turn?.slot ?? null };
}

// How a plan's approval reads: where it was given (an agent's session, else Herdr or its page) and its version.
export const approvalOf = (plan) => (plan.approved ? `Approved${plan.approved.session ? " in the session" : ""}${plan.approved.version ? ` · v${plan.approved.version}` : ""}` : null);

// The throttles as the hub reports them: the worst level, what's away, ready to come back and asked, overall and by
// machine ("" the hub's own computer).
export function throttleOf(state) {
  const saved = state.throttle ?? {};
  const machines = saved.machines ?? (Object.keys(saved).length ? { "": saved } : {});
  const RANKED = ["ok", "soft", "hard"];
  const each = Object.fromEntries(Object.entries(machines).map(([k, s]) => [k, { level: s.level ?? "ok", away: s.away ?? [], ready: s.ready ?? [], asked: Object.keys(s.asked ?? {}) }]));
  const list = Object.values(each);
  const level = list.reduce((w, x) => (RANKED.indexOf(x.level) > RANKED.indexOf(w) ? x.level : w), "ok");
  return { level, away: list.flatMap((x) => x.away), ready: list.flatMap((x) => x.ready), asked: list.flatMap((x) => x.asked), machines: each };
}

// A repo's settings: each one's default and what it takes (repo-settings.js on the hub checks with the same).
export const REPO_SETTINGS = {
  land: { default: "pr", check: (v) => ["push", "pr"].includes(v) || 'land is "push" or "pr"' },
  // For a repo that lands by PR: its landing PRs opened as drafts, and how a PR's branch catches up with its base (merge:
  // the base merged in, on the user's word, and its pushes never forced).
  draft_prs: { default: false, check: (v) => typeof v === "boolean" || "draft_prs is true or false" },
  catch_up: { default: "rebase", check: (v) => ["rebase", "merge"].includes(v) || 'catch_up is "rebase" or "merge"' },
  pre_land: { default: null, check: (v) => v === null || typeof v === "string" || "pre_land is a script's path in the repo" },
  post_land: { default: null, check: (v) => v === null || typeof v === "string" || "post_land is a script's path in the repo" },
  during_land: { default: null, check: (v) => v === null || typeof v === "string" || "during_land is a script's path in the repo" },
  defaults: { default: true, check: (v) => typeof v === "boolean" || "defaults is true or false" },
  private_names: { default: false, check: (v) => typeof v === "boolean" || "private_names is true or false" },
  during_every: { default: 2, check: (v) => (Number.isInteger(v) && v >= 1 && v <= 60) || "during_every is minutes, 1 to 60" },
};

// What applies of a repo's settings: the user's own (`mine`) over the repo's (`theirs`) over the defaults, each with
// where it's from ("yours", "repo", "default"); an error names the first that's wrong.
export function settingsOver(repo, mine, theirs) {
  const out = { from: {} };
  for (const [k, s] of Object.entries(REPO_SETTINGS)) {
    const [v, from] = k in mine ? [mine[k], "yours"] : k in theirs ? [theirs[k], "repo"] : [s.default, "default"];
    const ok = s.check(v);
    if (ok !== true) return { error: `${from === "yours" ? `Your settings for ${repo}` : ".coordinator/settings.json"}: ${ok}.` };
    out[k] = v;
    out.from[k] = from;
  }
  return out;
}

// A repo as the hub's list names it (org/repo), from either that or its short name.
export const repoNameOf = (state, repo) => (state.repos ?? []).find((r) => r === repo || r.split("/")[1] === repo) ?? repo;

// A repo's settings as State has them: { ...settings, from }, or { error } (its own settings broken).
export function repoSettingsOf(state, repo) {
  const full = repoNameOf(state, repo);
  const own = state.repoOwn?.[full];
  if (own?.error) return { error: own.error };
  return settingsOver(repo, state.repoSettings?.[repo] ?? state.repoSettings?.[full] ?? {}, own?.settings ?? {});
}

// The profiles on for a repo, as State has them: the repo's own (on for itself unless they say otherwise), then the
// user's on for it, each kind by name.
export function profilesOf(state, repo) {
  const full = repoNameOf(state, repo);
  const theirs = (state.repoOwn?.[full]?.profiles ?? []).map((p) => ({ ...p, from: "repo" }));
  const mine = Object.keys(state.profiles ?? {}).sort().map((name) => ({ name, from: "yours", ...state.profiles[name] })).filter((p) => onFor(p.on_for, full));
  return [...theirs.sort((a, b) => a.name.localeCompare(b.name)), ...mine];
}

// What the profiles give an agent together: { skills: { folder: "all" | [names] }, agent: { setup }, handlers:
// { event: [texts] }, actions: [{ label, task, profile }], reminders: [{ every, text, profile }] }. Later profiles'
// setup wins; the rest add up.
export function combine(profiles, { defaults = true } = {}) {
  const out = { skills: defaults ? { default: "all" } : {}, agent: {}, handlers: {}, actions: [], reminders: [] };
  for (const p of profiles) {
    for (const [folder, pick] of Object.entries(p.skills ?? {})) {
      const was = out.skills[folder];
      out.skills[folder] = was === "all" || pick === "all" ? "all" : [...new Set([...(was ?? []), ...pick])];
    }
    Object.assign(out.agent, p.agent ?? {});
    for (const [e, texts] of Object.entries(p.handlers ?? {})) out.handlers[e] = [...(out.handlers[e] ?? []), ...texts];
    for (const a of p.actions ?? []) out.actions.push({ ...a, profile: p.name });
    out.reminders.push(...(p.reminders ?? []).map((r) => ({ ...r, profile: p.name })));
  }
  return out;
}

// The actions the profiles on for some repos give them, one per label.
export function actionsOf(state, repos) {
  const out = new Map();
  for (const repo of repos) for (const a of combine(profilesOf(state, repo)).actions) if (!out.has(a.label)) out.set(a.label, a);
  return [...out.values()];
}

// GitHub on the hub as it last read it: { accounts: [login], signedIn: [{ login, fp, active }], orgs: { org: { login,
// name, email, ssh, from } } }; null before it has.
export const githubOf = (state) => (state.github ? { accounts: state.github.accounts.map((a) => a.login), signedIn: state.github.accounts, orgs: state.github.orgs ?? {} } : null);

// The hub's GitHub accounts that lack a scope Coordinator needs (GITHUB_SCOPES), as gh last reported them: [{ login,
// missing: [scope] }]. An account whose scopes gh couldn't say is left out.
export const githubMissing = (state) => (state?.github?.accounts ?? [])
  .filter((a) => Array.isArray(a.scopes))
  .map((a) => ({ login: a.login, missing: GITHUB_SCOPES.filter((x) => !a.scopes.includes(x)) }))
  .filter((a) => a.missing.length);

// Where the user's Mod sync syncs from (hub.mod_sync, as their app tells the hub) and the repo that folder is in, worked
// out from where the hub keeps its repos on that machine: a main checkout (<development>/repos/<org>/<repo>), a slot's
// worktree (~/.herdr/worktrees/<repo>/<group>), or another worktree the hub read there. { machine, folder, repo
// (org/repo) }, or null when it isn't set or its folder is in none of the hub's repos. That repo's slots run only on
// that machine, so its work reaches the user's Herdr.
export function modSyncOf(state) {
  const { machine, folder } = state.hub?.mod_sync ?? {};
  if (!machine || !folder) return null;
  const rel = (p) => String(p).replace(/^~\/?/, "").replace(/\/+$/, "");
  const at = `/${rel(folder)}/`;
  const dev = rel(state.hub?.development ?? "~/Development");
  const repo = (state.repos ?? []).find((full) => at.includes(`/${dev}/repos/${full}/`) || at.includes(`/.herdr/worktrees/${full.split("/").pop()}/`))
    ?? (state.worktrees?.[machine] ?? []).find((w) => at.includes(`/${rel(w.path)}/`))?.repo;
  return repo ? { machine, folder, repo } : null;
}

// Mod sync's machine when `repo` (short or org/repo) is the repo it syncs from, else null.
export function modSyncMachine(state, repo) {
  const m = modSyncOf(state);
  return m && (repo === m.repo || repo === m.repo.split("/").pop()) ? m.machine : null;
}

// How the code a place runs (its version.json, `{ version, hashes }`) reads against this app's mod's: the same number
// and hashes is this app's; else its number beside this app's. Null when it isn't known.
export function codeLine(code, mine) {
  if (!code) return null;
  if (!mine) return `Runs version ${code.version}.`;
  if (code.version === mine.version && JSON.stringify(code.hashes) === JSON.stringify(mine.hashes)) return `Runs version ${code.version}, this app's.`;
  return `Runs version ${code.version}; this app has ${mine.version}${code.version < mine.version ? ", not there yet" : ""}.`;
}

// Every slot of `repo` State keeps, running or not (a message to one with no agent waits for its next).
export const slotsOfRepo = (state, repo) => Object.keys(state.slots ?? {}).filter((s) => parseSlot(s)?.repo === repo && !state.slots[s].closed);
