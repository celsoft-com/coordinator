// Groups on a hub: the user makes and names a group, puts repos in it (each repo's slot on a branch of its own), makes
// one slot its lead (the rest follow it, each told in its brief), and has it take on issues, one or more.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scratch, makeHub, makeRepo, startSlot, takeOn, coord, json, node, sh, keepProfile, slotRecord } from "./helpers.js";

const land = (home, cwd) =>
  node(home, `const { Landings } = await import(mod + "/hub/land.js"); console.log(JSON.stringify(new Landings({ landings: {}, save() {} }, { hc: () => "", tell: () => {}, addressOf: () => null }).land({ cwd: ${JSON.stringify(cwd)} })));`);

test("the user makes and names a group, puts repos in it each on a branch of its own, and makes one slot its lead", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) makeRepo(home, r);
  assert.match(coord(home, ["group", "new", "Bad_Name"]).err, /lowercase letters, digits and single dashes/);
  assert.match(coord(home, ["group", "new", "team", "--repos", "nope"]).err, /nope isn't on the hub's list of repos/);
  let g = json(home, ["group", "new", "team", "--repos", "demo,api", "--branches", "api=api-work"]);
  assert.deepEqual(g.slots.map((s) => [s.slot, s.branch, s.status]), [["demo@team", "team", "not started"], ["api@team", "api-work", "not started"]], "each slot's branch its own, else the group's name");
  assert.match(coord(home, ["group", "new", "team"]).err, /There's a group team already/);
  g = json(home, ["group", "add", "team", "web", "--branch", "feature/web"]);
  assert.deepEqual(g.repos, ["demo", "api", "web"]);
  assert.equal(g.slots.find((s) => s.repo === "web").branch, "feature/web");
  assert.match(coord(home, ["group", "add", "team", "web", "--branch", "bad..branch"]).err, /branch/i);
  assert.match(coord(home, ["group", "lead", "team", "nope"]).err, /nope isn't in team/);
  g = json(home, ["group", "lead", "team", "api"]);
  assert.equal(g.lead, "api@team");
  assert.deepEqual(g.slots.filter((s) => s.lead).map((s) => s.slot), ["api@team"]);
  g = json(home, ["group", "drop", "team", "web"]);
  assert.deepEqual(g.repos, ["demo", "api"]);
  assert.deepEqual(json(home, ["group", "ls", "--all"]).map((x) => x.name), ["team"]);
  assert.deepEqual(json(home, ["group", "ls"]), [], "not live: nothing started, no open issue");
  // Its slot's worktree made on its own branch, and its record says so.
  const path = startSlot(home, "api", "team", "api-work");
  assert.equal(sh(home, "git branch --show-current", path).trim(), "api-work");
  assert.equal(json(home, ["group", "team"]).slots.find((s) => s.repo === "api").status, "stopped");
  assert.match(coord(home, ["group", "drop", "team", "api"]).err, /close it first/);
  assert.match(coord(home, ["group", "rm", "team"]).err, /api@team is on a machine/);
  coord(home, ["group", "new", "spare", "--repos", "web"]);
  assert.equal(coord(home, ["group", "rm", "spare"]).code, 0);
  assert.deepEqual(json(home, ["group", "ls", "--all"]).map((x) => x.name), ["team"], "a group with nothing started removed, its slots with it");
});

test("a group takes on more than one issue; each slot works on one at a time, and lands for it", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  makeRepo(home, "api");
  coord(home, ["issue", "new", "first", "First", "--repos", "demo"]);
  coord(home, ["issue", "new", "second", "Second", "--repos", "demo,api"]);
  coord(home, ["group", "new", "team"]);
  assert.equal(takeOn(home, "first", "team").group, "team");
  const second = takeOn(home, "second", "team");
  assert.deepEqual(second.slots.map((s) => [s.slot, s.branch]), [["demo@team", "first"], ["api@team", "second"]], "a slot already in the group keeps its branch");
  assert.deepEqual(json(home, ["group", "team"]).issues.map((i) => i.slug), ["first", "second"]);
  // demo works on first: landed for it, first closes; second still waits on it.
  const demo = startSlot(home, "demo", "team", "first");
  node(home, `const i = await import(mod + "/worker/issues.js"); i.workOn("demo@team", "first"); console.log("{}");`);
  assert.equal(json(home, ["issue", "second"]).slots[0].status, "not started", "working on another issue");
  assert.equal(json(home, ["issue", "second"]).slots[0].on, "first");
  sh(home, "git commit -q --allow-empty -m work", demo);
  assert.match(land(home, demo).issue, /first is closed/);
  assert.equal(json(home, ["issue", "first"]).state, "closed");
  assert.equal(json(home, ["issue", "second"]).state, "open", "a landing for first isn't one for second");
  // Then it moves on to second, on a branch of its own for it.
  sh(home, "git checkout -q -b second", demo);
  node(home, `const i = await import(mod + "/worker/issues.js"); i.workOn("demo@team", "second"); console.log("{}");`);
  assert.equal(json(home, ["issue", "second"]).slots[0].status, "stopped");
  sh(home, "git commit -q --allow-empty -m more", demo);
  const landed = land(home, demo);
  assert.match(landed.issue, /second waits on api@team/);
  assert.equal(slotRecord(home, "demo@team").branch, "second", "the branch it landed from, recorded on its slot");
  // An issue that has started in a group stays there.
  coord(home, ["group", "new", "other"]);
  assert.match(coord(home, ["issue", "take-on", "second", "other"]).err, /second has started in the group team/);
  // Taking on in a group that isn't there yet makes it, named so.
  coord(home, ["issue", "new", "third", "Third", "--repos", "api"]);
  assert.deepEqual(takeOn(home, "third", "fresh").slots.map((s) => s.slot), ["api@fresh"]);
});

test("a lead, told in each slot's brief; a message to a slot not started yet is kept for it, one outside the group refused", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  makeRepo(home, "api");
  coord(home, ["issue", "new", "t9", "Lead and follow", "--repos", "demo,api"]);
  takeOn(home, "t9", "team");
  coord(home, ["group", "lead", "team", "demo"]);
  assert.deepEqual(json(home, ["issue", "t9"]).slots.map((s) => [s.repo, Boolean(s.lead)]), [["demo", true], ["api", false]], "an issue's lead is its group's");
  const demo = startSlot(home, "demo", "team");
  const r = node(home, `
    const { launchArgs } = await import(mod + "/worker/launch.js");
    const { leadBrief } = await import(mod + "/worker/groups.js");
    const { messages } = await import(mod + "/hub/messages.js");
    const a = launchArgs({ slot: { repo: "demo", group: "team" }, cwd: ${JSON.stringify(demo)}, state: process.env.HOME + "/state" }).args;
    const m = messages({ log: (await import(mod + "/worker/hub-log.js")).hubLog(), agents: () => [], hc: () => "" });
    const sent = m.send({ from: { slot: "demo@team" }, to: "api@team", message: "Add the endpoint." });
    let refused = null;
    try { m.send({ from: { slot: "demo@team" }, to: "web@team", message: "x" }); } catch (e) { refused = e.message; }
    console.log(JSON.stringify({ prompt: a[a.indexOf("--append-system-prompt") + 1], follower: leadBrief("team", "api"), sent: sent.state, waiting: m.waiting(), refused }));`);
  assert.match(r.prompt, /You lead the group team: its other slots follow you \(api@team\)/);
  assert.match(r.prompt, /There's no coord command for you: coord is the system's own\./, "every agent is told the bus is its only way to Coordinator");
  assert.doesNotMatch(r.prompt, /\btracks?\b/i, "no brief speaks of tracks");
  assert.match(r.follower, /^demo@team leads the group team/);
  assert.equal(r.sent, "queued");
  assert.deepEqual(r.waiting, { "api@team": 1 });
  assert.match(r.refused, /web isn't in the group team/);
  coord(home, ["group", "lead", "team", "none"]);
  assert.ok(!json(home, ["issue", "t9"]).slots.some((s) => s.lead));
});

test("followers: only the lead's agent asks for one, kept for the user; the user's yes brings the repo in on the lead's issue, a no drops the ask; a landing tells the lead or its followers", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) coord(home, ["repos", "add", `org/${r}`]);
  coord(home, ["issue", "new", "t8", "Followers", "--repos", "demo,api"]);
  takeOn(home, "t8", "team");
  node(home, `const i = await import(mod + "/worker/issues.js"); i.workOn("demo@team", "t8"); console.log("{}");`);
  const asks = (slot, repo) => node(home, `
    const groups = await import(mod + "/worker/groups.js");
    try { console.log(JSON.stringify(groups.requestFollower("team", ${JSON.stringify(repo)}, ${JSON.stringify(slot)}).follower_requests)); } catch (e) { console.log(JSON.stringify(e.message)); }`);
  assert.match(asks("demo@team", "web"), /it has none/, "no lead, no asking");
  coord(home, ["group", "lead", "team", "demo"]);
  assert.match(asks("api@team", "web"), /Only team's lead asks for followers: demo@team/);
  assert.match(asks("demo@team", "api"), /api is in team already/);
  assert.deepEqual(asks("demo@team", "web").map((r) => [r.repo, r.by, r.issue]), [["web", "demo@team", "t8"]]);
  assert.match(coord(home, ["group", "team"]).out, /demo@team asks to bring web in, following it on t8/);
  const no = json(home, ["group", "follower-answer", "team", "web", "no"]);
  assert.deepEqual([no.repos, no.follower_requests], [["demo", "api"], []]);
  asks("demo@team", "web");
  const yes = json(home, ["group", "follower-answer", "team", "web", "yes"]);
  assert.deepEqual([yes.repos, yes.follower_requests], [["demo", "api", "web"], []]);
  assert.deepEqual(json(home, ["issue", "t8"]).repos, ["demo", "api", "web"], "on the issue the lead asked for it on");
  const news = node(home, `
    const issues = await import(mod + "/worker/issues.js");
    const { landingNews } = await import(mod + "/worker/groups.js");
    const i = issues.show("t8");
    console.log(JSON.stringify({ lead: landingNews(i, "demo@team"), follower: landingNews(i, "api@team") }));`);
  assert.deepEqual(news.lead.map((n) => n.to), ["api@team", "web@team"], "the lead landing tells each follower");
  assert.match(news.lead[0].message, /your lead\) has landed; t8 closes once you and its other slots have/);
  assert.deepEqual(news.follower.map((n) => n.to), ["demo@team"], "a follower landing tells the lead");
});

test("a profile's words for the lead events reach its slots: a lead set and cleared, a follower added and taken out", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) makeRepo(home, r);
  keepProfile(home, "team", { on_for: ["*"], handlers: { lead_given: ["Agree a plan with your lead."], lead_cleared: ["Carry on as peers."], follower_added: ["Brief the new follower."], follower_removed: ["Drop its part from the plan."] } });
  coord(home, ["issue", "new", "t7", "Together", "--repos", "demo,api"]);
  startSlot(home, "demo", "t7");
  startSlot(home, "api", "t7");
  const run = (args) => node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const r = await runHere(${JSON.stringify(args)}, { methods: { send: (m) => (sent.push({ to: m.to, message: m.message }), { state: "delivered" }) } });
    console.log(JSON.stringify({ code: r.code, err: r.stderr, sent }));`);
  const given = run(["group", "lead", "t7", "demo"]);
  assert.equal(given.code, 0, given.err);
  assert.deepEqual(given.sent.map((m) => [m.to, /Agree a plan with your lead\.$/.test(m.message)]), [["demo@t7", true], ["api@t7", true]]);
  const added = run(["group", "follower", "t7", "web"]);
  assert.match(added.sent.find((m) => m.to === "demo@t7").message, /web@t7 follows you now.*\n\nBrief the new follower\.$/s);
  const removed = run(["group", "drop", "t7", "web"]);
  assert.match(removed.sent.find((m) => m.to === "demo@t7").message, /web@t7 is out of t7 now: it no longer follows you\.\n\nDrop its part from the plan\.$/);
  const cleared = run(["group", "lead", "t7", "none"]);
  assert.ok(cleared.sent.every((m) => /No one leads t7 now.*Carry on as peers\.$/s.test(m.message)) && cleared.sent.length === 2);
});
