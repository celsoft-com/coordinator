import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { MOD } from "./helpers.js";

const { issuesOf, issueOf, groupOf, groupsOf, groupNameOf } = await import(join(MOD, "shared/derive.js"));
const { apply } = await import(join(MOD, "shared/state.js"));

// Herdr interrupts a draw that runs too long, showing the last one that worked: views ask for the issues many times a
// draw (each unstarted repo's row, each part of an issue's detail), so they're worked out once per State.
test("the issues are worked out once per State, and again after each Event", () => {
  const issue = (title) => ({ title, created: "2026-12-01T00:00:00Z", updated: "2026-12-01T00:00:00Z", priority: 2 });
  let state = { seq: 1, issues: { app: Object.fromEntries(Array.from({ length: 100 }, (_, n) => [`i${n}`, issue(`Issue ${n}`)])) } };
  const first = issuesOf(state, { all: true });
  assert.equal(issuesOf(state, { all: true }), first);
  assert.equal(first.length, 100);
  assert.notEqual(issuesOf(state), first);
  assert.equal(issuesOf(state), issuesOf(state));

  state = apply(state, { seq: 2, type: "issue.saved", repo: "app", slug: "new", issue: issue("New") });
  const after = issuesOf(state, { all: true });
  assert.notEqual(after, first);
  assert.equal(after.length, 101);
  assert.ok(after.some((i) => i.slug === "new" && i.title === "New"));
});

// A group's dialog asks for its group (its slots, each issue they work on) as it draws, and the panel for every
// group: each group and issue is worked out once per State, the default group's dozens of slots and issues included.
test("a group and an issue are worked out once per State, and again after each Event", () => {
  const issue = (title) => ({ title, created: "2026-12-01T00:00:00Z", updated: "2026-12-01T00:00:00Z", priority: 2 });
  const slots = Object.fromEntries(Array.from({ length: 80 }, (_, n) => [`app@s${n}`, { machine: "m", issue: `app#i${n}` }]));
  const groups = { default: { name: "Default", repos: [] }, ...Object.fromEntries(Array.from({ length: 80 }, (_, n) => [`s${n}`, { loose: true, repos: ["app"] }])) };
  let state = { seq: 1, slots, groups, issues: { app: Object.fromEntries(Array.from({ length: 80 }, (_, n) => [`i${n}`, issue(`Issue ${n}`)])) } };
  const g = groupOf(state, "default");
  assert.equal(g.slots.length, 80);
  assert.equal(g.issues.length, 80);
  assert.equal(groupOf(state, "default"), g, "the same group again for the same State");
  assert.equal(issueOf(state, "app#i3"), issueOf(state, "app#i3"), "the same issue again for the same State");
  assert.equal(issueOf(state, "app#i3").slots[0].slot, "app@s3", "an issue finds its repo's slot on it");
  assert.equal(groupsOf(state)[0], g, "the panel's groups are the same ones");
  state = apply(state, { seq: 2, type: "issue.saved", repo: "app", slug: "i3", issue: issue("Renamed") });
  assert.notEqual(groupOf(state, "default"), g);
  assert.equal(groupOf(state, "default").issues.find((i) => i.slug === "i3").title, "Renamed");
  assert.equal(issueOf(state, "app#i3").title, "Renamed");
});

// The default group made once on every hub: the one-slot groups the tracks before groups became (named for their
// issue, no lead, no asks) fold into it, each kept as a loose group so its slot's address, branch, worktree, machine
// and issue stay; a group the user made, one of several repos or with a lead, and the Error Watcher's stay as they are.
test("the default group is made once, the loose slots folded into it with nothing they hold changed; the rest stay", () => {
  const slot = (machine) => ({ machine, branch: null, properties: [], badges: [] });
  const before = {
    seq: 1, imported: ["groups"], repos: ["org/coordinator", "org/api"],
    issues: { "fix-a": { title: "A", repos: ["coordinator"], group: "fix-a" }, "fix-b": { title: "B", repos: ["coordinator"], group: "fix-b" }, both: { title: "Both", repos: ["coordinator", "api"], group: "both" }, led: { title: "Led", repos: ["api"], group: "led" }, "error-x": { title: "E", repos: ["coordinator"], group: "error-watch" } },
    groups: {
      "fix-a": { repos: ["coordinator"], lead: null, created: "t", follower_requests: [] },
      "fix-b": { repos: ["coordinator"], lead: null, created: "t", follower_requests: [] },
      both: { repos: ["coordinator", "api"], lead: null, created: "t", follower_requests: [] },
      led: { repos: ["api"], lead: "api@led", created: "t", follower_requests: [] },
      mine: { name: "Mine", repos: ["api"], lead: null, created: "t", follower_requests: [] },
      "error-watch": { repos: ["coordinator"], lead: null, created: "t", follower_requests: [] },
    },
    slots: { "coordinator@fix-a": slot("mini"), "coordinator@fix-b": slot("laptop"), "coordinator@error-watch": slot("mini") },
    agents: { "coordinator@fix-a": { machine: "mini", address: "mini/t1", status: "working" } },
    errorWatch: { slot: "coordinator@error-watch" },
  };
  const after = apply(before, { seq: 2, at: "now", type: "groups.defaulted" });
  assert.deepEqual(Object.keys(after.groups).filter((id) => after.groups[id].loose).sort(), ["fix-a", "fix-b"], "only the one-slot groups named for their issue");
  assert.deepEqual(after.groups.default, { name: "Default", repos: [], lead: null, created: "now", follower_requests: [] });
  assert.deepEqual([after.slots, after.agents, after.issues], [before.slots, before.agents, before.issues], "every slot, running agent and issue as it was");
  assert.deepEqual(groupOf(after, "default").slots.map((x) => [x.slot, x.group, x.machine, x.status]), [["coordinator@fix-a", "fix-a", "mini", "working"], ["coordinator@fix-b", "fix-b", "laptop", "stopped"]]);
  assert.deepEqual(groupsOf(after).map((g) => g.id), ["default", "both", "error-watch", "fix-a", "fix-b", "led", "mine"], "the default group first, the rest by name");
  assert.equal(groupNameOf(after, "fix-a"), "Default", "a loose slot shows under the default group");
  assert.equal(apply(after, { seq: 3, at: "later", type: "groups.defaulted" }).groups.default.created, "now", "made once");
});

test("a slot's messages leave out the reminders a hub recorded before it stopped recording them", async () => {
  const { messagesOf } = await import(join(MOD, "shared/derive.js"));
  const state = { messages: [
    { at: "a", from: { slot: null }, to: "demo@t1", message: "Reminder (your all profile, every 10 turns): Be succinct.", state: "delivered", reminder: true },
    { at: "b", from: { slot: null }, to: "demo@t1", message: "Hello", state: "delivered" },
  ] };
  assert.deepEqual(messagesOf(state, { slot: "demo@t1" }).map((m) => m.message), ["Hello"]);
});
