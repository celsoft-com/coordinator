// Followers (hub/feature-followers.js): a repo brought into a group at once, by its lead (`follower` on its bus) or by
// the user (`follower` on the console's), a slot of it placed on the lead's branch. And Follower asks, no longer kept
// (shared/feature-follower-asks.js): its old data still moves and replays, and shows nowhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf } from "gpui-kit";
import { scratch, makeHub, makeRepo, coord, node, placeOn } from "./helpers.js";
import { hubCalls, slotView, issuesState } from "./feature-helpers.js";

test("a lead's follower brings a repo in at once on its branch, with or without a checkout, nothing asked; the user's tells the lead; anyone else is refused", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web", "ui"]) coord(home, ["repos", "add", `org/${r}`]);
  makeRepo(home, "db");
  coord(home, ["issue", "new", "t8", "Followers", "--repos", "demo"]);
  for (const r of ["demo", "api"]) placeOn(home, r, "t8", "team");
  node(home, `const i = await import(mod + "/worker/issues.js"); i.workOn("demo@t8", "demo#t8"); console.log("{}");`);
  const r = node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const { handle, handleUser } = await import(mod + "/hub/bus.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const sent = [];
    const methods = { send: (m) => (sent.push({ from: m.from?.slot ?? m.from?.name, to: m.to, message: m.message }), { state: "delivered" }) };
    const run = async (args, { as = null, input } = {}) => {
      const n = sent.length;
      const x = await runHere(args, { as, input, methods });
      return { code: x.code, out: x.stdout, err: x.stderr, sent: sent.slice(n) };
    };
    // As the agent's bus and the user's console send them, the input as each passes it.
    const bring = (slot, repo) => handle(slot, "follower", { repo }, (args, env, input) => run(args, { as: env.COORD_AS_SLOT, input }));
    const user = (repo) => handleUser("follower", { group: "team", repo }, (args, _env, input) => run(args, { input }));
    const out = {};
    out.noLead = await bring("demo@t8", "web");
    await run(["group", "lead", "team", "demo"]);
    out.notLead = await bring("api@t8", "web");
    out.noCheckout = await bring("demo@t8", "web");
    out.checkout = await bring("demo@t8", "db");
    out.user = await user("ui");
    const s = hubLog().state();
    out.slots = Object.entries(s.slots).filter(([k, v]) => (v.group ?? k.split("@")[1]) === "team").map(([k, v]) => [k, v.branch ?? null]).sort();
    out.asks = s.groups.team.plugins?.["follower-asks"]?.items ?? [];
    console.log(JSON.stringify(out));`);
  assert.match(r.noLead.err, /Only the group's lead can/, "no lead, no follower");
  assert.match(r.notLead.err, /Only the group's lead can/);
  for (const [x, slot] of [[r.noCheckout, "web@t8"], [r.checkout, "db@t8"]]) {
    assert.equal(x.code, 0, x.err);
    const a = JSON.parse(x.out);
    assert.deepEqual([a.slot, a.group], [slot, "team"]);
    assert.match(a.next, new RegExp(`^${slot} follows you now: give it work with \`start\`, naming it as the slot`));
    assert.deepEqual(x.sent, [], "the lead brought it in itself: nothing told, nothing for the user to answer");
  }
  assert.equal(r.user.code, 0, r.user.err);
  assert.deepEqual(r.user.sent.map((m) => [m.from, m.to]), [["the user", "demo@t8"]]);
  assert.match(r.user.sent[0].message, /^ui@t8 follows you now: give it work with `start`/);
  assert.deepEqual(r.slots.filter(([k]) => ["web@t8", "db@t8", "ui@t8"].includes(k)), [["db@t8", "t8"], ["ui@t8", "t8"], ["web@t8", "t8"]], "each on its lead's branch, in its group");
  assert.deepEqual(r.asks, [], "nothing asked");
});

test("an agent's follower runs through the hub's API with its body as input: a slot that isn't its group's lead is refused, the lead's brings the repo in", (t) => {
  const r = hubCalls(t, [
    ["bus", "follower", { repo: "demo" }],
    ["user", ["group", "lead", "default", "demo@t1"]],
    ["bus", "follower", { repo: "demo" }],
  ]);
  assert.match(r.results[0].stderr ?? JSON.stringify(r.results[0]), /Only the group's lead can/);
  assert.equal(r.results[2].code, 0, JSON.stringify(r.results[2]));
  assert.match(JSON.parse(r.results[2].stdout).slot, /^demo@/);
});

test("a group's old asks are moved once under plugins as its log opens, and a lead's old ask replays", (t) => {
  const home = scratch(t);
  const r = node(home, `
    const { openLog } = await import(mod + "/worker/log.js");
    const dir = process.env.HOME + "/.local/state/coordinator/log";
    const log = openLog(dir);
    // The log as a hub had it before Follower asks was a Feature: its earlier moves made, then a lead's ask kept.
    const { IMPORTS } = await import(mod + "/worker/imports.js");
    for (const [area, read] of Object.entries(IMPORTS)) log.append({ type: "area.imported", area, data: read(process.env.HOME + "/.local/state/coordinator") });
    for (const type of ["groups.made", "groups.defaulted", "issues.split"]) log.append({ type });
    log.append({ type: "repos.set", repos: ["org/demo", "org/web"] });
    log.append({ type: "group.saved", name: "team", group: { name: "team", repos: ["demo"], lead: null, created: "t", follower_requests: [{ repo: "web", by: "demo@team", at: "t" }] } });
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const s = hubLog(dir).state();
    // An ask as the Feature kept them, from a log before it was retired: replayed, changing nothing.
    hubLog(dir).append({ type: "plugin.changed", feature: "follower-asks", group: "team", change: { repo: "web" }, by: "demo@team" });
    const again = (await import(mod + "/worker/log.js")).openLog(dir).state();
    console.log(JSON.stringify({ group: s.groups.team, moves: s.imported.filter((x) => x === "feature:follower-asks").length, same: JSON.stringify(again.groups.team) === JSON.stringify(s.groups.team) }));`);
  assert.deepEqual(r.group.plugins["follower-asks"], { items: [{ repo: "web", by: "demo@team", at: "t" }] });
  assert.ok(!("follower_requests" in r.group));
  assert.equal(r.moves, 1);
  assert.ok(r.same);
});

test("an old ask kept on a group shows in neither its issue's popup nor its dialog", async () => {
  const made = issuesState([{ slug: "t3", title: "Led", leash: "free", repos: ["demo"], slots: [{ repo: "demo", status: "working", lead: true, machine: "box" }] }]);
  const groups = { t3: { name: "t3", repos: ["demo"], lead: "demo@t3", created: "t", plugins: { "follower-asks": { items: [{ repo: "web", by: "demo@t3", at: "t", issue: "demo#t3" }] } } } };
  const v = await slotView({}, { state: { ...made, groups, slots: { ...made.slots, "demo@t3": { ...made.slots["demo@t3"], issue: "demo#t3" } } } });
  for (const props of [{ dialog: "issue-show", repo: "demo", slug: "t3" }, { dialog: "group", id: "t3" }]) {
    const text = textOf(v.popup(props).render(v.cx));
    assert.ok(text.includes("t3") && !text.includes("asks to bring") && !text.includes("Approve"), text);
  }
});
