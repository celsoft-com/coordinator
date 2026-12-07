// Groups on a hub: the user makes and names a group, puts repos in it (each repo's slot on a branch of its own), makes
// one slot its lead (the rest follow it, each told in its brief), and has it take on issues, one or more.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scratch, makeHub, makeRepo, startSlot, onIssue, coord, json, node, sh, keepProfile, slotRecord } from "./helpers.js";

const land = (home, cwd) =>
  node(home, `const { Landings } = await import(mod + "/hub/land.js"); console.log(JSON.stringify(new Landings({ landings: {}, save() {} }, { hc: () => "", tell: () => {}, addressOf: () => null }).land({ cwd: ${JSON.stringify(cwd)} })));`);

test("the user makes and names a group, puts repos in it each on a branch of its own, and makes one slot its lead", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) makeRepo(home, r);
  assert.match(coord(home, ["group", "new", " "]).err, /Name the group/);
  assert.match(coord(home, ["group", "new", "team", "--repos", "nope"]).err, /nope isn't on the hub's list of repos/);
  let g = json(home, ["group", "new", "team", "--repos", "demo,api", "--branches", "api=api-work"]);
  assert.deepEqual([g.id, g.name], ["team", "team"]);
  assert.deepEqual(g.slots.map((s) => [s.slot, s.branch, s.status]), [["demo@team", "team", "not started"], ["api@team", "api-work", "not started"]], "each slot's branch its own, else the group's id");
  assert.match(coord(home, ["group", "new", "Team"]).err, /answers to Team already/);
  g = json(home, ["group", "add", "team", "web", "--branch", "feature/web"]);
  assert.deepEqual(g.repos, ["demo", "api", "web"]);
  assert.equal(g.slots.find((s) => s.repo === "web").branch, "feature/web");
  assert.match(coord(home, ["group", "add", "team", "web", "--branch", "bad..branch"]).err, /branch/i);
  assert.match(coord(home, ["group", "lead", "team", "nope"]).err, /nope isn't a slot of team/);
  g = json(home, ["group", "lead", "team", "api"]);
  assert.equal(g.lead, "api@team");
  assert.deepEqual(g.slots.filter((s) => s.lead).map((s) => s.slot), ["api@team"]);
  g = json(home, ["group", "lead", "team", "demo@team"]);
  assert.equal(g.lead, "demo@team", "a slot named by its address leads, the one before following");
  g = json(home, ["group", "drop", "team", "web"]);
  assert.deepEqual(g.repos, ["demo", "api"]);
  assert.deepEqual(json(home, ["group", "ls", "--all"]).map((x) => x.id), ["default", "team"], "the default group always there, first");
  assert.deepEqual(json(home, ["group", "ls"]), [], "not live: nothing started, no open issue");
  // Its slot's worktree made on its own branch, and its record says so.
  const path = startSlot(home, "api", "team", "api-work");
  assert.equal(sh(home, "git branch --show-current", path).trim(), "api-work");
  assert.equal(json(home, ["group", "team"]).slots.find((s) => s.repo === "api").status, "stopped");
  assert.match(coord(home, ["group", "drop", "team", "api"]).err, /close it first/);
  assert.match(coord(home, ["group", "rm", "team"]).err, /api@team is on a machine/);
  coord(home, ["group", "new", "spare", "--repos", "web"]);
  assert.equal(coord(home, ["group", "rm", "spare"]).code, 0);
  assert.deepEqual(json(home, ["group", "ls", "--all"]).map((x) => x.id), ["default", "team"], "a group with nothing started removed, its slots with it");
  assert.match(coord(home, ["group", "rm", "default"]).err, /default group: it always exists/);
});

test("the user drags a group before another: the order is kept by id, the default group first until moved, a removed group out of it", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  for (const n of ["alpha", "beta", "gamma"]) coord(home, ["group", "new", n]);
  const ids = () => json(home, ["group", "ls", "--all"]).map((x) => x.id);
  assert.deepEqual(ids(), ["default", "alpha", "beta", "gamma"]);
  assert.deepEqual(json(home, ["group", "order", "gamma", "alpha"]).order, ["default", "gamma", "alpha", "beta"]);
  assert.deepEqual(ids(), ["default", "gamma", "alpha", "beta"]);
  json(home, ["group", "order", "default"]);
  assert.deepEqual(ids(), ["gamma", "alpha", "beta", "default"], "to the end with none named");
  coord(home, ["group", "new", "delta"]);
  assert.deepEqual(ids(), ["gamma", "alpha", "beta", "default", "delta"], "a new group after the ordered ones");
  coord(home, ["group", "rm", "alpha"]);
  assert.deepEqual(ids(), ["gamma", "beta", "default", "delta"]);
  assert.match(coord(home, ["group", "order", "nope"]).err, /nope/);
});

test("a group's name is only what the user calls it: renamed and recolored, its id, slots, branches and worktrees stay, and it answers to either", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  let g = json(home, ["group", "new", "Web Team!", "--repos", "demo"]);
  assert.deepEqual([g.id, g.name, g.slots[0].slot, g.slots[0].branch], ["web-team", "Web Team!", "demo@web-team", "web-team"], "its id made from its name");
  const path = startSlot(home, "demo", "web-team", "web-team");
  g = json(home, ["group", "edit", "web team!", "--name", "Frontend", "--color", "ansi4"]);
  assert.deepEqual([g.id, g.name, g.color, g.slots[0].slot, g.slots[0].branch, g.slots[0].status], ["web-team", "Frontend", "ansi4", "demo@web-team", "web-team", "stopped"]);
  assert.equal(sh(home, "git branch --show-current", path).trim(), "web-team", "its worktree untouched");
  assert.equal(json(home, ["group", "Frontend"]).id, "web-team", "by its new name");
  assert.equal(json(home, ["group", "web-team"]).name, "Frontend", "by its id");
  assert.equal(json(home, ["group", "edit", "web-team", "--color", "none"]).color, null);
  assert.match(coord(home, ["group", "edit", "web-team", "--color", "pink"]).err, /A group's color is one of/);
  assert.equal(json(home, ["group", "edit", "web-team", "--icon", "rocket"]).icon, "rocket", "an icon picked");
  assert.equal(json(home, ["group", "web-team"]).color, null, "its color untouched");
  assert.equal(json(home, ["group", "edit", "web-team", "--icon", "none"]).icon, null, "back to the plain people icon");
  assert.match(coord(home, ["group", "edit", "web-team", "--icon", "unicorn"]).err, /A group's icon is one of house, code/);
  assert.equal(json(home, ["group", "new", "Lab", "--icon", "flask"]).icon, "flask", "picked as it's made");
  assert.match(coord(home, ["group", "edit", "web-team", "--name", "Default"]).err, /answers to Default already/);
  // A message still reaches its slot by its address.
  const r = node(home, `
    const { messages } = await import(mod + "/hub/messages.js");
    const m = messages({ log: (await import(mod + "/worker/hub-log.js")).hubLog(), agents: () => [], hc: () => "" });
    console.log(JSON.stringify({ sent: m.send({ from: { name: "the user" }, to: "demo@web-team", message: "hello" }).state }));`);
  assert.equal(r.sent, "queued");
});

test("the default group: an issue taken on into it is a loose group of its own, two of one repo side by side; any of its slots leads, told as it gains or loses the lead", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "fix-a", "Fix A", "--repos", "demo"]);
  coord(home, ["issue", "new", "fix-b", "Fix B", "--repos", "demo"]);
  for (const slug of ["fix-a", "fix-b"]) onIssue(home, "demo", slug, "default");
  const d = json(home, ["group", "default"]);
  assert.deepEqual(d.slots.map((s) => [s.slot, s.group, s.branch]), [["demo@fix-a", "fix-a", "fix-a"], ["demo@fix-b", "fix-b", "fix-b"]], "two slots of one repo, each on its own branch");
  assert.deepEqual(d.issues.map((i) => i.slug), ["fix-a", "fix-b"]);
  assert.equal(json(home, ["group", "fix-a"]).loose, true);
  assert.match(coord(home, ["group", "add", "default", "demo"]).err, /default group/);
  assert.match(coord(home, ["group", "lead", "default", "demo"]).err, /has 2 slots of demo/);
  // Both on a machine: each told of the lead as it changes.
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); const h = await import(mod + "/worker/hub-settings.js");
    if (!h.hubSettings().self) h.setHubSettings({ self: "hub" });
    for (const s of ["demo@fix-a", "demo@fix-b"]) writeSlot(s, { machine: h.hubSettings().self }); console.log("{}");`);
  const lead = (who) => node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const r = await runHere(${JSON.stringify(["group", "lead", "default", "WHO", "--json"])}.map((a) => (a === "WHO" ? ${JSON.stringify(who)} : a)), { methods: { send: (m) => (sent.push({ to: m.to, message: m.message }), { state: "delivered" }) } });
    console.log(JSON.stringify({ code: r.code, err: r.stderr, group: r.code ? null : JSON.parse(r.stdout), told: Object.fromEntries(sent.map((m) => [m.to, m.message])) }));`);
  let r = lead("demo@fix-b");
  assert.equal(r.group.lead, "demo@fix-b", r.err);
  assert.match(r.told["demo@fix-b"], /^You lead the group Default: its other slots follow you \(demo@fix-a\)/);
  leadsByTheGuidelines(r.told["demo@fix-b"]);
  assert.equal(r.told["demo@fix-a"], undefined, "a follower isn't told; it reads its group when it needs to");
  assert.equal(json(home, ["issue", "fix-a"]).lead, "demo@fix-b", "a loose slot follows the default group's lead");
  r = lead("demo@fix-a");
  assert.match(r.told["demo@fix-b"], /^You no longer lead the group Default\./, "the lead before told it leads no more");
  assert.match(r.told["demo@fix-a"], /^You lead the group Default/);
  let g = json(home, ["group", "lead", "fix-a", "demo@fix-a"]);
  assert.equal(g.id, "default", "a loose group's lead is the default group's");
  assert.equal(g.lead, "demo@fix-a");
  r = lead("none");
  assert.equal(r.group.lead, null);
  assert.deepEqual(r.told, { "demo@fix-a": "You no longer lead the group Default." }, "only the lead before told");
});

test("the user moves a slot into another group, running: its address, branch, worktree, machine, agent and issue stay; the group it led has no lead and it's told it leads no more, no one else told; the console's bus and agents do the same", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) makeRepo(home, r);
  coord(home, ["group", "new", "Alpha", "--repos", "demo,api"]);
  coord(home, ["group", "new", "Beta", "--repos", "web"]);
  coord(home, ["issue", "new", "fix", "Fix", "--repos", "demo"]);
  const path = startSlot(home, "demo", "alpha", "fix");
  node(home, `(await import(mod + "/worker/issues.js")).workOn("demo@alpha", "demo#fix"); console.log("{}");`);
  startSlot(home, "web", "beta", "beta");
  coord(home, ["group", "lead", "alpha", "demo"]);
  coord(home, ["group", "lead", "beta", "web"]);
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js");
    hubLog().append({ type: "agents.read", agents: { "demo@alpha": { machine: hubLog().state().slots["demo@alpha"].machine, address: "t5", status: "working" } } }); console.log("{}");`);
  const before = slotRecord(home, "demo@alpha");
  const move = (argv, as = null) => node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const r = await runHere(${JSON.stringify(argv)}, { as: ${JSON.stringify(as)}, methods: { send: (m) => (sent.push({ to: m.to, message: m.message }), { state: "delivered" }) } });
    console.log(JSON.stringify({ code: r.code, err: r.stderr, group: r.code ? null : JSON.parse(r.stdout), told: Object.fromEntries(sent.map((m) => [m.to, m.message])) }));`);
  let r = move(["group", "move", "demo@alpha", "Beta", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.group.slots.map((s) => [s.slot, s.status]), [["web@beta", "stopped"], ["demo@alpha", "working"]], "under Beta, its agent still running");
  assert.equal(r.group.lead, "web@beta");
  const alpha = json(home, ["group", "alpha"]);
  assert.deepEqual(alpha.slots.map((s) => s.slot), ["api@alpha"], "out of Alpha");
  assert.equal(alpha.lead, null, "Alpha led by it, now by no one");
  const after = slotRecord(home, "demo@alpha");
  assert.deepEqual([after.branch, after.machine, after.issue], [before.branch, before.machine, before.issue], "its branch, machine and issue stay");
  assert.equal(after.group, "beta");
  assert.equal(sh(home, "git branch --show-current", path).trim(), "fix", "its worktree as it was");
  assert.deepEqual(r.told, { "demo@alpha": "You no longer lead the group Alpha: you're in Beta now." }, "only told it leads no more; Beta's lead isn't told");
  assert.equal(json(home, ["issue", "fix"]).slots[0].slot, "demo@alpha", "still its issue's slot");
  // Refused where it is already; Alpha can't go while its moved slot runs.
  assert.match(move(["group", "move", "demo@alpha", "beta"]).err, /in Beta already/);
  // A group holds several slots of one repo: into Gamma beside demo@gamma, each keeping its own, and either may lead.
  coord(home, ["group", "new", "Gamma", "--repos", "demo"]);
  r = move(["group", "move", "demo@alpha", "gamma", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.group.slots.map((s) => [s.slot, s.repo]), [["demo@gamma", "demo"], ["demo@alpha", "demo"]], "two slots of demo in Gamma");
  assert.deepEqual([slotRecord(home, "demo@alpha").branch, slotRecord(home, "demo@alpha").machine], [before.branch, before.machine], "its branch and machine stay");
  assert.match(coord(home, ["group", "lead", "gamma", "demo"]).err, /Gamma has 2 slots of demo: name the one to lead/);
  assert.equal(coord(home, ["group", "lead", "gamma", "demo@alpha"]).code, 0);
  assert.equal(json(home, ["group", "gamma"]).lead, "demo@alpha", "led by its moved slot, demo@gamma following");
  r = move(["group", "move", "demo@alpha", "beta", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(json(home, ["group", "gamma"]).lead, null, "Gamma led by it, now by no one");
  assert.match(coord(home, ["group", "rm", "alpha"]).err, /demo@alpha is on a machine/);
  // The console's bus type: the same move, back into Alpha, where it leads no more.
  const bus = node(home, `const b = await import(mod + "/hub/bus.js"); console.log(JSON.stringify({ args: b.USER_TYPES.move_to_group.args({ slot: "demo@alpha", group: "Alpha" }), agents: "move_to_group" in b.TYPES }));`);
  assert.equal(bus.agents, true, "agents move slots too");
  r = move(bus.args);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.group.slots.map((s) => [s.slot, s.status]), [["demo@alpha", "working"], ["api@alpha", "not started"]], "back in Alpha, running");
  assert.equal(slotRecord(home, "demo@alpha").group, null, "in its own group, nothing kept");
  assert.equal(r.group.lead, null);
  assert.deepEqual(r.told, {}, "no one told: it led neither group");
  // An agent moves a slot too, a lead gathering a follower.
  r = move(["group", "move", "demo@alpha", "beta", "--json"], "web@beta");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.group.slots.some((s) => s.slot === "demo@alpha"), "in Beta, moved by web@beta");
  assert.deepEqual(r.told, {});
});

test("a group works on more than one issue; each slot works on one at a time, lands for it, and an issue is one live slot's", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  makeRepo(home, "api");
  coord(home, ["issue", "new", "first", "First", "--repos", "demo"]);
  coord(home, ["issue", "new", "second", "Second", "--repos", "demo,api"]);
  coord(home, ["group", "new", "team"]);
  assert.equal(onIssue(home, "demo", "first", "team"), "demo@team");
  assert.equal(onIssue(home, "api", "second", "team"), "api@team");
  assert.deepEqual(json(home, ["group", "team"]).issues.map((i) => i.id).sort(), ["api#second", "demo#first"]);
  // demo works on first: landed for it, first closes; demo's second is its own issue, still open.
  const demo = startSlot(home, "demo", "team", "first");
  assert.equal(json(home, ["issue", "demo#first"]).owner, "demo@team");
  sh(home, "git commit -q --allow-empty -m work", demo);
  assert.match(land(home, demo).issue, /demo#first is closed/);
  assert.equal(json(home, ["issue", "demo#first"]).state, "closed");
  assert.equal(json(home, ["issue", "demo#second"]).state, "open", "a landing for first isn't one for second");
  // Then it moves on to demo's second, on a branch of its own for it.
  sh(home, "git checkout -q -b second", demo);
  node(home, `const i = await import(mod + "/worker/issues.js"); i.workOn("demo@team", "demo#second"); console.log("{}");`);
  assert.equal(json(home, ["issue", "demo#second"]).slots[0].status, "stopped");
  sh(home, "git commit -q --allow-empty -m more", demo);
  assert.match(land(home, demo).issue, /demo#second is closed/);
  assert.equal(slotRecord(home, "demo@team").branch, "second", "the branch it landed from, recorded on its slot");
  assert.equal(json(home, ["issue", "api#second"]).state, "open", "api's second is api's own");
  // An issue is one live slot's: api@team, started, holds api#second; another slot is refused it.
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); writeSlot("api@team", { machine: "hub" }); console.log("{}");`);
  assert.equal(json(home, ["issue", "api#second"]).state, "held");
  assert.throws(() => onIssue(home, "api", "second", "other"), /api@team works on api#second now/);
});

// The three guidelines every lead is given, wherever it's told it leads (its start's brief, or the message making it lead).
function leadsByTheGuidelines(text) {
  assert.match(text, /Every lead follows the same three guidelines:/);
  assert.match(text, /\n- Leaders decide\. Make the calls your followers would otherwise wait on.*Ask the user only what only the user can decide\./, "leaders decide");
  assert.match(text, /\n- Leaders move their followers forward, proactively\..*Never leave a follower sitting unattended/, "leaders move followers forward");
  assert.match(text, /\n- Leaders keep things clean\. When a follower's work is done, its slot goes completely, worktree and all/, "leaders keep things clean");
  assert.doesNotMatch(text, /\b(wait for|ask) the user (before|to approve)/i, "nothing tells a lead to hold its decisions for the user");
}

test("a lead, told in each slot's brief; a message to a slot not started yet is kept for it, one outside the group refused", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  makeRepo(home, "api");
  coord(home, ["issue", "new", "t9", "Lead and follow", "--repos", "demo,api"]);
  coord(home, ["group", "new", "team", "--repos", "demo,api"]);
  coord(home, ["group", "lead", "team", "demo"]);
  const demo = startSlot(home, "demo", "team");
  node(home, `(await import(mod + "/worker/issues.js")).workOn("demo@team", "demo#t9"); console.log("{}");`);
  assert.equal(json(home, ["issue", "demo#t9"]).lead, "demo@team", "an issue's lead is its owner's group's");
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
  leadsByTheGuidelines(r.prompt);
  assert.match(r.prompt, /You're the group's task tracker, never a worker: don't build, fix or plan a task yourself\./, "the lead never works a task itself");
  assert.match(r.prompt, /hand it to a slot with `start`, naming no slot: it gets a new one-off follower of its own/, "each task goes to a slot");
  assert.match(r.prompt, /Start every ready task at once, so as many slots work in parallel as there are tasks ready/, "in parallel");
  assert.doesNotMatch(r.prompt, /at most one follower/, "no cap on followers of a repo");
  assert.match(r.prompt, /Keep a task on your list for every follower of the group that's pending or working, naming the issue it works on \(a hint of up to three words, then its slug/, "a task per follower at work");
  assert.match(r.prompt, /take its task off as that follower lands or is closed/);
  assert.match(r.prompt, /There's no coord command for you: coord is the system's own\./, "every agent is told the bus is its only way to Coordinator");
  assert.doesNotMatch(r.prompt, /\btracks?\b/i, "no brief speaks of tracks");
  assert.match(r.follower, /^demo@team leads the group team/);
  assert.equal(r.sent, "queued");
  assert.deepEqual(r.waiting, { "api@team": 1 });
  assert.match(r.refused, /web isn't in the group team/);
  coord(home, ["group", "lead", "team", "none"]);
  assert.equal(json(home, ["issue", "demo#t9"]).lead, null);
});

test("followers: only the lead's agent asks for one, kept for the user; the user's yes brings the repo in on the lead's issue, a no drops the ask", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) coord(home, ["repos", "add", `org/${r}`]);
  coord(home, ["issue", "new", "t8", "Followers", "--repos", "demo"]);
  coord(home, ["group", "new", "team", "--repos", "demo,api"]);
  node(home, `const i = await import(mod + "/worker/issues.js"); i.workOn("demo@team", "demo#t8"); console.log("{}");`);
  const asks = (slot, repo) => node(home, `
    const groups = await import(mod + "/worker/groups.js");
    try { console.log(JSON.stringify(groups.requestFollower("team", ${JSON.stringify(repo)}, ${JSON.stringify(slot)}).follower_requests)); } catch (e) { console.log(JSON.stringify(e.message)); }`);
  assert.match(asks("demo@team", "web"), /it has none/, "no lead, no asking");
  coord(home, ["group", "lead", "team", "demo"]);
  assert.match(asks("api@team", "web"), /Only team's lead asks for followers: demo@team/);
  assert.match(asks("demo@team", "api"), /api is in team already/);
  assert.deepEqual(asks("demo@team", "web").map((r) => [r.repo, r.by, r.issue]), [["web", "demo@team", "demo#t8"]]);
  assert.match(coord(home, ["group", "team"]).out, /demo@team asks to bring web in, following it on demo#t8/);
  const no = json(home, ["group", "follower-answer", "team", "web", "no"]);
  assert.deepEqual([no.repos, no.follower_requests], [["demo", "api"], []]);
  asks("demo@team", "web");
  const yes = json(home, ["group", "follower-answer", "team", "web", "yes"]);
  assert.deepEqual([yes.repos, yes.follower_requests], [["demo", "api", "web"], []]);
});

test("a profile's words for the lead events reach the slot made lead or no longer leading, and the lead as a follower is added", (t) => {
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
  assert.deepEqual(given.sent.map((m) => [m.to, /Agree a plan with your lead\.$/.test(m.message)]), [["demo@t7", true]], "only the slot made lead told");
  const added = run(["group", "follower", "t7", "web"]);
  assert.match(added.sent.find((m) => m.to === "demo@t7").message, /web@t7 follows you now.*\n\nBrief the new follower\.$/s);
  const removed = run(["group", "drop", "t7", "web"]);
  assert.deepEqual(removed.sent, [], "a repo taken out tells no one");
  const cleared = run(["group", "lead", "t7", "none"]);
  assert.deepEqual(cleared.sent.map((m) => [m.to, m.message]), [["demo@t7", "You no longer lead the group t7.\n\nCarry on as peers."]]);
});
