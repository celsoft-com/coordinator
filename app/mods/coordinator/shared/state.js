// The Hub's State, and the one way it changes: applying an Event. The Hub's server applies each Event as it
// appends it to its log (log.js); the mod applies the same Events to its own copy, with this same code, so the two
// never drift. An Event already applied is skipped, and one that skips ahead is refused, so a copy of State is
// never applied twice or out of order: at worst it's behind. Pure: loaded by Node on the Hub and by the mod.

import { withTasks, copiedAll, REAPPLY_KEEPS } from "./feature-runbook.js";
import { withAsks, ASKED } from "./feature-scripts.js";
import { enforce, undeclared, renameMachine, SCHEMA } from "./schema.js";
import { DEFAULT_GROUP, parseSlot } from "./shared.js";
import { FEATURES, featureOf, refusal, recordsOf, KEY } from "./features.js";

// Messages kept in State: the latest this many.
const MESSAGES = 5000;

export const empty = () => ({ seq: 0, imported: [], messages: [], pending: {}, seen: {}, slots: {}, groups: {}, issues: {}, docs: {}, changes: {}, hub: {}, repos: [], repoSettings: {}, profiles: {}, skills: [], skillsStatus: {}, landings: {}, stuck: {}, queues: {}, throttle: {}, given: {} });

// The areas whose files from before the log are in State (State made before imports were recorded had messages).
export const importedOf = (s) => s.imported ?? (s.messages ? ["messages"] : []);

// A slot's record, as State keeps it.
const slotOf = (s, slot) => s.slots?.[slot] ?? {};
const withSlot = (s, slot, record) => ({ ...s, slots: { ...(s.slots ?? {}), [slot]: { ...record, updated: record.updated } } });
// A named item in a list (a badge, a work PR), replaced in place, added at the end, or taken out (null).
const named = (list = [], key, value, item) => {
  const rest = list.filter((x) => x[key] !== value);
  if (!item) return rest;
  const at = list.findIndex((x) => x[key] === value);
  return at >= 0 ? list.map((x, i) => (i === at ? item : x)) : [...rest, item];
};

// The Feature by its name, or the refusal of an Event naming one this code doesn't have: it's older than the hub's.
function known(name) {
  const f = featureOf(name);
  if (!f) throw Object.assign(new Error(`There's no Feature ${name} in this code: it's older than the Hub's.`), { unknown: true });
  return f;
}

// The records a Feature keeps its data on (shared/features.js): each one by its key, whether it's there, and State with
// it put back changed at `at`. A slot's record is made by its first change; a group must be there.
const RECORDS = {
  slots: { of: slotOf, there: () => true, put: (s, slot, record, at) => withSlot(s, slot, { ...record, slot, updated: at }) },
  groups: { of: (s, id) => s.groups?.[id] ?? {}, there: (s, id) => Boolean(s.groups?.[id]), put: (s, id, record) => ({ ...s, groups: { ...(s.groups ?? {}), [id]: record } }) },
  // A repo's, by its short name, on the hub's list.
  repos: { of: (s, repo) => s.repoPlugins?.[repo] ?? {}, there: (s, repo) => (s.repos ?? []).some((r) => r.split("/").pop() === repo), put: (s, repo, record) => ({ ...s, repoPlugins: { ...(s.repoPlugins ?? {}), [repo]: record } }) },
  // The hub's one, named hub.
  hub: { of: (s) => s.hubPlugins?.hub ?? {}, there: (_s, key) => key === "hub", put: (s, _key, record) => ({ ...s, hubPlugins: { hub: record } }) },
};

// State with a Feature's data on its record (the Event's `slot` or `group`) changed by `run(data, ctx)` and kept on
// the record by `put(record, data)`; a refusal is thrown as the hub appends the Event (strict), and changes nothing
// otherwise.
function withFeature(s, f, e, strict, data, run, put) {
  const records = recordsOf(f);
  const R = RECORDS[records];
  const key = e[KEY[records]];
  let next;
  try {
    if (!R.there(s, key)) throw refusal(`There's no ${KEY[records]} ${key}.`);
    next = run(data, { at: e.at, [KEY[records]]: key, by: e.by ?? null, record: R.of(s, key), state: s, strict, refuse: (why) => { throw refusal(why); } });
  } catch (e) {
    if (!e.refused || strict) throw e;
    return s;
  }
  return R.put(s, key, put(R.of(s, key), next), e.at);
}

// An Event a Feature had before it was one, replayed on its data's old place (its `from`) on the record it names.
function replayOf(type) {
  const f = FEATURES.find((x) => x.replays?.[type]);
  const at = (s, e) => RECORDS[recordsOf(f)].of(s, e[KEY[recordsOf(f)]]);
  return f && ((s, e, { strict }) => withFeature(s, f, e, strict, at(s, e)[f.from], (data, ctx) => f.replays[type](data, e, ctx), (r, data) => ({ ...r, [f.from]: data })));
}

const without = (o, k) => {
  const out = { ...o };
  delete out[k];
  return out;
};

// The groups made from what State held before groups (each slot was repo@<its issue's slug>, its worktree on a
// branch of that name, and the issue held its lead and its lead's asks): a group per name any slot or open issue used,
// holding that issue's repos and its slots' repos, led by the issue's lead; each slot's branch that name and its issue
// that issue; each such issue taken on by its group. Nothing is lost: every slot keeps its address.
function madeGroups(s, at) {
  const issues = s.issues ?? {};
  const named = new Map();
  const add = (group, repo) => {
    if (!named.has(group)) named.set(group, new Set());
    if (repo) named.get(group).add(repo);
  };
  const slot = (v) => {
    const m = typeof v === "string" && v.match(/^([^@]+)@([^@]+)$/);
    if (m) add(m[2], m[1]);
  };
  for (const k of [...Object.keys(s.slots ?? {}), ...Object.keys(s.pending ?? {}), ...Object.keys(s.seen ?? {}), ...Object.keys(s.landings ?? {}), ...Object.keys(s.agents ?? {})]) slot(k);
  for (const q of Object.values(s.queues ?? {})) [q.turn?.slot, ...(q.waiting ?? []).map((w) => w.slot)].forEach(slot);
  for (const [slug, i] of Object.entries(issues)) if (named.has(slug) || i.state !== "closed") for (const r of i.repos ?? []) add(slug, r);
  const groups = { ...(s.groups ?? {}) };
  for (const [name, repos] of named) {
    if (groups[name]) continue;
    const i = issues[name];
    groups[name] = {
      repos: [...repos],
      lead: i?.lead && repos.has(i.lead) ? `${i.lead}@${name}` : null,
      created: i?.created ?? at,
      follower_requests: (i?.follower_requests ?? []).map((r) => ({ repo: r.repo, by: r.by, at: r.at, issue: name })),
    };
  }
  const nextIssues = Object.fromEntries(Object.entries(issues).map(([slug, i]) => {
    const { lead, follower_requests, ...rest } = i;
    return [slug, named.has(slug) && !("group" in i) ? { ...rest, group: slug } : rest];
  }));
  const slots = Object.fromEntries(Object.entries(s.slots ?? {}).map(([k, r]) => {
    const [repo, group] = k.split("@");
    return [k, { ...r, branch: r.branch ?? group, ...(!("issue" in r) && (issues[group]?.repos ?? []).includes(repo) ? { issue: group } : {}) }];
  }));
  return { ...s, groups, issues: nextIssues, slots };
}

// The default group made, and the groups that are loose slots folded into it: each with one repo, no lead and no
// asks, named for an issue it took on (as the one-slot groups from before groups were, and take-on named them), never the Error
// Watcher's. Each stays a group of its own, marked loose, so its slots keep their addresses, branches, worktrees,
// machines and issues; only the panel shows them under the default group.
function defaultGroup(s, at) {
  const watcher = (s.errorWatch?.slot ?? "").split("@")[1];
  const loose = (id, g) => id !== watcher && (g.repos ?? []).length === 1 && !g.lead && !(g.follower_requests ?? []).length && s.issues?.[id]?.group === id;
  const groups = Object.fromEntries(Object.entries(s.groups ?? {}).map(([id, g]) => [id, loose(id, g) ? { ...g, loose: true } : g]));
  groups[DEFAULT_GROUP] ??= { name: "Default", repos: [], lead: null, created: at, follower_requests: [] };
  return { ...s, groups };
}

// Issues stored as one list per repo (issues.<repo>.<slug>, docs.<repo>.<slug>), from the hub-wide list before it
// (issues.<slug> naming its repos and the group that took it on): one issue per repo it named, each keeping a copy of
// its history and documents. Every reference to an issue becomes its id, repo#slug: the copy in the repo of what
// refers to it (a slot's repo, the Error Watcher's), else in its first repo. A group no longer holds an issue. One with
// no repo left (each taken off the hub's list) has no list to be in, and goes, as a repo's issues now go with it.
// Whether State's issues are still the hub-wide list of before (issues.<slug>, each with its title), not yet split.
export const flatIssues = (s) => Object.values(s.issues ?? {}).some((v) => typeof v?.title === "string");

export function splitIssues(s) {
  const flat = s.issues ?? {};
  const reposOf = (slug) => flat[slug]?.repos ?? [];
  const idIn = (slug, repo) => (typeof slug === "string" && reposOf(slug).length ? `${reposOf(slug).includes(repo) ? repo : reposOf(slug)[0]}#${slug}` : slug);
  const issues = {};
  const docs = {};
  for (const [slug, i] of Object.entries(flat)) {
    const { repos: _r, group: _g, ...kept } = i;
    for (const repo of reposOf(slug)) {
      (issues[repo] ??= {})[slug] = { ...kept, ...(kept.blocked_by ? { blocked_by: kept.blocked_by.map((d) => idIn(d, repo)) } : {}) };
      if (s.docs?.[slug]) (docs[repo] ??= {})[slug] = s.docs[slug];
    }
  }
  const slots = Object.fromEntries(Object.entries(s.slots ?? {}).map(([k, r]) => {
    const repo = parseSlot(k)?.repo;
    return [k, { ...r, ...("issue" in r ? { issue: idIn(r.issue, repo) } : {}), ...(r.landing?.issue ? { landing: { ...r.landing, issue: idIn(r.landing.issue, repo) } } : {}) }];
  }));
  const w = s.errorWatch;
  const wRepo = parseSlot(w?.slot ?? "")?.repo;
  const errorWatch = w && {
    ...w,
    ...(w.errors ? { errors: Object.fromEntries(Object.entries(w.errors).map(([k, e]) => [k, { ...e, ...(e.issue ? { issue: idIn(e.issue, wRepo) } : {}) }])) } : {}),
    ...(w.queue ? { queue: w.queue.map((x) => idIn(x, wRepo)) } : {}),
    ...(w.current ? { current: idIn(w.current, wRepo) } : {}),
  };
  const groups = Object.fromEntries(Object.entries(s.groups ?? {}).map(([id, g]) => [id, { ...g, follower_requests: (g.follower_requests ?? []).map((r) => ({ ...r, ...(r.issue ? { issue: idIn(r.issue, null) } : {}) })) }]));
  const machines = s.throttle?.machines;
  const throttle = machines ? { ...s.throttle, machines: Object.fromEntries(Object.entries(machines).map(([m, t]) => [m, { ...t, away: (t.away ?? []).map((a) => (a.start?.issue ? { ...a, start: { ...a.start, issue: idIn(a.start.issue, a.start.repos?.[0]) } } : a)) }])) } : s.throttle;
  return { ...s, issues, docs, slots, groups, ...(w ? { errorWatch } : {}), ...(s.throttle ? { throttle } : {}) };
}

// What each kind of Event does to State.
const EVENTS = {
  // An area's files from before the log, brought in once: a second import of the same area changes nothing.
  "area.imported": (s, { area, data }) => (importedOf(s).includes(area) ? s : { ...s, ...data, imported: [...importedOf(s), area] }),
  // The groups made once from what State held before groups (madeGroups).
  "groups.made": (s, { at }) => (importedOf(s).includes("groups") ? s : { ...madeGroups(s, at), imported: [...importedOf(s), "groups"] }),
  // The default group made once, the loose slots' groups folded into it (defaultGroup).
  "groups.defaulted": (s, { at }) => (importedOf(s).includes("default-group") ? s : { ...defaultGroup(s, at), imported: [...importedOf(s), "default-group"] }),
  // A group as kept (its repos, its lead slot, its lead's asks for followers), saved whole; null takes it out, and its
  // slots with it.
  "group.saved": (s, { name, group }) => {
    const groups = { ...(s.groups ?? {}) };
    if (group === null) delete groups[name];
    else groups[name] = group;
    return { ...s, groups };
  },
  // The order the user put the groups in, by id; a group not named comes after.
  "groups.ordered": (s, { order }) => ({ ...s, groupOrder: order }),
  // Issues stored as one list per repo, once (splitIssues).
  "issues.split": (s) => (importedOf(s).includes("issues-per-repo") ? s : { ...(flatIssues(s) ? splitIssues(s) : s), imported: [...importedOf(s), "issues-per-repo"] }),
  // An issue as kept (its record and body; its state worked out from its slots isn't kept), saved whole in its repo's
  // list. One from before issues were per repo (no `repo`) was saved in the hub-wide list.
  // (Older code still running after the split saves nothing: its hub-wide shape would corrupt the per-repo lists.)
  "issue.saved": (s, { repo, slug, issue }) => (repo === undefined
    ? (importedOf(s).includes("issues-per-repo") ? s : { ...s, issues: { ...(s.issues ?? {}), [slug]: issue } })
    : { ...s, issues: { ...(s.issues ?? {}), [repo]: { ...(s.issues?.[repo] ?? {}), [slug]: issue } } }),
  // A document's record on an issue (its title, publisher and versions; its pages are files, not State), kept by the
  // issue's repo and name (by its name alone before issues were per repo).
  "doc.saved": (s, { repo, slug, name, doc }) => (repo === undefined
    ? importedOf(s).includes("issues-per-repo") ? s : { ...s, docs: { ...(s.docs ?? {}), [slug]: { ...(s.docs?.[slug] ?? {}), [name]: doc } } }
    : { ...s, docs: { ...(s.docs ?? {}), [repo]: { ...(s.docs?.[repo] ?? {}), [slug]: { ...(s.docs?.[repo]?.[slug] ?? {}), [name]: doc } } } }),
  // A Change Summary: a landing that reached a repo's default branch, numbered after the repo's last.
  "change.added": (s, { repo, change }) => ({ ...s, changes: { ...(s.changes ?? {}), [repo]: [...(s.changes?.[repo] ?? []), change] } }),
  // Some of the hub's settings changed; a null takes one out.
  "hub.settings": (s, { change }) => {
    const hub = { ...(s.hub ?? {}) };
    for (const [k, v] of Object.entries(change)) {
      if (v === null) delete hub[k];
      else hub[k] = v;
    }
    return { ...s, hub };
  },
  // The hub's list of repos, whole.
  "repos.set": (s, { repos }) => ({ ...s, repos }),
  // The user's own settings for a repo, whole ({} for none).
  "repo.settings": (s, { repo, settings }) => ({ ...s, repoSettings: { ...(s.repoSettings ?? {}), [repo]: settings } }),
  // A repo's own settings and profiles, as the hub last read them from its default branch (an error when broken).
  "repo.own": (s, { repo, own }) => ({ ...s, repoOwn: { ...(s.repoOwn ?? {}), [repo]: own } }),
  // gh's accounts on the hub and which acts for each org, as the hub last read them (never a token).
  "github.read": (s, { github }) => ({ ...s, github }),
  // One of the user's profiles saved, or taken out (null).
  "profile.saved": (s, { name, profile }) => {
    const profiles = { ...(s.profiles ?? {}) };
    if (profile === null) delete profiles[name];
    else profiles[name] = profile;
    return { ...s, profiles };
  },
  // The hub's list of skill installs, whole.
  "skills.set": (s, { installs }) => ({ ...s, skills: installs }),
  // How one machine has an install (installing, ok, failed with why); a null state takes the install's out.
  "skills.status": (s, { source, machine, state }) => {
    const all = { ...(s.skillsStatus ?? {}) };
    if (state === null) delete all[source];
    else all[source] = { ...(all[source] ?? {}), [machine]: state };
    return { ...s, skillsStatus: all };
  },
  // A landing being watched, a checkout stuck after one, or a push repo's Landing Queue, by its key; a null value lets
  // it go.
  "watch.put": (s, { kind, key, value }) => {
    const all = { ...(s[kind] ?? {}) };
    if (value === null) delete all[key];
    else all[key] = value;
    return { ...s, [kind]: all };
  },
  // The throttles, every machine's, whole.
  "throttle.saved": (s, { throttle }) => ({ ...s, throttle }),
  // GitHub's sign-in on the hub as it moves: { state: starting | waiting | done | failed, code, login, error, at }.
  "github.signIn": (s, { signIn }) => ({ ...s, signIn }),
  // A hub page asked for a code to pair the user's browser (never the code: the user's click in Herdr makes one).
  "pairing.asked": (s, { at }) => ({ ...s, pairingAsked: at }),
  // How giving the user's GitHub accounts to machines last went, by machine (never a token).
  "github.given": (s, { given }) => ({ ...s, given: { ...(s.given ?? {}), ...given } }),
  // A machine's memory, swap, disk and load as the hub's throttle last read it (rounded as shown), or why not.
  "stats.read": (s, { machine, stats }) => ({ ...s, stats: { ...(s.stats ?? {}), [machine]: stats } }),
  // The code the hub's server runs (its version.json), as it last started on code State didn't have.
  "server.code": (s, { code }) => ({ ...s, server: { ...(s.server ?? {}), code } }),
  // The Error Watcher's record (hub/watcher.js): fields set, a null taking one out.
  "errorWatch.set": (s, { change }) => {
    const errorWatch = { ...(s.errorWatch ?? {}) };
    for (const [k, v] of Object.entries(change)) {
      if (v === null) delete errorWatch[k];
      else errorWatch[k] = v;
    }
    return { ...s, errorWatch };
  },
  // A machine's setup check, as the hub last ran it there.
  "checks.read": (s, { machine, check }) => ({ ...s, checks: { ...(s.checks ?? {}), [machine]: check } }),
  // The worktrees of the hub's repos on one machine, as the hub last read them there, whole.
  "worktrees.read": (s, { machine, worktrees }) => ({ ...s, worktrees: { ...(s.worktrees ?? {}), [machine]: worktrees } }),
  // The slots' agents running now, as the hub last read them from herdr-core, whole: { slot: { machine, address, status } }.
  "agents.read": (s, { agents }) => ({ ...s, agents }),
  // Retired: what agents were given, fingerprinted to tell them of changes. Replayed, it keeps nothing.
  "fingerprint.changed": (s) => without(without(s, "fingerprint"), "consoleNotice"),
  // A machine named anew (the hub's own computer, by the name the user's app gives it): renamed everywhere it's named.
  "machine.renamed": (s, { from, to }) => renameMachine(s, from, to),
  // A machine agents ran on removed: out of the hub's machines; what named it goes with it (schema.js).
  "machine.removed": (s, { machine }) => ({ ...s, hub: { ...(s.hub ?? {}), machines: (s.hub?.machines ?? []).filter((m) => m !== machine) } }),
  // Fields of a slot's record set (machine, stage, landing, reminders), the rest kept.
  "slot.set": (s, { slot, fields, at }) => withSlot(s, slot, { ...slotOf(s, slot), ...fields, slot, updated: at }),
  // A slot's badge by name: replaced in place, or taken out with no label.
  "slot.badge": (s, { slot, name, label, tone, by, at }) => withSlot(s, slot, { ...slotOf(s, slot), slot, updated: at, badges: named(slotOf(s, slot).badges, "name", name, label ? { name, label, tone, by: by ?? null, at } : null) }),
  // A Feature's data on a slot changed by its own rules (shared/features.js): refused as the hub appends it when the
  // Feature refuses, and nothing changed otherwise.
  "plugin.changed": (s, e, { strict }) => {
    const f = known(e.feature);
    const data = RECORDS[recordsOf(f)].of(s, e[KEY[recordsOf(f)]]).plugins?.[e.feature] ?? f.empty();
    return withFeature(s, f, e, strict, data, (data, ctx) => f.change(data, e.change ?? {}, ctx), (r, data) => ({ ...r, plugins: { ...(r.plugins ?? {}), [e.feature]: data } }));
  },
  // Each slot's open tasks moved once into its Runbooks, and its task list taken out: a slot's work lives in its
  // Runbooks alone.
  "tasks.retired": (s, { at }) => {
    if (importedOf(s).includes("tasks-retired")) return s;
    const slots = Object.fromEntries(Object.entries(s.slots ?? {}).map(([k, r]) => {
      if (!r.plugins?.tasks) return [k, r];
      const { tasks, ...plugins } = r.plugins;
      return [k, { ...r, plugins: tasks.items?.length ? { ...plugins, runbook: withTasks(plugins.runbook, tasks.items, s, at) } : plugins }];
    }));
    return { ...s, slots, imported: [...importedOf(s), "tasks-retired"] };
  },
  // Every slot's Runbooks copied into it once, so a Runbook is only the source of what a slot is given.
  "runbooks.copied": (s) => (importedOf(s).includes("runbooks-copied") ? s : { ...s, slots: copiedAll(s), imported: [...importedOf(s), "runbooks-copied"] }),
  // From here on a Re-apply keeps what has started and, its agent's, what the user made (shared/runbook.js reapplied).
  "reapply.keeps": (s) => (importedOf(s).includes(REAPPLY_KEEPS) ? s : { ...s, imported: [...importedOf(s), REAPPLY_KEEPS] }),
  // What slots asked the user of managed scripts, kept with the scripts before, put once in those slots' Runbooks.
  "scripts.asked": (s, { at }) => (importedOf(s).includes(ASKED) ? s : { ...withAsks(s, at), imported: [...importedOf(s), ASKED] }),
  // A Feature's data moved from where it was kept before it was a Feature (its `from` on each of its records) under
  // `plugins`, as its `moved` says, once.
  "plugin.moved": (s, { feature }) => {
    const f = known(feature);
    const mark = `feature:${feature}`;
    if (importedOf(s).includes(mark)) return s;
    const records = recordsOf(f);
    const moved = Object.fromEntries(Object.entries(s[records] ?? {}).map(([k, r]) => {
      if (!(f.from in r)) return [k, r];
      const { [f.from]: old, ...rest } = r;
      return [k, { ...rest, plugins: { ...(rest.plugins ?? {}), [feature]: f.moved ? f.moved(old) : old } }];
    }));
    return { ...s, [records]: moved, imported: [...importedOf(s), mark] };
  },
  // A work PR the slot opened, by its link, replaced in place.
  "slot.workPr": (s, { slot, pr, at }) => withSlot(s, slot, { ...slotOf(s, slot), slot, updated: at, workPrs: named(slotOf(s, slot).workPrs, "url", pr.url, { ...pr, at }) }),
  // A message sent; one for a slot with no agent is also kept for its next agent (pending, by when it was sent). One that
  // tells an agent what its Runbook owed it of some Steps (`given`, their addresses), or what changed in its Runbooks
  // (`seen`, each one's mark by its address), says so in the same Event, refused when it was told already, so it's told
  // once whatever ends in between.
  "message.sent": (s, { message, given, seen, at }, { strict }) => {
    const sent = {
      ...s,
      messages: [...s.messages, message].slice(-MESSAGES),
      pending: message.state === "queued" ? { ...s.pending, [message.to]: [...(s.pending[message.to] ?? []), message.at] } : s.pending,
    };
    return [given && { given }, seen && { seen }].filter(Boolean).reduce((s, change) => EVENTS["plugin.changed"](s, { feature: "runbook", slot: message.to, change, at }, { strict }), sent);
  },
  // A message typed into an agent that wasn't there after all: kept for the slot's next agent instead.
  "message.undelivered": (s, { to, at }) => ({
    ...s,
    messages: s.messages.map((m) => (m.to === to && m.at === at ? { ...m, state: "queued" } : m)),
    pending: { ...s.pending, [to]: [...(s.pending[to] ?? []), at] },
  }),
  // A message its agent didn't take whose slot is gone since: kept for no one.
  "message.dropped": (s, { to, at }) => ({ ...s, messages: s.messages.map((m) => (m.to === to && m.at === at ? { ...m, state: "dropped" } : m)) }),
  // A message its agent couldn't take (blocked on a prompt), held for that agent until it can.
  "message.held": (s, { to, at }) => ({ ...s, messages: s.messages.map((m) => (m.to === to && m.at === at ? { ...m, state: "held" } : m)) }),
  // A held message typed in once its agent could take it.
  "message.released": (s, { to, at }) => ({ ...s, messages: s.messages.map((m) => (m.to === to && m.at === at ? { ...m, state: "delivered" } : m)) }),
  // The messages kept for a slot, given to its agent as it started: all of them, or those sent at `ats`, any that came
  // since then held for that agent, at `address`.
  "message.taken": (s, { slot, ats = null, address = null }) => {
    const later = ats ? (s.pending[slot] ?? []).filter((at) => !ats.includes(at)) : [];
    return {
      ...s,
      messages: later.length ? s.messages.map((m) => (m.to === slot && later.includes(m.at) ? { ...m, state: "held", address } : m)) : s.messages,
      pending: without(s.pending, slot),
    };
  },
  // The user has seen a slot's messages, up to this moment.
  "message.seen": (s, { slot, at }) => ({ ...s, seen: { ...s.seen, [slot]: at } }),
};

export const TYPES = Object.keys(EVENTS);

// State with one more Event applied, then held to its schema (schema.js): what named something now gone taken out.
// Unchanged when it's in already; refused when one before it is missing, or of a kind this code doesn't know (newer
// than it). `strict` (the hub appending it): also refused when it would make a reference to what isn't there, or
// hold a field the schema doesn't declare.
export function apply(state, event, { strict = false } = {}) {
  if (event.seq <= state.seq) return state;
  if (event.seq !== state.seq + 1) throw Object.assign(new Error(`Event ${event.seq} came after ${state.seq}: the ones between are missing.`), { gap: true });
  const change = EVENTS[event.type] ?? replayOf(event.type);
  if (!change) throw Object.assign(new Error(`There's no Event ${event.type} in this code: it's older than the Hub's.`), { unknown: true });
  // Held to the schema only an Event the hub appended under it (`schema`, set as it appends): one from before replays
  // exactly as the hub applied it then, since what it named may have come only later in the log. An area's old files
  // come in as they were too (areas come one at a time). The next Event under the schema puts right what's missing.
  // Issues still in the hub-wide list of before (until issues.split) are a shape this schema doesn't hold: Events on
  // them (the migrations before the split) apply as they did, never held, so the schema can't take what it doesn't know.
  const held = event.schema >= SCHEMA && event.type !== "area.imported" && (event.type === "issues.split" || !flatIssues(state));
  const next = held ? enforce(change(state, event, { strict }), state, { strict }) : change(state, event, { strict });
  if (strict && held) {
    const had = new Set(undeclared(state));
    const added = undeclared(next).filter((p) => !had.has(p));
    if (added.length) throw Object.assign(new Error(`State would hold ${added.join(", ")}, which its schema (schema.js) doesn't declare.`), { refused: true, code: 2 });
  }
  return { ...next, seq: event.seq };
}
