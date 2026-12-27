// What the hub's State holds, declared once: every field is plain data or a reference to something State keeps (a
// machine, a repo, an issue, a slot, a profile, a GitHub account, a skill install), and the reducer (state.js)
// enforces it after every Event, on the hub and in the mod alike, so nothing has to remember to clean up:
// - a reference whose target is gone is taken out (the field cleared, or what holds it removed, as declared);
// - a new reference to something that isn't there is refused as the hub appends it, writing nothing (one the hub
//   only observes, read from a machine or gh, is dropped instead);
// - a field nothing here declares is refused as the hub appends it, so a new one can't be added without saying
//   whether it's a reference.
// Paths: "." between steps; "*" any key; "@" the keys themselves (the reference); "[]" each item of a list; "**" all
// below. Pure: loaded by Node on the hub and by the mod.

import { DEFAULT_GROUP } from "./shared.js";
import { FEATURES, recordsOf, STORE } from "./features.js";

// Marks each Event the hub appends under this schema (`schema` on the Event); only those are held to it.
export const SCHEMA = 4;

const short = (r) => r.split("/").pop();

// Each kind of target, as a refusal says it.
const NAMED = {
  machine: "a machine agents run on", repo: "a repo on the hub's list", repoFull: "a repo on the hub's list", repoAny: "a repo on the hub's list",
  issue: "an issue (repo#name)", issueIn: "an issue of its repo", slot: "a slot of a group (one of its repos)", slotOrNone: "a slot of a group (one of its repos)", group: "a group",
  groupSlot: "one of the group's own slots",
  profile: "a profile", install: "a skill install on the hub's list", login: "a GitHub account signed in on the hub",
};

// Whether each kind of target is there; undefined while State can't say (no accounts read yet: nothing is checked).
const TARGETS = {
  machine: (s, v) => v === "" || v === s.hub?.self || (s.hub?.machines ?? []).includes(v),
  repo: (s, v) => (s.repos ?? []).some((r) => short(r) === v),
  repoFull: (s, v) => (s.repos ?? []).includes(v),
  repoAny: (s, v) => (s.repos ?? []).some((r) => r === v || short(r) === v),
  // An issue's id, repo#slug: one in that repo's list.
  issue: (s, v) => {
    const m = typeof v === "string" && v.match(/^([^#@\s]+)#([^#@\s]+)$/);
    return Boolean(m && s.issues?.[m[1]]?.[m[2]]);
  },
  // An issue by its name in the repo of the path it's under (docs.<repo>.<slug>).
  issueIn: (s, v, at) => Boolean(s.issues?.[at[1]]?.[v]),
  // repo@group: a repo on the hub's list that's one of the group's.
  slot: (s, v) => {
    if (typeof v !== "string" || !/^[^@]+@[^@]+$/.test(v)) return false;
    const [repo, group] = v.split("@");
    return TARGETS.repo(s, repo) && (s.groups?.[group]?.repos ?? []).includes(repo);
  },
  slotOrNone: (s, v) => v === "" || TARGETS.slot(s, v),
  group: (s, v) => v in (s.groups ?? {}),
  // One of the group's own slots (its lead): one the user moved into it, else one of its address's not moved away; the
  // default group's are its loose groups' slots.
  groupSlot: (s, v, at) => TARGETS.slot(s, v) && (s.slots?.[v]?.group ? s.slots[v].group === at[1] : v.split("@")[1] === at[1] || (at[1] === DEFAULT_GROUP && Boolean(s.groups?.[v.split("@")[1]]?.loose))),
  profile: (s, v) => v in (s.profiles ?? {}) || Object.values(s.repoOwn ?? {}).some((o) => (o.profiles ?? []).some((p) => p.name === v)),
  install: (s, v) => (s.skills ?? []).some((i) => i.source === v),
  login: (s, v) => (s.github ? (s.github.accounts ?? []).some((a) => a.login === v) : undefined),
};

// Whether State has `value` as a target of this kind (a key of TARGETS), as the schema would say it.
export const exists = (state, kind, value) => Boolean(TARGETS[kind](state, value));

// Every reference: where it is (`at`), what it names (`to`), and what goes when that's gone: the reference itself
// (a field cleared, a list item or key taken out), or `remove`, what holds it. `observed`: read from the world (a
// machine, gh), so one naming what isn't there is dropped, never refused.
// Where a Feature's data is kept on each of its records.
function pluginsOf(f) {
  return `${STORE[recordsOf(f)]}.*.plugins.${f.name}`;
}

export const REFERENCES = [
  // Machines.
  { at: "hub.last_machine", to: "machine" },
  { at: "hub.runbooks_repo", to: "repoFull" },
  { at: "slots.*.machine", to: "machine" },
  { at: "landings.*.machine", to: "machine", remove: "landings.*" },
  { at: "stuck.*.machine", to: "machine", remove: "stuck.*" },
  { at: "runs.*.machine", to: "machine", remove: "runs.*" },
  { at: "throttle.machines.@", to: "machine", observed: true },
  { at: "throttle.machines.*.away.[].start.on", to: "machine", remove: "throttle.machines.*.away.[]", observed: true },
  { at: "skillsStatus.*.@", to: "machine", observed: true },
  { at: "given.@", to: "machine", observed: true },
  { at: "worktrees.@", to: "machine", observed: true },
  { at: "checks.@", to: "machine", observed: true },
  { at: "stats.@", to: "machine", observed: true },
  { at: "errorWatch.since.@", to: "machine" },
  { at: "agents.*.machine", to: "machine", remove: "agents.*", observed: true },
  // Repos (the hub's list): each one's issues and their documents go with it.
  { at: "issues.@", to: "repo" },
  { at: "docs.@", to: "repo" },
  // The Error Watcher: its slot, and the issues it opened or found for each error and handed to its agent.
  { at: "errorWatch.slot", to: "slot" },
  { at: "errorWatch.errors.*.issue", to: "issue", remove: "errorWatch.errors.*" },
  { at: "errorWatch.queue.[]", to: "issue" },
  { at: "errorWatch.current", to: "issue" },
  { at: "groups.*.repos.[]", to: "repo" },
  // Features' data on a repo (shared/features.js) goes with it.
  { at: "repoPlugins.@", to: "repo" },
  // A lead's asks before Follower asks was a Feature (moved once, plugin.moved): kept so the Events before replay as they did.
  { at: "groups.*.follower_requests.[].repo", to: "repo", remove: "groups.*.follower_requests.[]" },
  { at: "changes.@", to: "repo" },
  { at: "repoSettings.@", to: "repoAny" },
  { at: "repoOwn.@", to: "repoFull", observed: true },
  { at: "landings.*.repo", to: "repo", remove: "landings.*" },
  { at: "queues.@", to: "repo" },
  { at: "runs.*.repo", to: "repo", remove: "runs.*" },
  { at: "worktrees.*.[].repo", to: "repoFull", remove: "worktrees.*.[]", observed: true },
  { at: "throttle.machines.*.away.[].start.repos.[]", to: "repo", remove: "throttle.machines.*.away.[]", observed: true },
  // Issues.
  { at: "issues.*.*.blocked_by.[]", to: "issue" },
  { at: "docs.*.@", to: "issueIn" },
  { at: "throttle.machines.*.away.[].start.issue", to: "issue", remove: "throttle.machines.*.away.[]", observed: true },
  { at: "slots.*.issue", to: "issue" },
  // A lead's asks before Follower asks was a Feature (moved once, plugin.moved): kept so the Events before replay as they did.
  { at: "groups.*.follower_requests.[].issue", to: "issue" },
  // Groups: the group the user moved a slot to (gone, it's back in its own).
  { at: "slots.*.group", to: "group" },
  // The order the user dragged the groups into.
  { at: "groupOrder.[]", to: "group" },
  // Slots (one of a group's repos, in that group).
  { at: "groups.*.lead", to: "groupSlot" },
  { at: "slots.@", to: "slot" },
  { at: "agents.@", to: "slot", observed: true },
  { at: "pending.@", to: "slot" },
  { at: "seen.@", to: "slotOrNone" },
  { at: "landings.@", to: "slot" },
  { at: "queues.*.turn.slot", to: "slot", remove: "queues.*.turn" },
  { at: "queues.*.waiting.[].slot", to: "slot", remove: "queues.*.waiting.[]" },
  // A stuck checkout outlives the slot whose landing left it behind (a one-off follower closes as it lands).
  { at: "stuck.*.slot", to: "slot" },
  // The group its landing slot worked in, kept when that group has a lead, so the slot the hub starts for the checkout
  // joins it even after that slot closed; and the issue the hub opened for it, so it's opened once.
  { at: "stuck.*.group", to: "group" },
  { at: "stuck.*.issue", to: "issue" },
  // The group a landed commit's slot worked in, whose lead is told of its failed runs even after that slot closed.
  { at: "runs.*.group", to: "group" },
  // A lead's asks before Follower asks was a Feature (moved once, plugin.moved): kept so the Events before replay as they did.
  { at: "groups.*.follower_requests.[].by", to: "slot", remove: "groups.*.follower_requests.[]" },
  { at: "throttle.machines.*.asked.@", to: "slot", observed: true },
  { at: "throttle.machines.*.away.[].slot", to: "slot", remove: "throttle.machines.*.away.[]", observed: true },
  { at: "throttle.machines.*.ready.[].slot", to: "slot", remove: "throttle.machines.*.ready.[]", observed: true },
  // Profiles: a reminder goes with any profile it came from.
  { at: "slots.*.reminders.[].profiles.[]", to: "profile", remove: "slots.*.reminders.[]" },
  // Skill installs.
  { at: "skillsStatus.@", to: "install", observed: true },
  // GitHub accounts.
  { at: "hub.orgs.*.login", to: "login", remove: "hub.orgs.*" },
  { at: "given.*.accounts.@", to: "login", observed: true },
  { at: "github.orgs.*.login", to: "login", remove: "github.orgs.*", observed: true },
  // Each Feature's own references, under its data on its records (shared/features.js).
  ...FEATURES.flatMap((f) => (f.references ?? []).map((r) => ({ ...r, at: `${pluginsOf(f)}.${r.at}`, ...(r.remove ? { remove: `${pluginsOf(f)}.${r.remove}` } : {}) }))),
];

// Everything else State holds, as plain data: history (who did what, kept as it was), text, times, settings.
export const DATA = [
  "seq", "imported.**",
  // History: messages, comments, links, plans, documents, Change Summaries name who and what as they were.
  "messages.**",
  "pending.*.[]", "seen.*",
  "slots.*.slot", "slots.*.updated", "slots.*.branch", "slots.*.stage.**", "slots.*.landing.**", "slots.*.ask.**", "slots.*.badges.**", "slots.*.workPrs.**", "slots.*.failed.**", "slots.*.locked.**",
  // A Kept Follower: its lead keeps it for the repo's next issue rather than closing it as it lands.
  "slots.*.keep",
  // When the slot was closed while its landing PR was still watched: it leaves State as that PR settles.
  "slots.*.closed",
  "slots.*.reminders.[].every", "slots.*.reminders.[].text",
  // Each repo's issues, by name (issues.<repo>.<slug>); an issue's id elsewhere is repo#slug.
  "issues.*.*.title", "issues.*.*.type", "issues.*.*.body", "issues.*.*.links.**", "issues.*.*.comments.**", "issues.*.*.plans.**", "issues.*.*.created", "issues.*.*.updated",
  "issues.*.*.state", "issues.*.*.closed.**", "issues.*.*.order", "issues.*.*.priority", "issues.*.*.leash",
  "groups.*.created", "groups.*.follower_requests.[].at", "groups.*.name", "groups.*.color", "groups.*.icon", "groups.*.loose",
  "docs.*.**", "changes.*.**",
  "hub.machines.[]", "hub.self", "hub.development", "hub.throttle", "hub.orgs.*.name", "hub.orgs.*.email", "hub.orgs.*.ssh",
  // Where the user's Mod sync syncs from, as their app tells the hub: a machine it names, under the hub or not.
  "hub.mod_sync.machine", "hub.mod_sync.folder",
  // The address of the hub's API as its server last recorded it (hub/moved.js).
  "hub.url",
  // The Error Watcher switched off (false); on otherwise.
  "hub.error_watch",
  // How long an agent rests, and how many Wake-ups in a row with nothing new it gets, before it's asked for its
  // handoff and shut down (hub/feature-rest.js); 0 turns either off.
  "hub.rest_after", "hub.wake_limit",
  // When a hub page last asked for a pairing code: every Coordinator shows a notification offering one.
  "pairingAsked",
  "repos.[]", "repoSettings.*.**", "repoOwn.*.**", "profiles.*.**", "skills.**", "skillsStatus.*.*.**",
  "landings.*.url", "landings.*.checkout", "landings.*.base", "landings.*.cwd", "landings.*.more", "landings.*.told.**", "landings.*.summary.**", "landings.*.during.**", "landings.*.behind", "landings.*.draft", "landings.*.resolve",
  // A push repo's Landing Queue: its Turn (since when, its step, the landing's process, what it lands with) and the
  // slots Waiting, each with when and what it lands with.
  "queues.*.turn.since", "queues.*.turn.step", "queues.*.turn.pid", "queues.*.turn.land.**", "queues.*.waiting.[].at", "queues.*.waiting.[].land.**",
  // A commit just landed, by its id, whose GitHub runs are looked at: the slot that landed it (as it was named, open or
  // not), when, and the failed runs told of.
  "runs.*.slot", "runs.*.checkout", "runs.*.base", "runs.*.since", "runs.*.told.[]",
  "stuck.*.checkout", "stuck.*.base", "stuck.*.why", "stuck.*.since",
  "throttle.machines.*.level", "throttle.machines.*.streak.**", "throttle.machines.*.below.**", "throttle.machines.*.last.**", "throttle.machines.*.lastReturn.**",
  "throttle.machines.*.asked.*.**", "throttle.machines.*.away.[].why", "throttle.machines.*.away.[].at", "throttle.machines.*.away.[].start.slot",
  "throttle.machines.*.ready.[].**",
  "given.*.at", "given.*.ok", "given.*.error", "given.*.accounts.*.**",
  "stats.*.reading.**", "stats.*.error", "stats.*.code.**",
  // When a machine's errors.log last changed, as its stats read it: the Error Watcher reads a log only after it did.
  "stats.*.errors",
  // The machine's home folder, as its stats read it: a slot's {worktree} fact is its worktree's full path there.
  "stats.*.home",
  // A mark of the Claude account it's signed in to: machines with the same one share its usage limits.
  "stats.*.claude",
  // The Error Watcher (hub/watcher.js): each error key's first sighting, how far each machine's log was read, and when
  // its agent was handed the current error.
  "errorWatch.errors.*.first", "errorWatch.errors.*.place", "errorWatch.errors.*.source", "errorWatch.errors.*.machine",
  "errorWatch.since.*", "errorWatch.handed",
  // The code the hub's server runs: its version.json.
  "server.code.**",
  "worktrees.*.[].path", "worktrees.*.[].branch", "checks.*.**",
  "agents.*.address", "agents.*.status", "agents.*.turn",
  // Whether one at rest has a program of its own still running.
  "agents.*.running",
  // What an agent whose turn failed (status error) says of it, and since when.
  "agents.*.said", "agents.*.at",
  "signIn.state", "signIn.code", "signIn.login", "signIn.error", "signIn.at", "signIn.for",
  "github.accounts.**", "github.orgs.*.name", "github.orgs.*.email", "github.orgs.*.ssh", "github.orgs.*.from",
  // Each Feature's data on its records, as it declares it (shared/features.js).
  ...FEATURES.flatMap((f) => f.fields.map((p) => `${pluginsOf(f)}.${p}`)),
];

const steps = (p) => p.split(".");

// Each place a path pattern reaches in State: { at: [concrete steps], value, key (when the step is "@") }.
function reach(node, pattern, at = []) {
  if (!pattern.length) return [{ at, value: node }];
  const [step, ...rest] = pattern;
  if (node === null || typeof node !== "object") return [];
  if (step === "[]") return Array.isArray(node) ? node.flatMap((v, i) => reach(v, rest, [...at, i])) : [];
  if (Array.isArray(node)) return [];
  if (step === "@") return Object.keys(node).map((k) => ({ at: [...at, k], value: k, key: true }));
  if (step === "*") return Object.entries(node).flatMap(([k, v]) => reach(v, rest, [...at, k]));
  return step in node ? reach(node[step], rest, [...at, step]) : [];
}

// The references in State naming what isn't there: [{ ref, at, value, remove (the steps to take out) }].
export function dangling(state) {
  const out = [];
  for (const ref of REFERENCES)
    for (const r of reach(state, steps(ref.at))) {
      if (r.value === null || r.value === undefined) continue;
      if (TARGETS[ref.to](state, r.value, r.at) !== false) continue;
      const depth = ref.remove ? steps(ref.remove).length : r.at.length;
      out.push({ ref, at: r.at, value: r.value, remove: r.at.slice(0, depth) });
    }
  return out;
}

// State with what's at `at` taken out (a key deleted, a list item spliced), copying only the path to it.
function removeAt(node, at) {
  const [step, ...rest] = at;
  if (node === null || typeof node !== "object" || !(step in node)) return node;
  if (Array.isArray(node)) return rest.length ? node.map((v, i) => (i === step ? removeAt(v, rest) : v)) : node.filter((_, i) => i !== step);
  if (rest.length) return { ...node, [step]: removeAt(node[step], rest) };
  const copy = { ...node };
  delete copy[step];
  return copy;
}

// State with what's at `at` replaced by `value` (a key renamed when `rekey`), copying only the path to it.
function setAt(node, at, value, rekey = false) {
  const [step, ...rest] = at;
  if (Array.isArray(node)) return node.map((v, i) => (i === step ? (rest.length ? setAt(v, rest, value, rekey) : value) : v));
  if (rest.length) return { ...node, [step]: setAt(node[step], rest, value, rekey) };
  if (!rekey) return { ...node, [step]: value };
  return Object.fromEntries(Object.entries(node).filter(([k]) => k !== value).map(([k, v]) => [k === step ? value : k, v]));
}

// The places a machine is named: the hub's own computer, the machines switched on, Mod sync's, and every reference.
const MACHINE_AT = ["hub.self", "hub.machines.[]", "hub.mod_sync.machine", ...REFERENCES.filter((r) => r.to === "machine").map((r) => r.at)];

// State with machine `from` named `to` everywhere it's named, keys included (`to`'s own entry, if any, giving way).
export function renameMachine(state, from, to) {
  let s = state;
  for (const at of MACHINE_AT)
    for (const r of reach(s, steps(at)).filter((x) => x.value === from)) s = setAt(s, r.at, to, r.key);
  if (s.hub?.machines) s = { ...s, hub: { ...s.hub, machines: [...new Set(s.hub.machines)] } };
  return s;
}

const key = (d) => `${JSON.stringify(d.at)}=${JSON.stringify(d.value)}`;

// State with every reference to what's gone taken out (again until none is left, as one going can take others).
// `before`: State before the Event, to tell a reference just made (refused when `strict`, unless observed) from one
// whose target just went.
export function enforce(state, before, { strict = false } = {}) {
  let s = state;
  for (let round = 0; round < 10; round++) {
    const found = dangling(s);
    if (!found.length) return s;
    if (strict && round === 0) {
      // Made by this Event: not in State before it (one that was had its target taken by this Event).
      const kept = new Set(REFERENCES.flatMap((ref) => reach(before ?? {}, steps(ref.at)).map((r) => key({ at: r.at, value: r.value }))));
      const made = found.find((d) => !d.ref.observed && !kept.has(key(d)));
      if (made) throw Object.assign(new Error(`${made.value} isn't ${NAMED[made.ref.to]} (${made.at.join(".")}).`), { refused: true, code: 2 });
    }
    // Deepest first, and list items from the end, so taking one out never moves another.
    const remove = [...new Map(found.map((d) => [JSON.stringify(d.remove), d.remove])).values()]
      .sort((a, b) => b.length - a.length || (typeof b.at(-1) === "number" ? b.at(-1) - a.at(-1) : 0));
    for (const at of remove) s = removeAt(s, at);
  }
  return s;
}

// The paths in State no declaration covers: each leaf (or empty list or object) whose path no pattern matches.
function matches(pattern, at) {
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i];
    if (p === "**") return true;
    if (i >= at.length) return false;
    if (p === "[]" ? typeof at[i] !== "number" : p === "*" || p === "@" ? typeof at[i] === "number" : p !== at[i]) return false;
  }
  return pattern.length === at.length;
}
const covers = (pattern, at) => pattern.length > at.length && matches(pattern.slice(0, at.length), at);
const DECLARED = [...DATA, ...REFERENCES.map((r) => r.at)].map(steps)
  // A key reference ("x.@") declares the keys; their values are declared apart.
  .map((p) => (p.at(-1) === "@" ? [...p.slice(0, -1), "*"] : p));

// Answers by path (list positions as one), worked out once each.
const remembered = (work) => {
  const seen = new Map();
  return (at) => {
    const k = at.map((x) => (typeof x === "number" ? "#" : `.${x}`)).join("\u0000");
    if (!seen.has(k)) seen.set(k, work(at));
    return seen.get(k);
  };
};
const below = remembered((at) => DECLARED.some((p) => p.at(-1) === "**" && matches(p, [...at, "x"])));
const declared = remembered((at) => DECLARED.some((p) => matches(p, at) || covers(p, at)));

export function undeclared(state) {
  const out = [];
  const visit = (node, at) => {
    if (at.length && below(at)) return;
    const isObj = node !== null && typeof node === "object";
    const entries = !isObj ? [] : Array.isArray(node) ? node.map((v, i) => [i, v]) : Object.entries(node);
    if (!entries.length) {
      if (at.length && !declared(at)) out.push(at.join("."));
      return;
    }
    for (const [k, v] of entries) visit(v, [...at, k]);
  };
  visit(state, []);
  return out;
}
