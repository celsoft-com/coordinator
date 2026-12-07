// Groups on a hub: the user makes and names a group, which holds slots (each placed as every slot is, its address and
// worktree named for its branch), never repos or a branch; makes one slot its lead (the rest follow it, each told in
// its brief); and has it take on issues, one or more.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MOD, scratch, makeHub, makeRepo, startSlot, onIssue, coord, json, node, sh, keepProfile, slotRecord, placeOn } from "./helpers.js";

// The word for what groups replaced, built from pieces so this file doesn't hold it.
const OLD = new RegExp(`(?<![-\\w])${["tr", "ack"].join("")}s?\\b`, "i");

const land = (home, cwd) =>
  node(home, `const { Landings } = await import(mod + "/hub/land.js"); console.log(JSON.stringify(new Landings({ landings: {}, save() {} }, { hc: () => "", tell: () => {}, addressOf: () => null }).land({ cwd: ${JSON.stringify(cwd)} })));`);

test("the user makes and names a group, which holds slots, never repos or a branch: each slot in it placed as any slot is, named for its branch, and one leads", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) makeRepo(home, r);
  assert.match(coord(home, ["group", "new", " "]).err, /Name the group/);
  let g = json(home, ["group", "new", "team", "--repos", "demo", "--branches", "demo=x"]);
  assert.deepEqual([g.id, g.name, g.repos, g.slots], ["team", "team", [], []], "made empty: a group takes no repos or branches");
  assert.match(coord(home, ["group", "new", "Team"]).err, /answers to Team already/);
  for (const sub of ["add", "drop"]) assert.match(coord(home, ["group", sub, "team", "web"]).err, new RegExp(`No group ${sub}`), `no group ${sub}`);
  // Placed into it as into the default group: its address (so its worktree's folder) named for its branch, never the
  // group; other repos' slots on that branch share its id.
  assert.equal(placeOn(home, "api", "fix", "team"), "api@fix");
  assert.equal(placeOn(home, "web", "fix"), "web@fix", "in the default group, the same");
  assert.equal(placeOn(home, "demo", "feature/web", "team"), "demo@feature-web");
  assert.equal(placeOn(home, "demo", "feature/web", "team"), "demo@feature-web-2", "a second of one repo on one branch numbered");
  assert.equal(placeOn(home, "demo", "team", "team"), "demo@team-2", "a branch whose id a group the user made has, numbered");
  assert.throws(() => placeOn(home, "demo", "bad..branch", "team"), /branch/i);
  g = json(home, ["group", "team"]);
  assert.deepEqual(g.slots.map((s) => [s.slot, s.branch]).sort(), [["api@fix", "fix"], ["demo@feature-web", "feature/web"], ["demo@feature-web-2", "feature/web"], ["demo@team-2", "team"]]);
  assert.deepEqual(g.repos, [], "still no repos of its own");
  assert.deepEqual(json(home, ["group", "default"]).slots.map((s) => s.slot), ["web@fix"]);
  assert.match(coord(home, ["group", "lead", "team", "nope"]).err, /nope isn't a slot of team/);
  g = json(home, ["group", "lead", "team", "api"]);
  assert.equal(g.lead, "api@fix");
  assert.match(coord(home, ["group", "lead", "team", "demo"]).err, /team has 3 slots of demo/);
  g = json(home, ["group", "lead", "team", "demo@team-2"]);
  assert.equal(g.lead, "demo@team-2", "a slot named by its address leads, the one before following");
  const made = () => json(home, ["group", "ls", "--all"]).filter((x) => !x.loose).map((x) => x.id);
  assert.deepEqual(made(), ["default", "team"], "the default group always there, first");
  assert.deepEqual(json(home, ["group", "ls"]), [], "not live: nothing started, no open issue");
  const path = startSlot(home, "api", "api-work", "team");
  assert.equal(sh(home, "git branch --show-current", path).trim(), "api-work");
  assert.match(coord(home, ["group", "rm", "team"]).err, /api@api-work is on a machine/);
  placeOn(home, "web", "spare", "Spare");
  assert.equal(coord(home, ["group", "rm", "spare"]).code, 0);
  assert.deepEqual(made(), ["default", "team"], "a group with nothing started removed");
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
  let g = json(home, ["group", "new", "Web Team!"]);
  assert.deepEqual([g.id, g.name], ["web-team", "Web Team!"], "its id made from its name");
  const path = startSlot(home, "demo", "fix", "Web Team!");
  g = json(home, ["group", "edit", "web team!", "--name", "Frontend", "--color", "ansi4"]);
  assert.deepEqual([g.id, g.name, g.color, g.slots[0].slot, g.slots[0].branch, g.slots[0].status], ["web-team", "Frontend", "ansi4", "demo@fix", "fix", "stopped"]);
  assert.equal(sh(home, "git branch --show-current", path).trim(), "fix", "its worktree untouched");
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
    console.log(JSON.stringify({ sent: m.send({ from: { name: "the user" }, to: "demo@fix", message: "hello" }).state }));`);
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
  coord(home, ["issue", "new", "fix", "Fix", "--repos", "demo"]);
  const path = startSlot(home, "demo", "fix", "Alpha");
  placeOn(home, "api", "api-work", "Alpha");
  startSlot(home, "web", "web-work", "Beta");
  coord(home, ["group", "lead", "alpha", "demo"]);
  coord(home, ["group", "lead", "beta", "web"]);
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js");
    hubLog().append({ type: "agents.read", agents: { "demo@fix": { machine: hubLog().state().slots["demo@fix"].machine, address: "t5", status: "working" } } }); console.log("{}");`);
  const before = slotRecord(home, "demo@fix");
  const move = (argv, as = null) => node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const r = await runHere(${JSON.stringify(argv)}, { as: ${JSON.stringify(as)}, methods: { send: (m) => (sent.push({ to: m.to, message: m.message }), { state: "delivered" }) } });
    console.log(JSON.stringify({ code: r.code, err: r.stderr, group: r.code ? null : JSON.parse(r.stdout), told: Object.fromEntries(sent.map((m) => [m.to, m.message])) }));`);
  let r = move(["group", "move", "demo@fix", "Beta", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.group.slots.map((s) => [s.slot, s.status]).sort(), [["demo@fix", "working"], ["web@web-work", "stopped"]], "under Beta, its agent still running");
  assert.equal(r.group.lead, "web@web-work");
  const alpha = json(home, ["group", "alpha"]);
  assert.deepEqual(alpha.slots.map((s) => s.slot), ["api@api-work"], "out of Alpha");
  assert.equal(alpha.lead, null, "Alpha led by it, now by no one");
  const after = slotRecord(home, "demo@fix");
  assert.deepEqual([after.branch, after.machine, after.issue], [before.branch, before.machine, before.issue], "its branch, machine and issue stay");
  assert.equal(after.group, "beta");
  assert.equal(sh(home, "git branch --show-current", path).trim(), "fix", "its worktree as it was");
  assert.deepEqual(r.told, { "demo@fix": "You no longer lead the group Alpha: you're in Beta now." }, "only told it leads no more; Beta's lead isn't told");
  assert.equal(json(home, ["issue", "fix"]).slots[0].slot, "demo@fix", "still its issue's slot");
  // Refused where it is already.
  assert.match(move(["group", "move", "demo@fix", "beta"]).err, /in Beta already/);
  // A group holds several slots of one repo: into Gamma beside demo@other, each keeping its own, and either may lead.
  placeOn(home, "demo", "other", "Gamma");
  r = move(["group", "move", "demo@fix", "gamma", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.group.slots.map((s) => [s.slot, s.repo]).sort(), [["demo@fix", "demo"], ["demo@other", "demo"]], "two slots of demo in Gamma");
  assert.deepEqual([slotRecord(home, "demo@fix").branch, slotRecord(home, "demo@fix").machine], [before.branch, before.machine], "its branch and machine stay");
  assert.match(coord(home, ["group", "lead", "gamma", "demo"]).err, /Gamma has 2 slots of demo: name the one to lead/);
  assert.equal(coord(home, ["group", "lead", "gamma", "demo@fix"]).code, 0);
  assert.equal(json(home, ["group", "gamma"]).lead, "demo@fix", "led by its moved slot, demo@other following");
  r = move(["group", "move", "demo@fix", "beta", "--json"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(json(home, ["group", "gamma"]).lead, null, "Gamma led by it, now by no one");
  assert.match(coord(home, ["group", "rm", "beta"]).err, /demo@fix.* on a machine/, "a group can't go while a slot in it runs");
  // The console's bus type: the same move, back into Alpha, where it leads no more.
  const bus = node(home, `const b = await import(mod + "/hub/bus.js"); console.log(JSON.stringify({ args: b.USER_TYPES.move_to_group.args({ slot: "demo@fix", group: "Alpha" }), agents: "move_to_group" in b.TYPES }));`);
  assert.equal(bus.agents, true, "agents move slots too");
  r = move(bus.args);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.group.slots.map((s) => [s.slot, s.status]).sort(), [["api@api-work", "not started"], ["demo@fix", "working"]], "back in Alpha, running");
  assert.equal(slotRecord(home, "demo@fix").group, "alpha", "kept on its record: its address names its branch, never a group");
  assert.equal(r.group.lead, null);
  assert.deepEqual(r.told, {}, "no one told: it led neither group");
  // An agent moves a slot too, a lead gathering a follower.
  r = move(["group", "move", "demo@fix", "beta", "--json"], "web@web-work");
  assert.equal(r.code, 0, r.err);
  assert.ok(r.group.slots.some((s) => s.slot === "demo@fix"), "in Beta, moved by web@web-work");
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
  const demo = startSlot(home, "demo", "first", "team");
  assert.equal(onIssue(home, "api", "second", "team"), "api@second");
  assert.deepEqual(json(home, ["group", "team"]).issues.map((i) => i.id).sort(), ["api#second", "demo#first"]);
  // demo works on first: landed for it, first closes; demo's second is its own issue, still open.
  assert.equal(json(home, ["issue", "demo#first"]).owner, "demo@first");
  sh(home, "git commit -q --allow-empty -m work", demo);
  assert.match(land(home, demo).issue, /demo#first is closed/);
  assert.equal(json(home, ["issue", "demo#first"]).state, "closed");
  assert.equal(json(home, ["issue", "demo#second"]).state, "open", "a landing for first isn't one for second");
  // Then it moves on to demo's second, on a branch of its own for it.
  sh(home, "git checkout -q -b second", demo);
  node(home, `const i = await import(mod + "/worker/issues.js"); i.workOn("demo@first", "demo#second"); console.log("{}");`);
  assert.equal(json(home, ["issue", "demo#second"]).slots[0].status, "stopped");
  sh(home, "git commit -q --allow-empty -m more", demo);
  assert.match(land(home, demo).issue, /demo#second is closed/);
  assert.equal(slotRecord(home, "demo@first").branch, "second", "the branch it landed from, recorded on its slot");
  assert.equal(json(home, ["issue", "api#second"]).state, "open", "api's second is api's own");
  // An issue is one live slot's: api@second, started, holds api#second; another slot is refused it.
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); writeSlot("api@second", { machine: "hub" }); console.log("{}");`);
  assert.equal(json(home, ["issue", "api#second"]).state, "held");
  assert.throws(() => onIssue(home, "api", "second", "other"), /api@second works on api#second now/);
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
  const demo = startSlot(home, "demo", "t9", "team");
  placeOn(home, "api", "t9", "team");
  coord(home, ["group", "lead", "team", "demo"]);
  assert.equal(json(home, ["issue", "demo#t9"]).lead, "demo@t9", "an issue's lead is its owner's group's");
  const r = node(home, `
    const { launchArgs } = await import(mod + "/worker/launch.js");
    const { leadBrief } = await import(mod + "/worker/groups.js");
    const { messages } = await import(mod + "/hub/messages.js");
    const a = launchArgs({ slot: { repo: "demo", group: "t9" }, cwd: ${JSON.stringify(demo)}, state: process.env.HOME + "/state" }).args;
    const m = messages({ log: (await import(mod + "/worker/hub-log.js")).hubLog(), agents: () => [], hc: () => "" });
    const sent = m.send({ from: { slot: "demo@t9" }, to: "api@t9", message: "Add the endpoint." });
    let refused = null;
    try { m.send({ from: { slot: "demo@t9" }, to: "web@t9", message: "x" }); } catch (e) { refused = e.message; }
    console.log(JSON.stringify({ prompt: a[a.indexOf("--append-system-prompt") + 1], follower: leadBrief("t9", "api"), sent: sent.state, waiting: m.waiting(), refused }));`);
  assert.match(r.prompt, /You lead the group team: its other slots follow you \(api@t9\)/);
  leadsByTheGuidelines(r.prompt);
  assert.match(r.prompt, /You're the group's task tracker, never a worker: don't build, fix or plan a task yourself\./, "the lead never works a task itself");
  assert.match(r.prompt, /hand it to a slot with `start`, naming no slot: it gets a new one-off follower of its own/, "each task goes to a slot");
  assert.match(r.prompt, /Start every ready task at once, so as many slots work in parallel as there are tasks ready/, "in parallel");
  assert.doesNotMatch(r.prompt, /at most one follower/, "no cap on followers of a repo");
  assert.match(r.prompt, /Keep a task on your list for every follower of the group that's pending or working, naming the issue it works on \(a hint of up to three words, then its slug/, "a task per follower at work");
  assert.match(r.prompt, /take its task off as that follower lands or is closed/);
  assert.match(r.prompt, /There's no coord command for you: coord is the system's own\./, "every agent is told the bus is its only way to Coordinator");
  assert.doesNotMatch(r.prompt, OLD, "no brief speaks of the old concept");
  assert.match(r.follower, /^demo@t9 leads the group team/);
  assert.equal(r.sent, "queued");
  assert.deepEqual(r.waiting, { "api@t9": 1 });
  assert.match(r.refused, /There's no slot web@t9/);
  coord(home, ["group", "lead", "team", "none"]);
  assert.equal(json(home, ["issue", "demo#t9"]).lead, null);
});

test("followers: only the lead's agent asks for one, kept for the user; the user's yes brings the repo in on the lead's issue, a no drops the ask", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) coord(home, ["repos", "add", `org/${r}`]);
  coord(home, ["issue", "new", "t8", "Followers", "--repos", "demo"]);
  for (const r of ["demo", "api"]) placeOn(home, r, "t8", "team");
  node(home, `const i = await import(mod + "/worker/issues.js"); i.workOn("demo@t8", "demo#t8"); console.log("{}");`);
  const asks = (slot, repo) => node(home, `
    const groups = await import(mod + "/worker/groups.js");
    try { console.log(JSON.stringify(groups.requestFollower("team", ${JSON.stringify(repo)}, ${JSON.stringify(slot)}).follower_requests)); } catch (e) { console.log(JSON.stringify(e.message)); }`);
  assert.match(asks("demo@t8", "web"), /it has none/, "no lead, no asking");
  coord(home, ["group", "lead", "team", "demo"]);
  assert.match(asks("api@t8", "web"), /Only team's lead asks for followers: demo@t8/);
  assert.match(asks("demo@t8", "api"), /api is in team already/);
  assert.deepEqual(asks("demo@t8", "web").map((r) => [r.repo, r.by, r.issue]), [["web", "demo@t8", "demo#t8"]]);
  assert.match(coord(home, ["group", "team"]).out, /demo@t8 asks to bring web in, following it on demo#t8/);
  const no = json(home, ["group", "follower-answer", "team", "web", "no"]);
  assert.deepEqual([no.slots.map((s) => s.slot), no.follower_requests], [["demo@t8", "api@t8"], []]);
  asks("demo@t8", "web");
  // Approved: a slot of web placed as every slot is, on its lead's branch, working in the lead's group.
  const yes = json(home, ["group", "follower-answer", "team", "web", "yes"]);
  assert.deepEqual([yes.slots.map((s) => [s.slot, s.branch]), yes.repos, yes.follower_requests], [[["demo@t8", "t8"], ["api@t8", "t8"], ["web@t8", "t8"]], [], []]);
});

test("a profile's words for the lead events reach the slot made lead or no longer leading, and the lead as a follower is added", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) makeRepo(home, r);
  keepProfile(home, "team", { on_for: ["*"], handlers: { lead_given: ["Agree a plan with your lead."], lead_cleared: ["Carry on as peers."], follower_added: ["Brief the new follower."], follower_removed: ["Drop its part from the plan."] } });
  coord(home, ["issue", "new", "t7", "Together", "--repos", "demo,api"]);
  startSlot(home, "demo", "t7", "team");
  startSlot(home, "api", "t7", "team");
  const run = (args) => node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const r = await runHere(${JSON.stringify(args)}, { methods: { send: (m) => (sent.push({ to: m.to, message: m.message }), { state: "delivered" }) } });
    console.log(JSON.stringify({ code: r.code, err: r.stderr, sent }));`);
  const given = run(["group", "lead", "team", "demo"]);
  assert.equal(given.code, 0, given.err);
  assert.deepEqual(given.sent.map((m) => [m.to, /Agree a plan with your lead\.$/.test(m.message)]), [["demo@t7", true]], "only the slot made lead told");
  const added = run(["group", "follower", "team", "web"]);
  assert.match(added.sent.find((m) => m.to === "demo@t7").message, /web@t7 follows you now.*\n\nBrief the new follower\.$/s);
  const cleared = run(["group", "lead", "team", "none"]);
  assert.deepEqual(cleared.sent.map((m) => [m.to, m.message]), [["demo@t7", "You no longer lead the group team.\n\nCarry on as peers."]]);
});

test("groups replaced the old concept whole: no word for it is left in the mod, its tests or the hub-state skill", () => {
  const root = join(MOD, "../../..");
  const under = (dir) => readdirSync(join(root, dir), { recursive: true }).filter((f) => /\.(js|md)$/.test(f)).map((f) => join(dir, f));
  const files = [...under("app/mods/coordinator"), ...under("app/tests"), ".claude/skills/hub-state/SKILL.md"];
  const found = files.flatMap((f) => readFileSync(join(root, f), "utf8").split("\n").flatMap((l, n) => (OLD.test(l) ? [`${f}:${n + 1}: ${l.trim()}`] : [])));
  assert.deepEqual(found, []);
});
