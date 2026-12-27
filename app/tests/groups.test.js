// Groups on a hub: the user makes and names a group, which holds slots (each placed as every slot is, its address and
// worktree named for its branch), never repos or a branch; makes one slot its lead (the rest follow it, each told in
// its brief); its slots work on issues, an issue naming no group of its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";
import { MOD, scratch, makeHub, makeRepo, startSlot, onIssue, coord, json, node, sh, keepProfile, slotRecord, placeOn } from "./helpers.js";

// The word for what groups replaced, built from pieces so this file doesn't hold it.
const OLD = new RegExp(`(?<![-\\w])${["tr", "ack"].join("")}s?\\b`, "i");

// Landed, then settled on its issue as the landed Runbook's settle Step does: { ...the landing, issue: what settle said }.
const land = (home, cwd) =>
  node(home, `const { Landings } = await import(mod + "/hub/land.js"); const l = new Landings({ landings: {}, save() {} }, { hc: () => "", tell: () => {}, addressOf: () => null });
    const r = await l.land({ cwd: ${JSON.stringify(cwd)} }); console.log(JSON.stringify({ ...r, issue: l.settleIssue(r.slot) }));`);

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
  assert.match(coord(home, ["group", "edit", "web-team", "--icon", "unicorn"]).err, /No Lucide icon is named unicorn/);
  assert.equal(json(home, ["group", "edit", "web-team", "--icon", "database-zap"]).icon, "database-zap", "any of Lucide's icons");
  assert.match(coord(home, ["group", "new", "Lab", "--icon", "../../x"]).err, /No Lucide icon is named/, "never a path");
  assert.equal(json(home, ["group", "new", "Lab", "--icon", "flask-conical"]).icon, "flask-conical", "picked as it's made");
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
    console.log(JSON.stringify({ code: r.code, err: r.stderr, group: r.code ? null : JSON.parse(r.stdout), told: Object.fromEntries(sent.filter((m) => !m.message.startsWith("Your current Step")).map((m) => [m.to, m.message])) }));`);
  let r = lead("demo@fix-b");
  assert.equal(r.group.lead, "demo@fix-b", r.err);
  assert.match(r.told["demo@fix-b"], /^You lead the group Default: its other slots follow you \(demo@fix-a\)/);
  leadsByTheGuidelines(r.told["demo@fix-b"]);
  assert.equal(r.told["demo@fix-a"], undefined, "a follower isn't told; it reads its group when it needs to");
  assert.ok(!("lead" in json(home, ["issue", "fix-a"])), "an issue names no lead: its slots' groups do");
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
    console.log(JSON.stringify({ code: r.code, err: r.stderr, group: r.code ? null : JSON.parse(r.stdout), told: Object.fromEntries(sent.filter((m) => !m.message.startsWith("Your current Step")).map((m) => [m.to, m.message])) }));`);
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

test("a group works on more than one issue; each slot works on one at a time and lands for it, and slots of two groups work on one issue at once", (t) => {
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
  assert.deepEqual(json(home, ["issue", "demo#first"]).slots.map((x) => [x.slot, x.group]), [["demo@first", "team"]]);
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
  // api@second, started, holds api#second; a slot of another group works on it beside it.
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); writeSlot("api@second", { machine: "hub" }); console.log("{}");`);
  assert.equal(json(home, ["issue", "api#second"]).state, "held");
  assert.equal(onIssue(home, "api", "second", "other", "second-b"), "api@second-b");
  const i = json(home, ["issue", "api#second"]);
  assert.deepEqual(i.slots.map((x) => [x.slot, x.group]), [["api@second", "team"], ["api@second-b", "other"]]);
  assert.ok(!("group" in i) && !("lead" in i) && !("owner" in i), "an issue names no group, lead or owner");
});

// The three guidelines every lead is given, wherever it's told it leads (its start's brief, or the message making it lead).
function leadsByTheGuidelines(text) {
  assert.match(text, /Every lead follows the same three guidelines:/);
  assert.match(text, /\n- Leaders decide: make the calls your followers would otherwise wait on, and ask the user, in your Runbook, only what only the user can decide\./, "leaders decide");
  assert.match(text, /\n- Leaders move their followers forward, proactively: you keep the group's work as tasks and hand it out; never build/, "leaders move followers forward");
  assert.match(text, /\n- Leaders keep things clean: a finished follower's slot goes completely/, "leaders keep things clean");
  assert.match(text, /Your lead Runbook \(in your Runbooks\) says how you hand out the group's work\./, "its lead Runbook drives the work");
  assert.doesNotMatch(text, /wake-up|`start`, naming no slot/, "how it hands out work is its lead Runbook's, never the brief's");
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
  assert.ok(!("lead" in json(home, ["issue", "demo#t9"])), "an issue names no lead; its slot's group does");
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
  // How a lead hands out the group's work is its lead Runbook's, never its brief's.
  const lead = SHIPPED.lead.items.map((x) => x.text).join("\n");
  assert.deepEqual(SHIPPED.lead.on, ["lead"]);
  assert.match(lead, /You keep the group's work: never build, fix or plan a task yourself\./, "the lead never works a task itself");
  assert.match(lead, /Start every ready task at once with `start`, naming no slot and no group: each gets a one-off follower of its own in your group/, "each ready task to a new slot in the lead's group, in parallel");
  assert.match(lead, /one for each follower pending or working, naming its issue \(a hint of up to three words, then its slug/, "a task per follower at work");
  assert.match(lead, /Close each task once its follower lands or is closed/);
  assert.ok(!SHIPPED.lead.items.some((x) => x.with?.action === "wake"), "no wake-up: the hub tells it as a follower needs it");
  assert.doesNotMatch(r.prompt, /at most one follower/, "no cap on followers of a repo");
  assert.match(r.prompt, /There's no coord command for you: coord is the system's own\./, "every agent is told the bus is its only way to Coordinator");
  assert.doesNotMatch(r.prompt, OLD, "no brief speaks of the old concept");
  assert.match(r.follower, /^demo@t9 leads the group team/);
  assert.equal(r.sent, "queued");
  assert.deepEqual(r.waiting, { "api@t9": 1 });
  assert.match(r.refused, /There's no slot web@t9/);
  coord(home, ["group", "lead", "team", "none"]);
  assert.equal(json(home, ["group", "team"]).lead, null);
});

test("a profile's words for the lead events reach the slot made lead or no longer leading, and the lead as a follower is added", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) makeRepo(home, r);
  keepProfile(home, "team", { on_for: ["*"], handlers: { lead_given: ["Agree a plan with your lead."], lead_cleared: ["Carry on as peers."], follower_added: ["Brief the new follower."], follower_removed: ["Drop its part from the plan."] } });
  coord(home, ["issue", "new", "t7", "Together", "--repos", "demo,api"]);
  startSlot(home, "demo", "t7", "team");
  startSlot(home, "api", "t7", "team");
  const run = (args, input) => node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const r = await runHere(${JSON.stringify(args)}, { input: ${JSON.stringify(input)}, methods: { send: (m) => (sent.push({ to: m.to, message: m.message }), { state: "delivered" }) } });
    console.log(JSON.stringify({ code: r.code, err: r.stderr, sent }));`);
  const given = run(["group", "lead", "team", "demo"]);
  assert.equal(given.code, 0, given.err);
  assert.deepEqual(given.sent.map((m) => [m.to, /Agree a plan with your lead\.$/.test(m.message)]), [["demo@t7", true], ["demo@t7", false]], "only the slot made lead told, then handed its lead Runbook's Step");
  assert.match(given.sent[1].message, /^Your current Step, lead\/tasks:/);
  const added = run(["feature", "followers", "team", "--action", "bring"], JSON.stringify({ repo: "web" }));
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
