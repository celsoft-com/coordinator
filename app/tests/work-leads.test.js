// The hub's machine work for slots (leads starting followers, and followers landing), as the mod asks for it: each
// action goes from the mod through the hub's API to the hub, which does it on the slot's machine with real git in
// scratch homes and opens or closes the slot's space in the user's Herdr through herdr-core (a stand-in that keeps
// its terminals), by the labels the Herdr app places terminals by. The mod itself opens and closes nothing.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { makeRepo, env, slotRecord, fakeTerminals, node, MOD } from "./helpers.js";
import { resetFake, slots, hubRun, workHub, slotsOf, branches, asAgent, landSlot, ledTeam, demoSlots } from "./work-helpers.js";

beforeEach(resetFake);

test("a one-off follower whose landing leaves the main checkout behind: the record keeps its led group, is handed off, and is still retried after the follower is closed", async (t) => {
  const home = workHub(t);
  makeRepo(home, "api");
  hubRun(home, "issue", "new", "t1", "Work together", "--repos", "demo,api");
  for (const repo of ["demo", "api"]) await slots.startIssue("~/Development", { id: `${repo}#t1` }, { on: "m", group: "Team" });
  hubRun(home, "group", "lead", "Team", "api@t1");
  const checkout = join(home, "Development/repos/org/demo");
  execFileSync("sh", ["-c", "git checkout -q -b elsewhere"], { cwd: checkout, env: env(home) });
  execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "work"], { cwd: join(home, ".herdr/worktrees/demo/t1"), env: env(home) });
  const r = node(home, `const { Landings, logStore } = await import(mod + "/hub/land.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const told = [];
    const rescued = [];
    const l = new Landings(logStore(), { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null, rescue: (key) => rescued.push(key) });
    const landed = await l.land({ slot: "demo@t1" });
    // The follower closed as its landed Runbook's finish Step closes it.
    (await import(mod + "/hub/work.js")).close("demo@t1", {});
    const stuck = Object.values(hubLog().state().stuck);
    (await import("node:child_process")).execFileSync("git", ["checkout", "-q", "main"], { cwd: ${JSON.stringify(checkout)} });
    await l.watch();
    console.log(JSON.stringify({ landed, stuck, after: hubLog().state().stuck, told, rescued }));`);
  assert.equal(r.landed.checkout, "left as it was: it's on elsewhere, not main; it's retried each minute");
  assert.equal(r.stuck.length, 1);
  assert.equal(r.stuck[0].group, "team", "the group it worked in, which has a lead, kept for the slot it's handed to");
  assert.equal(r.rescued.length, 1, "handed off as it got stuck");
  assert.ok(!r.told.some((x) => /couldn't be brought up/.test(x)), r.told.join("\n"));
  assert.ok(!slotsOf(home).slots.includes("demo@t1"), "the follower closed");
  assert.deepEqual(r.after, {}, "the checkout retried after its follower closed, and current now");
  assert.ok(!r.told.some((x) => /is current again/.test(x)), "current again is routine: told to no one");
});

// finish on the bus, as the landed Runbook's finish Step runs it for a one-off follower.
const finish = (home, slot) => {
  try {
    return { out: execFileSync("node", [join(MOD, "hub/hub-run.js"), "slot", "finish"], { cwd: home, env: { ...env(home), COORD_AS_SLOT: slot }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (e) {
    return { code: e.status, err: e.stderr };
  }
};

test("a slot's finish (the landed Runbook's, for a one-off follower) closes it completely: its space's terminals ended, its worktree and landed branch removed, the slot out of State; refused while it holds uncommitted files", async (t) => {
  const home = workHub(t);
  makeRepo(home, "api");
  hubRun(home, "issue", "new", "t1", "Work together", "--repos", "demo,api");
  for (const repo of ["demo", "api"]) await slots.startIssue("~/Development", { id: `${repo}#t1` }, { on: "m", group: "Team" });
  hubRun(home, "group", "lead", "Team", "api@t1");
  const ours = (slot) => fakeTerminals(home).filter((x) => x.labels?.["coord.slot"] === slot || String(x.cwd).endsWith(`/${slot.replace("@", "/")}`));
  assert.ok(ours("demo@t1").length, "its agent runs");
  const landed = landSlot(home, "demo@t1");
  assert.equal(landed.method, "push");
  assert.deepEqual(landed.told, [], "landing alone tells no one and closes nothing: the landed Runbook does");
  assert.ok(existsSync(join(home, ".herdr/worktrees/demo/t1")));
  const path = join(home, ".herdr/worktrees/demo/t1");
  execFileSync("sh", ["-c", "echo draft > draft.txt"], { cwd: path });
  assert.match(finish(home, "demo@t1").err ?? "", /holds more than you were shown/, "uncommitted files refuse it");
  assert.ok(existsSync(path), "nothing closed");
  execFileSync("rm", [join(path, "draft.txt")]);
  const r = finish(home, "demo@t1");
  assert.equal(r.code, undefined, r.err);
  assert.ok(!existsSync(path), "its worktree removed");
  assert.ok(!branches(home).includes("t1"), "its landed branch deleted");
  assert.equal(ours("demo@t1").length, 0, "its agent ended");
  assert.ok(!slotsOf(home).slots.includes("demo@t1"), "out of State, so off the list");
  assert.deepEqual(JSON.parse(hubRun(home, "group", "Team", "--json")).slots.map((x) => x.slot), ["api@t1"]);
  assert.match(finish(home, "").err ?? "", /A slot finishes itself/, "only a slot finishes, itself");
});

test("a lead starts a follower kept or one-off: a Kept Follower stays as it lands and takes the repo's next issue, a one-off closes as it lands, so the group holds one follower of the repo", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  for (const slug of ["k1", "k2", "o1"]) hubRun(home, "issue", "new", slug, `Work ${slug}`, "--repos", "demo");
  const kept = asAgent(home, "api@lead", "start", { slug: "k1", keep: true, machine: "m" });
  assert.equal(kept.code, 0, kept.stderr);
  assert.match(kept.stdout, /^demo@k1: started on m/);
  assert.equal(slotRecord(home, "demo@k1").keep, true);
  const landed = landSlot(home, "demo@k1");
  assert.equal(landed.method, "push");
  assert.ok(existsSync(join(home, ".herdr/worktrees/demo/k1")), "a Kept Follower keeps its worktree as it lands");
  // Its Goal for k1 finished, as the land Runbook's landing finishes it (landed here outside it).
  hubRun(home, "feature", "runbook", "demo@k1", "--change", JSON.stringify({ remove: "change" }));
  // The repo's next issue, no slot named: the free Kept Follower takes it, the Goal it's on now k2's.
  const next = asAgent(home, "api@lead", "start", { slug: "k2", machine: "m" });
  assert.equal(next.code, 0, next.stderr);
  assert.match(next.stdout, /^demo@k1:/);
  assert.equal(slotRecord(home, "demo@k1").issue, "demo#k2");
  assert.deepEqual(demoSlots(home), ["demo@k1"]);
  // A one-off beside it while it's busy: a slot of its own, closed completely as it lands.
  const oneOff = asAgent(home, "api@lead", "start", { slug: "o1", machine: "m" });
  assert.equal(oneOff.code, 0, oneOff.stderr);
  assert.match(oneOff.stdout, /^demo@o1: started on m/);
  assert.deepEqual(demoSlots(home), ["demo@k1", "demo@o1"]);
  // Its landed Runbook's finish closes it as it lands for good (feature-runbook-run.test.js runs that Runbook).
  landSlot(home, "demo@o1");
  assert.equal(finish(home, "demo@o1").code, undefined);
  assert.ok(!existsSync(join(home, ".herdr/worktrees/demo/o1")));
  assert.ok(!slotsOf(home).groups.includes("o1"), "its loose group out of State with it");
  assert.deepEqual(demoSlots(home), ["demo@k1"]);
  // keep false makes it one-off again.
  hubRun(home, "issue", "start", "k2", "--keep", "no");
  assert.equal(slotRecord(home, "demo@k1").keep, null);
});

test("a slot's start with no group puts a new slot in the caller's group, addressed by its branch, never the caller's address; a group named is used instead; the answer names the group", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  hubRun(home, "group", "new", "Other");
  for (const [slug, repos] of [["more", "api"], ["elsewhere", "demo"]]) hubRun(home, "issue", "new", slug, `Work ${slug}`, "--repos", repos);
  const members = (id) => JSON.parse(hubRun(home, "group", id, "--json")).slots.map((x) => x.slot);
  // The lead's own repo, no group named: a new slot beside it in team, its address its branch's.
  const blank = asAgent(home, "api@lead", "start", { slug: "more", machine: "m" });
  assert.equal(blank.code, 0, blank.stderr);
  assert.equal(blank.stdout.trim(), "api@more: started on m, a new slot in the group team");
  assert.deepEqual(members("team"), ["api@lead", "api@more"]);
  // A group named: that one, not the caller's.
  const named = asAgent(home, "api@lead", "start", { slug: "elsewhere", group: "Other", machine: "m" });
  assert.equal(named.code, 0, named.stderr);
  assert.equal(named.stdout.trim(), "demo@elsewhere: started on m, a new slot in the group Other");
  assert.deepEqual(members("other"), ["demo@elsewhere"]);
  assert.deepEqual(members("team"), ["api@lead", "api@more"]);
  // Started again: its slot already, so nothing new said.
  assert.equal(asAgent(home, "api@lead", "start", { slug: "more", machine: "m" }).stdout.trim(), "api@more: resumed");
  // A caller State has no slot for: the default group, no group made from its address.
  hubRun(home, "issue", "new", "loose", "Work loose", "--repos", "demo");
  const ghost = asAgent(home, "demo@ghost", "start", { slug: "loose", machine: "m" });
  assert.equal(ghost.stdout.trim(), "demo@loose: started on m, a new slot in the group Default", ghost.stderr);
  assert.ok(!JSON.parse(hubRun(home, "group", "ls", "--all", "--json")).some((g) => g.id === "ghost"), "no group made from the caller's address");
});

test("a lead hands each ready task to a slot of its own: two issues of one repo started back to back, no slot named, run in parallel", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  for (const slug of ["p1", "p2"]) hubRun(home, "issue", "new", slug, `Task ${slug}`, "--repos", "demo");
  // Each a slot of its own, placed as every slot is, named for its branch.
  const slotsFor = { p1: "demo@p1", p2: "demo@p2" };
  for (const [slug, slot] of Object.entries(slotsFor)) {
    const r = asAgent(home, "api@lead", "start", { slug, machine: "m" });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^${slot}: started on m`));
  }
  assert.deepEqual(demoSlots(home), ["demo@p1", "demo@p2"]);
  const running = (slot) => fakeTerminals(home).some((x) => x.labels?.["coord.slot"] === slot);
  assert.ok(running("demo@p1") && running("demo@p2"), "both followers' agents run at once");
  assert.deepEqual(["demo@p1", "demo@p2"].map((s) => slotRecord(home, s).issue), ["demo#p1", "demo#p2"]);
});

// ledTeam's lead with nothing left of its own to do.
async function idleLead(home) {
  await ledTeam(home);
  for (const goal of ["lead", "change"]) hubRun(home, "feature", "runbook", "api@lead", "--change", JSON.stringify({ remove: goal }));
}
// An issue of the lead's own repo, put on api@lead as Feedback filed from it does (its created Goal), its agent running.
const filedFrom = (home, slug) => {
  hubRun(home, "issue", "new", slug, `Work ${slug}`, "--repos", "api");
  hubRun(home, "feature", "runbook", "api@lead", "--change", JSON.stringify({ event: "created", for: `api#${slug}`, source: "feedback" }));
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "agents.read", agents: { "api@lead": { machine: "m", address: "t5", status: "working" } } }); console.log("{}");`);
  assert.equal(slotRecord(home, "api@lead").issue, `api#${slug}`, "the lead's slot is on it");
};
const messagesOf = (home, slot) => asAgent(home, slot, "read", {}).stdout;
const HANDED = {
  "its Goal still there": () => {},
  "its Step closed as handed on": (home) => assert.equal(asAgent(home, "api@lead", "step", { close: true, note: "handed on" }).code, 0),
  "its Goal removed": (home) => assert.equal(asAgent(home, "api@lead", "step", { change: { remove: "created" } }).code, 0),
};

for (const [how, hand] of Object.entries(HANDED))
  test(`a lead whose own slot is on an issue starts it with no slot named, ${how}: a new follower in its group takes it, the lead's slot and session untouched; started again, that follower`, async (t) => {
    const home = workHub(t);
    await idleLead(home);
    filedFrom(home, "x");
    hand(home);
    const [record, messages] = [slotRecord(home, "api@lead"), messagesOf(home, "api@lead")];
    const r = asAgent(home, "api@lead", "start", { slug: "x", task: "Do x", machine: "m" });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.trim(), "api@x: started on m, a new slot in the group team");
    assert.equal(slotRecord(home, "api@x").issue, "api#x");
    assert.match(asAgent(home, "api@lead", "start", { slug: "x", machine: "m" }).stdout, /^api@x: /, "the follower on it, never a second one");
    assert.deepEqual(slotRecord(home, "api@lead"), record, "the lead's slot as it was");
    assert.equal(messagesOf(home, "api@lead"), messages, "nothing sent to the lead");
  });

test("a lead's own slot takes an issue only when named, or for the user; its free Kept Follower comes before a new one", async (t) => {
  const home = workHub(t);
  await idleLead(home);
  hubRun(home, "issue", "new", "k", "Work k", "--repos", "api");
  assert.match(asAgent(home, "api@lead", "start", { slug: "k", keep: true, machine: "m" }).stdout, /^api@k: started/);
  landSlot(home, "api@k");
  hubRun(home, "feature", "runbook", "api@k", "--change", JSON.stringify({ remove: "change" }));
  filedFrom(home, "x");
  assert.match(asAgent(home, "api@lead", "start", { slug: "x", machine: "m" }).stdout, /^api@k: /, "the free Kept Follower");
  assert.equal(slotRecord(home, "api@k").issue, "api#x");
  HANDED["its Goal removed"](home);
  filedFrom(home, "y");
  assert.match(hubRun(home, "issue", "start", "y"), /^api@lead: /, "the user's start takes the slot on it, the lead's");
  assert.match(asAgent(home, "api@lead", "start", { slug: "y", slot: "api@lead", machine: "m" }).stdout, /^api@lead: /, "named, it starts there");
  assert.deepEqual(JSON.parse(hubRun(home, "group", "team", "--json")).slots.map((x) => x.slot).sort(), ["api@k", "api@lead"], "no other slot made");
});

test("a task a lead's start gives is signed by the lead: what its new follower opens with, and the message a running one gets", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  hubRun(home, "issue", "new", "f1", "Follow", "--repos", "demo");
  const made = asAgent(home, "api@lead", "start", { slug: "f1", task: "Do the first half.", machine: "m" });
  assert.equal(made.code, 0, made.stderr);
  assert.match(made.stdout, /^demo@f1: started on m/);
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/f1/launch.json"), "utf8"));
  assert.match(launch.first, /^Your first task, from api@lead:\n\nDo the first half\./);
  const r = node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); const { runHere } = await import(mod + "/worker/coord.js");
    hubLog().append({ type: "agents.read", agents: { "demo@f1": { machine: "m", address: "t9", status: "idle" } } });
    const sent = [];
    const out = await runHere(["issue", "start", "demo#f1", "--task"], { as: "api@lead", input: "Now the second half.", methods: { send: (p) => (sent.push(p), { state: "delivered" }), admit: () => ({ held: false }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify({ ...out, sent }));`);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /demo@f1: running, given the task as a message/);
  assert.deepEqual(r.sent.map((m) => [m.to, m.message, m.from.slot]), [["demo@f1", "Now the second half.", "api@lead"]]);
});

test("a slot starting an issue in itself with a task is sent no message of its own words", async (t) => {
  const home = workHub(t);
  await ledTeam(home);
  hubRun(home, "issue", "new", "own", "Mine", "--repos", "api");
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "agents.read", agents: { "api@lead": { machine: "m", address: "t9", status: "idle" } } });`);
  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js"); const sent = [];
    const out = await runHere(["issue", "start", "api#own", "--slot", "api@lead", "--task"], { as: "api@lead", input: "Do it myself.", methods: { send: (p) => (sent.push(p.message), { state: "delivered" }), admit: () => ({ held: false }), peek: () => "", take: () => {} } });
    console.log(JSON.stringify({ ...out, sent }));`);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), "api@lead: running");
  assert.ok(!r.sent.includes("Do it myself."), r.sent.join("\n"));
});
