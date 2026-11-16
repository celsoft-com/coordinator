// The Hub's State, and the one way it changes: applying an Event. The Hub's server applies each Event as it
// appends it to its log (log.js); the mod applies the same Events to its own copy, with this same code, so the two
// never drift. An Event already applied is skipped, and one that skips ahead is refused, so a copy of State is
// never applied twice or out of order: at worst it's behind. Pure: loaded by Node on the Hub and by the mod.

import { enforce, undeclared, renameMachine, SCHEMA } from "./schema.js";

// Messages kept in State: the latest this many.
const MESSAGES = 5000;

export const empty = () => ({ seq: 0, imported: [], messages: [], pending: {}, seen: {}, slots: {}, issues: {}, docs: {}, changes: {}, hub: {}, repos: [], repoSettings: {}, profiles: {}, skills: [], skillsStatus: {}, landings: {}, stuck: {}, queues: {}, throttle: {}, given: {} });

// The areas whose files from before the log are in State (State made before imports were recorded had messages).
export const importedOf = (s) => s.imported ?? (s.messages ? ["messages"] : []);

// A slot's record, as State keeps it.
const slotOf = (s, slot) => s.slots?.[slot] ?? {};
const withSlot = (s, slot, record) => ({ ...s, slots: { ...(s.slots ?? {}), [slot]: { ...record, updated: record.updated } } });
// A named item in a list (a property, a badge, a work PR), replaced in place, added at the end, or taken out (null).
const named = (list = [], key, value, item) => {
  const rest = list.filter((x) => x[key] !== value);
  if (!item) return rest;
  const at = list.findIndex((x) => x[key] === value);
  return at >= 0 ? list.map((x, i) => (i === at ? item : x)) : [...rest, item];
};

const without = (o, k) => {
  const out = { ...o };
  delete out[k];
  return out;
};

// What each kind of Event does to State.
const EVENTS = {
  // An area's files from before the log, brought in once: a second import of the same area changes nothing.
  "area.imported": (s, { area, data }) => (importedOf(s).includes(area) ? s : { ...s, ...data, imported: [...importedOf(s), area] }),
  // An issue as kept (its record and body; its state worked out from its slots isn't kept), saved whole.
  "issue.saved": (s, { slug, issue }) => ({ ...s, issues: { ...(s.issues ?? {}), [slug]: issue } }),
  // A document's record on an issue (its title, publisher and versions; its pages are files, not State).
  "doc.saved": (s, { slug, name, doc }) => ({ ...s, docs: { ...(s.docs ?? {}), [slug]: { ...(s.docs?.[slug] ?? {}), [name]: doc } } }),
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
  // A machine's setup check, as the hub last ran it there.
  "checks.read": (s, { machine, check }) => ({ ...s, checks: { ...(s.checks ?? {}), [machine]: check } }),
  // The worktrees of the hub's repos on one machine, as the hub last read them there, whole.
  "worktrees.read": (s, { machine, worktrees }) => ({ ...s, worktrees: { ...(s.worktrees ?? {}), [machine]: worktrees } }),
  // The slots' agents running now, as the hub last read them from herdr-core, whole: { slot: { machine, address, status } }.
  "agents.read": (s, { agents }) => ({ ...s, agents }),
  // What agents are given, as the hub last fingerprinted it (hub/fingerprint.js), and the console's notice of what
  // changed for it then (null when nothing did), which the mod types into the console.
  "fingerprint.changed": (s, { fingerprint, console }) => ({ ...s, fingerprint, consoleNotice: console ?? s.consoleNotice ?? null }),
  // A machine named anew (the hub's own computer, by the name the user's app gives it): renamed everywhere it's named.
  "machine.renamed": (s, { from, to }) => renameMachine(s, from, to),
  // A machine agents ran on removed: out of the hub's machines; what named it goes with it (schema.js).
  "machine.removed": (s, { machine }) => ({ ...s, hub: { ...(s.hub ?? {}), machines: (s.hub?.machines ?? []).filter((m) => m !== machine) } }),
  // Fields of a slot's record set (machine, stage, landing, reminders), the rest kept.
  "slot.set": (s, { slot, fields, at }) => withSlot(s, slot, { ...slotOf(s, slot), ...fields, slot, updated: at }),
  // A slot's property by name: replaced in place, or taken out with no value.
  "slot.property": (s, { slot, name, value, link, by, at }) => withSlot(s, slot, { ...slotOf(s, slot), slot, updated: at, properties: named(slotOf(s, slot).properties, "name", name, value ? { name, value, ...(link ? { link } : {}), by: by ?? null, at } : null) }),
  // A slot's badge by name: replaced in place, or taken out with no label.
  "slot.badge": (s, { slot, name, label, tone, by, at }) => withSlot(s, slot, { ...slotOf(s, slot), slot, updated: at, badges: named(slotOf(s, slot).badges, "name", name, label ? { name, label, tone, by: by ?? null, at } : null) }),
  // A work PR the slot opened, by its link, replaced in place.
  "slot.workPr": (s, { slot, pr, at }) => withSlot(s, slot, { ...slotOf(s, slot), slot, updated: at, workPrs: named(slotOf(s, slot).workPrs, "url", pr.url, { ...pr, at }) }),
  // A message sent; one for a slot with no agent is also kept for its next agent (pending, by when it was sent).
  "message.sent": (s, { message }) => ({
    ...s,
    messages: [...s.messages, message].slice(-MESSAGES),
    pending: message.state === "queued" ? { ...s.pending, [message.to]: [...(s.pending[message.to] ?? []), message.at] } : s.pending,
  }),
  // A message typed into an agent that wasn't there after all: kept for the slot's next agent instead.
  "message.undelivered": (s, { to, at }) => ({
    ...s,
    messages: s.messages.map((m) => (m.to === to && m.at === at ? { ...m, state: "queued" } : m)),
    pending: { ...s.pending, [to]: [...(s.pending[to] ?? []), at] },
  }),
  // A message its agent couldn't take (blocked on a prompt), held for that agent until it can.
  "message.held": (s, { to, at }) => ({ ...s, messages: s.messages.map((m) => (m.to === to && m.at === at ? { ...m, state: "held" } : m)) }),
  // A held message typed in once its agent could take it.
  "message.released": (s, { to, at }) => ({ ...s, messages: s.messages.map((m) => (m.to === to && m.at === at ? { ...m, state: "delivered" } : m)) }),
  // The messages kept for a slot, given to its agent as it started.
  "message.taken": (s, { slot }) => ({ ...s, pending: without(s.pending, slot) }),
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
  const change = EVENTS[event.type];
  if (!change) throw Object.assign(new Error(`There's no Event ${event.type} in this code: it's older than the Hub's.`), { unknown: true });
  // Held to the schema only an Event the hub appended under it (`schema`, set as it appends): one from before replays
  // exactly as the hub applied it then, since what it named may have come only later in the log. An area's old files
  // come in as they were too (areas come one at a time). The next Event under the schema puts right what's missing.
  const held = event.schema >= SCHEMA && event.type !== "area.imported";
  const next = held ? enforce(change(state, event), state, { strict }) : change(state, event);
  if (strict && held) {
    const had = new Set(undeclared(state));
    const added = undeclared(next).filter((p) => !had.has(p));
    if (added.length) throw Object.assign(new Error(`State would hold ${added.join(", ")}, which its schema (schema.js) doesn't declare.`), { refused: true, code: 2 });
  }
  return { ...next, seq: event.seq };
}
