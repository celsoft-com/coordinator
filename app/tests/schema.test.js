// The hub's State held to its schema by the one reducer: nothing in it names what isn't there, a new reference to
// what isn't there is refused as the hub appends it, and a field the schema doesn't declare can't be added.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { MOD, scratch } from "./helpers.js";

const { apply, empty } = await import(join(MOD, "shared/state.js"));
const { openLog } = await import(join(MOD, "worker/log.js"));
const { dangling, undeclared, REFERENCES, SCHEMA } = await import(join(MOD, "shared/schema.js"));

// State with something of every kind, each naming the others.
const full = () => ({
  ...empty(),
  seq: 1,
  repos: ["org/api", "org/web"],
  hub: { machines: ["box", "far"], self: "hub", last_machine: "box", orgs: { org: { login: "me", name: "Me", email: "me@x" } }, mod_sync: { machine: "box", folder: "~/Development/repos/org/web/app/mods" } },
  github: { accounts: [{ login: "me", fp: "a", active: true }, { login: "other", fp: "b", active: false }], orgs: { org: { login: "me" } } },
  profiles: { mine: { on_for: ["*"] } },
  skills: [{ kind: "npx", source: "me/skills" }],
  skillsStatus: { "me/skills": { box: { state: "ok" }, far: { state: "ok" } } },
  groupOrder: ["other", "fix"],
  groups: {
    fix: { repos: ["api", "web"], lead: "api@fix", created: "t", follower_requests: [] },
    other: { repos: ["api"], lead: "api@other", created: "t", follower_requests: [{ repo: "web", by: "api@other", at: "t", issue: "api#fix" }] },
  },
  issues: {
    api: { fix: { title: "Fix", blocked_by: ["web#base"] } },
    web: { fix: { title: "Fix" }, base: { title: "Base" } },
  },
  docs: { api: { fix: { plan: { title: "Plan" } } } },
  changes: { api: [{ n: 1, title: "x" }], web: [{ n: 1, title: "y" }] },
  repoSettings: { api: { land: "pr" }, web: { land: "push" } },
  repoPlugins: { api: { plugins: { scripts: { items: [{ name: "deploy", approved: { path: "deploy.mjs", hash: "h", content: "c", at: "t" } }] } } }, web: { plugins: { scripts: { items: [] } } } },
  slots: {
    "api@fix": { slot: "api@fix", machine: "box", branch: "fix", issue: "api#fix", reminders: [{ every: 10, text: "Be brief.", profiles: ["mine"] }] },
    "web@fix": { slot: "web@fix", machine: "far", branch: "web-fix", issue: "web#fix" },
  },
  pending: { "api@fix": ["t"], "web@fix": ["t"] },
  seen: { "api@fix": "t", "": "t" },
  landings: { "web@fix": { url: "u", machine: "far", repo: "web", behind: true } },
  stuck: { "far:/u/web": { machine: "far", checkout: "/u/web", base: "main", why: "it has uncommitted changes (a.txt)", since: "t", slot: "web@fix", group: "fix", issue: "web#base" } },
  queues: {
    api: { turn: { slot: "api@fix", since: "t", step: "rebase", pid: null, land: { summary: "s" } }, waiting: [{ slot: "api@other", at: "t", land: { summary: "o", more: true } }] },
    web: { turn: null, waiting: [{ slot: "web@fix", at: "t", land: { summary: "w" } }] },
  },
  runs: { abc: { slot: "web@fix", group: "fix", repo: "web", machine: "far", checkout: "/u/web", base: "main", since: "t", told: [1] } },
  throttle: { machines: { box: { level: "ok", away: [{ slot: "api@fix", why: "memory", at: "t" }] }, far: { level: "ok" } } },
  given: { box: { at: "t", accounts: { me: { state: "ok" }, other: { state: "ok" } } }, far: { at: "t", accounts: {} } },
  checks: { box: { problems: [{ id: "gh", level: "warn", say: "x", fix: "y", cmd: null }], github: null, at: 1 }, hub: { problems: [], github: "me", at: 1 } },
  stats: { box: { errors: "t", reading: { memory: { total: 16, available: 4 }, swap: 0, load: { now: 1.5, cores: 8 } }, code: { version: 34, hashes: { mod: "m", shared: "s", worker: "w", hub: "h" } } }, far: { error: "out of reach" } },
  server: { code: { version: 34, hashes: { mod: "m", shared: "s", worker: "w", hub: "h" } } },
  signIn: { state: "waiting", code: "AB12-CD34", login: null, error: null, at: 1 },
  worktrees: { box: [{ repo: "org/api", path: "/u/elsewhere/spike", branch: "spike" }, { repo: "org/web", path: "/u/x", branch: null }], far: [{ repo: "org/web", path: "/u/y", branch: "y" }] },
  agents: { "api@fix": { machine: "box", address: "box/t1", status: "working" }, "web@fix": { machine: "far", address: "far/t2", status: "idle" } },
  errorWatch: {
    slot: "web@fix",
    since: { hub: "t", box: "0", far: "t" },
    errors: { k1: { issue: "web#fix", first: "t", place: "hub", source: "agents", machine: "hub" }, k2: { issue: "web#base", first: "t", place: "mod", source: "panel", machine: null } },
    queue: ["web#base", "web#fix"],
    current: "web#fix",
    handed: "t",
  },
});
let seq = 1;
// An Event as the hub appends it under the schema (marked), applied as the hub does (strict) or as a copy replays it.
const next = (s, event, strict = true) => apply(s, { ...event, seq: s.seq + 1, at: `t${seq++}`, schema: SCHEMA }, { strict });

test("the State of every kind used here names only what's there, and declares every field it holds", () => {
  assert.deepEqual(dangling(full()), []);
  assert.deepEqual(undeclared(full()), []);
  for (const r of REFERENCES) assert.ok(r.at && r.to, `${r.at} names what it refers to`);
});

test("a repo off the hub's list takes everything naming it: from issues and groups (their lead and requests), its slots and their messages and landings, its settings and history", () => {
  const s = next(full(), { type: "repos.set", repos: ["org/api"] });
  assert.deepEqual(Object.keys(s.issues), ["api"], "its issues go with it");
  assert.deepEqual(s.issues.api.fix.blocked_by, [], "and what waited on them stops waiting");
  assert.deepEqual(Object.keys(s.docs), ["api"]);
  assert.deepEqual(s.groups.fix.repos, ["api"]);
  assert.equal(s.groups.fix.lead, "api@fix", "its lead was another repo's slot");
  assert.deepEqual(s.groups.other.follower_requests, []);
  assert.deepEqual(Object.keys(s.slots), ["api@fix"]);
  assert.deepEqual(Object.keys(s.pending), ["api@fix"]);
  assert.deepEqual(Object.keys(s.landings), []);
  assert.deepEqual(Object.keys(s.queues), ["api"], "its Landing Queue");
  assert.deepEqual(Object.keys(s.changes), ["api"]);
  assert.deepEqual(Object.keys(s.repoSettings), ["api"]);
  assert.deepEqual(Object.keys(s.repoPlugins), ["api"], "its Features' data, its managed scripts");
  assert.deepEqual(dangling(s), []);
  const lead = next(full(), { type: "repos.set", repos: ["org/web"] });
  assert.ok(!lead.groups.fix.lead, "a group's lead goes with its repo");
  assert.deepEqual(lead.groups.other.follower_requests, [], "and the asks of a lead that went");
  assert.deepEqual(lead.throttle.machines.box.away, [], "an agent waiting to come back, gone with its slot");
});

test("a Feature's data on a repo: changed only for a repo on the hub's list, and only with what the Feature declares", () => {
  const propose = { name: "web-up", path: "up.sh", content: "echo up", hash: "a".repeat(64), by: "web@fix" };
  let s = next(full(), { type: "plugin.changed", feature: "scripts", repo: "web", change: { propose }, by: null });
  assert.deepEqual(s.repoPlugins.web.plugins.scripts.items.map((x) => [x.name, x.proposed.path]), [["web-up", "up.sh"]]);
  assert.deepEqual(undeclared(s), []);
  assert.throws(() => next(full(), { type: "plugin.changed", feature: "scripts", repo: "nope", change: { propose }, by: null }), /There's no repo nope/);
  assert.throws(() => next(s, { type: "plugin.changed", feature: "scripts", repo: "web", change: { approve: { name: "web-up", hash: "b".repeat(64) } }, by: null }), /changed since it was shown/);
  s = next(s, { type: "plugin.changed", feature: "scripts", repo: "web", change: { approve: { name: "web-up", hash: "a".repeat(64) } }, by: null });
  assert.equal(s.repoPlugins.web.plugins.scripts.items[0].approved.content, "echo up");
});

test("a machine removed, a profile deleted, an install removed, an account signed out: each takes what named it", () => {
  let s = next(full(), { type: "machine.removed", machine: "box" });
  assert.equal(s.slots["api@fix"].machine, undefined);
  assert.equal(s.hub.last_machine, undefined);
  assert.deepEqual(Object.keys(s.throttle.machines), ["far"]);
  assert.deepEqual(Object.keys(s.given), ["far"]);
  assert.deepEqual(Object.keys(s.skillsStatus["me/skills"]), ["far"]);
  s = next(full(), { type: "machine.removed", machine: "far" });
  assert.deepEqual(Object.keys(s.landings), [], "a landing watched on it");

  s = next(full(), { type: "profile.saved", name: "mine", profile: null });
  assert.deepEqual(s.slots["api@fix"].reminders, [], "its reminders stop");

  s = next(full(), { type: "skills.set", installs: [] });
  assert.deepEqual(s.skillsStatus, {});

  s = next(full(), { type: "github.read", github: { accounts: [{ login: "other", fp: "b", active: true }], orgs: {} } });
  assert.deepEqual(s.hub.orgs, {}, "an org's choice of a signed-out account");
  assert.deepEqual(Object.keys(s.given.box.accounts), ["other"]);
});

test("a stuck checkout outlives the slot whose landing left it (a one-off follower closes as it lands), and goes with its machine", () => {
  let s = next(full(), { type: "group.saved", name: "fix", group: { ...full().groups.fix, repos: ["api"] } });
  assert.deepEqual(Object.keys(s.stuck), ["far:/u/web"], "still retried");
  assert.equal(s.stuck["far:/u/web"].slot, undefined, "naming no slot now");
  s = next(full(), { type: "machine.removed", machine: "far" });
  assert.deepEqual(s.stuck, {}, "gone with its machine");
  assert.throws(() => next(full(), { type: "watch.put", kind: "stuck", key: "x", value: { machine: "nope", checkout: "/x", base: "main", why: "w", since: "t", slot: null } }), /nope/);
});

test("a landed commit whose runs are looked at outlives the slot that landed it, and goes with its repo or machine; its group gone, it names none", () => {
  const closed = next(full(), { type: "group.saved", name: "fix", group: { ...full().groups.fix, repos: ["api"] } });
  assert.deepEqual([closed.slots["web@fix"], closed.runs], [undefined, full().runs]);
  assert.equal(next(full(), { type: "group.saved", name: "fix", group: null }).runs.abc.group, undefined);
  assert.deepEqual(next(full(), { type: "machine.removed", machine: "far" }).runs, {});
  assert.deepEqual(next(full(), { type: "repos.set", repos: ["org/api"] }).runs, {});
  assert.throws(() => next(full(), { type: "watch.put", kind: "runs", key: "x", value: { ...full().runs.abc, machine: "nope" } }), /nope isn't a machine/);
});

test("a stuck checkout's led group and the issue opened for it go with them, the record kept; a new one naming what isn't there is refused", () => {
  let s = next(full(), { type: "group.saved", name: "fix", group: null });
  assert.equal(s.stuck["far:/u/web"].group, undefined, "its group gone");
  s = next(full(), { type: "issue.saved", repo: "web", slug: "base", issue: null });
  assert.equal(s.stuck["far:/u/web"].issue, undefined, "its issue gone");
  assert.equal(s.stuck["far:/u/web"].checkout, "/u/web", "still retried");
  const put = (value) => next(full(), { type: "watch.put", kind: "stuck", key: "x", value: { machine: "far", checkout: "/x", base: "main", why: "w", since: "t", ...value } });
  assert.throws(() => put({ group: "nope" }), /a group/);
  assert.throws(() => put({ issue: "web#nope" }), /an issue/);
});

test("a slot moved into another group: its record names the group, which it leads only there; the group it led loses it as lead, and that group gone, it's back in its own", () => {
  let s = next(full(), { type: "slot.set", slot: "api@other", fields: { group: "fix" }, at: "t" });
  assert.equal(s.slots["api@other"].group, "fix");
  assert.ok(!s.groups.other.lead, "the group it led has no lead now");
  assert.throws(() => next(s, { type: "group.saved", name: "other", group: { ...s.groups.other, lead: "api@other" } }), /api@other isn't one of the group's own slots \(groups\.other\.lead\)/, "it leads the group it left no more");
  s = next(s, { type: "group.saved", name: "fix", group: { ...s.groups.fix, lead: "api@other" } });
  assert.equal(s.groups.fix.lead, "api@other", "it may lead the group it's in");
  s = next(s, { type: "group.saved", name: "fix", group: null });
  assert.equal(s.slots["api@other"].group, undefined, "its group gone: back in its own");
  assert.deepEqual(s.groupOrder, ["other"], "and out of the groups' order");
  assert.throws(() => next(full(), { type: "groups.ordered", order: ["nope"] }), /nope isn't a group \(groupOrder\.0\)/);
  assert.throws(() => next(full(), { type: "slot.set", slot: "api@other", fields: { group: "nope" }, at: "t" }), /nope isn't a group \(slots\.api@other\.group\)/);
});

test("the Error Watcher's record: its slot goes with its repo, an error's sighting and its place in the queue with the issue, a log read with its machine; a new reference to what isn't there is refused", () => {
  let s = next(full(), { type: "repos.set", repos: ["org/api"] });
  assert.equal(s.errorWatch.slot, undefined, "its slot, off the list with its repo");
  s = next(full(), { type: "machine.removed", machine: "far" });
  assert.deepEqual(Object.keys(s.errorWatch.since), ["hub", "box"]);
  const gone = { ...full(), issues: { ...full().issues, web: { fix: full().issues.web.fix } } };
  const put = next(gone, { type: "errorWatch.set", change: { handed: "t2" } });
  assert.deepEqual(Object.keys(put.errorWatch.errors), ["k1"], "a sighting whose issue went");
  assert.deepEqual(put.errorWatch.queue, ["web#fix"]);
  assert.throws(() => next(full(), { type: "errorWatch.set", change: { current: "nothing" } }), /an issue/);
  assert.throws(() => next(full(), { type: "errorWatch.set", change: { slot: "api@nowhere" } }), /a slot of a group/);
  assert.throws(() => next(full(), { type: "errorWatch.set", change: { seen: "t" } }), /declare|undeclared|schema/i);
});

test("a machine renamed (the hub's own computer, as this computer was once named \"this computer\") is renamed everywhere it's named, dropping nothing", () => {
  const before = full();
  const s = next(before, { type: "machine.renamed", from: "box", to: "local" });
  assert.equal(s.slots["api@fix"].machine, "local");
  assert.equal(s.hub.last_machine, "local");
  assert.deepEqual(s.hub.machines, ["local", "far"]);
  assert.equal(s.hub.mod_sync.machine, "local");
  assert.equal(s.agents["api@fix"].machine, "local");
  for (const at of ["throttle.machines", "given", "worktrees", "checks", "stats"]) {
    const map = at.split(".").reduce((o, k) => o[k], s);
    assert.ok("local" in map && !("box" in map), `${at} keyed by its new name`);
  }
  assert.deepEqual(Object.keys(s.skillsStatus["me/skills"]).sort(), ["far", "local"]);
  assert.deepEqual(s.stats.local, before.stats.box, "what it held kept whole");
  assert.deepEqual(dangling(s), [], "nothing names what isn't there");
  // The hub's own computer, by its new name: self follows, and a name already on the list isn't listed twice.
  const self = next({ ...full(), hub: { ...full().hub, machines: ["hub", "box"] } }, { type: "machine.renamed", from: "hub", to: "box" });
  assert.equal(self.hub.self, "box");
  assert.deepEqual(self.hub.machines, ["box"]);
});

test("each machine's worktrees and setup check as the hub read them: a repo off the list takes its own worktrees, a machine removed takes all of its, one read naming what isn't there is dropped", () => {
  let s = next(full(), { type: "repos.set", repos: ["org/api"] });
  assert.deepEqual(s.worktrees, { box: [{ repo: "org/api", path: "/u/elsewhere/spike", branch: "spike" }], far: [] });
  s = next(full(), { type: "machine.removed", machine: "box" });
  assert.deepEqual(Object.keys(s.worktrees), ["far"]);
  assert.deepEqual(Object.keys(s.checks), ["hub"], "its setup check with it; the hub's own computer keeps its");
  assert.deepEqual(Object.keys(s.stats), ["far"], "and its reading, the code it ran with it");
  s = next(full(), { type: "server.code", code: { version: 35, hashes: { mod: "n" } } });
  assert.deepEqual(s.server.code, { version: 35, hashes: { mod: "n" } }, "the code the hub's server runs, taken under the schema");
  s = next(full(), { type: "stats.read", machine: "gone", stats: { error: "x" } });
  assert.ok(!("gone" in s.stats), "a reading of a machine agents don't run on is dropped");
  s = next(full(), { type: "worktrees.read", machine: "far", worktrees: [{ repo: "org/gone", path: "/u/z", branch: "z" }, { repo: "org/web", path: "/u/y", branch: "y" }] });
  assert.deepEqual(s.worktrees.far, [{ repo: "org/web", path: "/u/y", branch: "y" }], "read from a machine: dropped, never refused");
  s = next(full(), { type: "worktrees.read", machine: "gone", worktrees: [] });
  assert.ok(!("gone" in s.worktrees), "a machine agents don't run on keeps none");
});

test("as the hub appends: a new reference to what isn't there is refused (what's read from the world is dropped), and so is a field the schema doesn't declare", () => {
  const refused = (event, why) => assert.throws(() => next(full(), event), why);
  refused({ type: "slot.set", slot: "api@fix", fields: { machine: "gone" }, at: "t" }, /gone isn't a machine agents run on \(slots\.api@fix\.machine\)/);
  refused({ type: "issue.saved", repo: "nope", slug: "new", issue: { title: "New" } }, /nope isn't a repo on the hub's list \(issues\.nope\)/);
  refused({ type: "watch.put", kind: "queues", key: "nope", value: { turn: null, waiting: [] } }, /nope isn't a repo on the hub's list \(queues\.nope\)/);
  refused({ type: "watch.put", kind: "queues", key: "api", value: { turn: { slot: "nope@fix", since: "t", step: "landing", pid: 1, land: {} }, waiting: [] } }, /nope@fix isn't a slot of a group \(one of its repos\) \(queues\.api\.turn\.slot\)/);
  refused({ type: "watch.put", kind: "queues", key: "api", value: { turn: null, waiting: [], extra: 1 } }, /queues\.api\.extra/);
  refused({ type: "message.sent", message: { at: "t", from: { slot: null }, to: "nope@fix", message: "hi", state: "queued" } }, /nope@fix isn't a slot of a group/);
  refused({ type: "slot.set", slot: "web@other", fields: { machine: "box" }, at: "t" }, /web@other isn't a slot of a group \(one of its repos\) \(slots\.web@other\)/);
  refused({ type: "issue.saved", repo: "api", slug: "new", issue: { title: "New", group: "fix" } }, /issues\.api\.new\.group/);
  refused({ type: "slot.set", slot: "api@fix", fields: { issue: "web#nope" }, at: "t" }, /web#nope isn't an issue \(repo#name\) \(slots\.api@fix\.issue\)/);
  refused({ type: "slot.set", slot: "api@fix", fields: { issue: "fix" }, at: "t" }, /fix isn't an issue \(repo#name\)/);
  refused({ type: "hub.settings", change: { orgs: { org: { login: "stranger" } } } }, /stranger isn't a GitHub account signed in on the hub/);
  refused({ type: "group.saved", name: "fix", group: { ...full().groups.fix, lead: "api@other" } }, /api@other isn't one of the group's own slots \(groups\.fix\.lead\)/);
  refused({ type: "slot.set", slot: "api@fix", fields: { colour: "red" }, at: "t" }, /State would hold slots\.api@fix\.colour, which its schema \(schema\.js\) doesn't declare/);
  const read = next(full(), { type: "throttle.saved", throttle: { machines: { gone: { level: "ok" }, box: { level: "ok" } } } });
  assert.deepEqual(Object.keys(read.throttle.machines), ["box"], "read from the machines: dropped, not refused");
});

test("replaying what was written never refuses: a reference to what's gone is taken out, an unknown field kept", () => {
  const s = next(full(), { type: "slot.set", slot: "api@fix", fields: { machine: "gone", colour: "red" }, at: "t" }, false);
  assert.equal(s.slots["api@fix"].machine, undefined);
  assert.equal(s.slots["api@fix"].colour, "red");
});

test("State from before the schema with references to what's gone is put right by the next Event, never refused for it", () => {
  const old = { ...full(), given: { ...full().given, gone: { at: "t", accounts: {} } }, slots: { ...full().slots, "api@fix": { ...full().slots["api@fix"], machine: "gone" } } };
  const s = next(old, { type: "message.seen", slot: "api@fix", at: "t2" });
  assert.equal(s.slots["api@fix"].machine, undefined);
  assert.ok(!("gone" in s.given));
  assert.deepEqual(dangling(s), []);
});

test("what the hub's own processes write is declared: a throttle as it saves itself, an account's scopes and the sign-in granting them; the old github_received only goes", async () => {
  const { Throttles } = await import(join(MOD, "worker/throttle.js"));
  const all = new Throttles({ level: "soft", asked: {}, away: [], ready: [], streak: { mark: "soft", count: 2 }, below: 3, last: 4, lastReturn: 5 }, { self: "hub", hc: () => "", tell: () => {}, user: () => {}, on: () => {}, agents: () => [], readings: () => ({}), save: () => {} });
  const s = next({ ...full(), github: { accounts: [{ login: "me", fp: "a", active: true, scopes: ["repo", "workflow"] }], orgs: {} }, signIn: { state: "done", code: null, login: "me", error: null, at: 1, for: "me" } }, { type: "throttle.saved", throttle: all.saved() });
  assert.deepEqual(undeclared(s), []);
  // A hub that kept it from an older version: taken out, never written again.
  const old = { ...full(), hub: { ...full().hub, github_received: ["me"] } };
  assert.ok(!("github_received" in next(old, { type: "hub.settings", change: { github_received: null } }).hub));
  assert.throws(() => next(full(), { type: "hub.settings", change: { github_received: ["me"] } }), /github_received/);
  assert.deepEqual(s.throttle.machines.hub.streak, { mark: "soft", count: 2 }, "the hub's own computer's, kept");
});

test("Events from before the schema replay exactly as the hub applied them: an issue saved before its repo was listed keeps its repos", (t) => {
  // The log as an older hub wrote it: the issue first, the repo list after (no schema mark on either).
  const old = [
    { seq: 1, at: "t1", type: "issue.saved", slug: "fix", issue: { title: "Fix", repos: ["api"] } },
    { seq: 2, at: "t2", type: "slot.set", slot: "api@fix", fields: { machine: "box" }, at: "t2" },
    { seq: 3, at: "t3", type: "repos.set", repos: ["org/api"] },
    { seq: 4, at: "t4", type: "hub.settings", change: { machines: ["box"] } },
  ];
  const replayed = old.reduce((s, e) => apply(s, e), empty());
  assert.deepEqual(replayed.issues.fix.repos, ["api"]);
  assert.equal(replayed.slots["api@fix"].machine, "box");
  // The hub appending under the schema now: nothing it named is gone, so nothing is taken.
  const dir = join(scratch(t), "log");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "events.jsonl"), old.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const log = openLog(dir);
  // The groups made from what was there (as hubLog does once), so the slot is still one.
  log.append({ type: "groups.made" });
  log.append({ type: "issues.split" });
  log.append({ type: "message.seen", slot: "api@fix", at: "t5" });
  assert.deepEqual(log.state().issues.api.fix.title, "Fix");
  assert.equal(log.state().slots["api@fix"].machine, "box");
  assert.ok(log.after(4)[0].schema, "marked as appended under the schema");
  assert.deepEqual(openLog(dir).state(), log.state(), "replayed the same");
});

test("each slot's agent as the hub read it: a machine removed takes its agents, a repo off the list takes its slots', and one read naming what isn't there is dropped", () => {
  let s = next(full(), { type: "machine.removed", machine: "box" });
  assert.deepEqual(Object.keys(s.agents), ["web@fix"]);
  s = next(full(), { type: "repos.set", repos: ["org/web"] });
  assert.deepEqual(Object.keys(s.agents), ["web@fix"]);
  s = next(full(), { type: "agents.read", agents: { "api@fix": { machine: "gone", address: "gone/t1", status: "working" }, "nope@fix": { machine: "box", address: "box/t3", status: "idle" }, "web@fix": { machine: "far", address: "far/t2", status: "working" } } });
  assert.deepEqual(s.agents, { "web@fix": { machine: "far", address: "far/t2", status: "working" } }, "read from herdr-core: dropped, never refused");
});

test("where Mod sync syncs from, as the user's app tells the hub: kept as given, its repo worked out from where the hub keeps its repos on that machine", async () => {
  const { modSyncOf, modSyncMachine } = await import(join(MOD, "shared/derive.js"));
  // A main checkout under the hub's development folder.
  assert.deepEqual(modSyncOf(full()), { machine: "box", folder: "~/Development/repos/org/web/app/mods", repo: "org/web" });
  assert.equal(modSyncMachine(full(), "web"), "box");
  assert.equal(modSyncMachine(full(), "org/web"), "box");
  assert.equal(modSyncMachine(full(), "api"), null, "another repo: no machine of its own");
  const at = (folder, more = {}) => modSyncOf({ ...full(), hub: { ...full().hub, mod_sync: { machine: "box", folder }, ...more } })?.repo ?? null;
  assert.equal(at("/u/Development/repos/org/web/app/mods"), "org/web", "the same checkout, its path absolute");
  assert.equal(at("~/.herdr/worktrees/api/herdr-mod/app/mods"), "org/api", "a slot's worktree");
  assert.equal(at("/u/elsewhere/spike/app/mods"), "org/api", "another worktree the hub read on that machine");
  assert.equal(at("~/Code/repos/org/web/app/mods", { development: "~/Code" }), "org/web", "the hub's own development folder");
  assert.equal(at("~/somewhere/app/mods"), null, "in none of the hub's repos");
  assert.equal(modSyncOf({ ...full(), hub: { ...full().hub, mod_sync: null } }), null, "not told");
  // A machine that isn't under the hub is kept as told: it's where Mod sync syncs from all the same.
  const s = next(full(), { type: "hub.settings", change: { mod_sync: { machine: "laptop", folder: "~/Development/repos/org/web/app/mods" } } });
  assert.deepEqual(s.hub.mod_sync, { machine: "laptop", folder: "~/Development/repos/org/web/app/mods" });
});

test("groups made once from the slots and issues of before them: every slot and issue kept, an issue's lead and its asks moved onto its group", () => {
  const old = {
    ...empty(), seq: 1, repos: ["org/api", "org/web", "org/db"], hub: { machines: ["box"] },
    issues: {
      fix: { title: "Fix", repos: ["api", "web"], lead: "api", follower_requests: [{ repo: "db", by: "api@fix", at: "t" }], created: "c" },
      done: { title: "Done", repos: ["db"], state: "closed" },
      spike: { title: "Spike", repos: ["web"] },
    },
    slots: { "api@fix": { slot: "api@fix", machine: "box" }, "web@fix": { slot: "web@fix" }, "db@done": { slot: "db@done" } },
    pending: { "web@fix": ["t"] },
  };
  const s = apply(old, { type: "groups.made", seq: 2, at: "t1", schema: 2 });
  assert.deepEqual(s.groups.fix, { repos: ["api", "web"], lead: "api@fix", created: "c", follower_requests: [{ repo: "db", by: "api@fix", at: "t", issue: "fix" }] });
  assert.deepEqual(s.groups.done.repos, ["db"], "a closed issue's slot keeps its group");
  assert.deepEqual(s.groups.spike.repos, ["web"], "an open issue not started gets its group");
  assert.deepEqual(Object.keys(s.slots).sort(), ["api@fix", "db@done", "web@fix"]);
  assert.deepEqual(s.slots["api@fix"], { slot: "api@fix", machine: "box", branch: "fix", issue: "fix" }, "on the branch it had, working on its issue");
  assert.equal(s.issues.fix.group, "fix");
  assert.ok(!("lead" in s.issues.fix) && !("follower_requests" in s.issues.fix), "lead and asks are the group's now");
  assert.deepEqual(s.pending, old.pending);
  assert.deepEqual(apply(s, { type: "groups.made", seq: 3, at: "t2", schema: 2 }).groups, s.groups, "made once");
  // Then split per repo, as the log does next: nothing dangles, nothing undeclared.
  const split = next(s, { type: "issues.split" });
  assert.deepEqual(dangling(split), []);
  assert.deepEqual(undeclared(split), []);
});

test("issues split once into one list per repo: an issue on several repos becomes one in each, its history and documents with each; every reference to it names the copy in its own repo", () => {
  const old = {
    ...empty(), seq: 1, repos: ["org/api", "org/web"], hub: { machines: ["box"] },
    groups: { fix: { repos: ["api", "web"], lead: "api@fix", created: "c", follower_requests: [{ repo: "web", by: "api@fix", at: "t", issue: "fix" }] }, "error-watch": { repos: ["web"], created: "c", follower_requests: [] } },
    issues: {
      fix: { title: "Fix", repos: ["api", "web"], group: "fix", comments: [{ by: "the user", at: "t", text: "go" }], blocked_by: ["base"] },
      base: { title: "Base", repos: ["web"], group: "fix", state: "closed", closed: { at: "t", how: "landed" } },
      "error-x": { title: "Error", repos: ["web"], group: "error-watch" },
      orphan: { title: "Old", repos: [] },
    },
    docs: { fix: { plan: { title: "Plan", versions: [{ n: 1 }] } } },
    slots: { "api@fix": { slot: "api@fix", machine: "box", issue: "fix", landing: { state: "landed", issue: "fix" } }, "web@fix": { slot: "web@fix", issue: "fix" }, "web@error-watch": { slot: "web@error-watch", issue: "error-x" } },
    errorWatch: { slot: "web@error-watch", errors: { k: { issue: "error-x", first: "t" } }, queue: ["error-x"], current: "error-x" },
  };
  const s = next(old, { type: "issues.split" });
  assert.deepEqual(Object.keys(s.issues).sort(), ["api", "web"], "one with no repo left goes");
  assert.deepEqual(Object.keys(s.issues.api), ["fix"]);
  assert.deepEqual(Object.keys(s.issues.web).sort(), ["base", "error-x", "fix"]);
  for (const r of ["api", "web"]) {
    assert.deepEqual(s.issues[r].fix.comments, [{ by: "the user", at: "t", text: "go" }], `${r}'s copy keeps its history`);
    assert.ok(!("repos" in s.issues[r].fix) && !("group" in s.issues[r].fix));
  }
  assert.deepEqual(s.issues.api.fix.blocked_by, ["web#base"], "what it waits on, in the repo that has it");
  assert.deepEqual(s.docs, { api: { fix: old.docs.fix }, web: { fix: old.docs.fix } });
  assert.equal(s.slots["api@fix"].issue, "api#fix");
  assert.equal(s.slots["api@fix"].landing.issue, "api#fix");
  assert.equal(s.slots["web@fix"].issue, "web#fix");
  assert.equal(s.groups.fix.follower_requests[0].issue, "api#fix", "an ask, the lead's repo's copy");
  assert.deepEqual([s.errorWatch.errors.k.issue, s.errorWatch.queue, s.errorWatch.current], ["web#error-x", ["web#error-x"], "web#error-x"]);
  assert.deepEqual(dangling(s), []);
  assert.deepEqual(undeclared(s), []);
  assert.deepEqual(next(s, { type: "issues.split" }).issues, s.issues, "split once");
});
