// Follower asks (shared/feature-follower-asks.js, hub/feature-follower-asks.js, feature-follower-asks.js): a group's
// lead asking the user to bring another repo in, kept on the group until the user answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { scratch, makeHub, coord, node, placeOn } from "./helpers.js";
import { hubCalls, slotView, issuesState } from "./feature-helpers.js";

test("a lead's ask is kept on its group and told to the user; Decline drops it and tells the lead; Approve brings the repo in on the lead's branch and tells the lead; a repo taken off the hub's list takes its ask", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web", "db"]) coord(home, ["repos", "add", `org/${r}`]);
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
    // As the agent's bus and the user's console send them.
    const ask = (slot, repo) => handle(slot, "follower", { repo }, (args) => run(args, { as: slot }));
    const answer = (repo, answer) => handleUser("follower", { group: "team", repo, ...(answer ? { answer } : {}) }, (args, _env, input) => run(args, { input }));
    const asks = () => (hubLog().state().groups.team.plugins?.["follower-asks"]?.items ?? []).map((x) => [x.repo, x.by, x.issue ?? null]);
    const out = {};
    out.noLead = await ask("demo@t8", "web");
    await run(["group", "lead", "team", "demo"]);
    out.notLead = await ask("api@t8", "web");
    out.inAlready = await ask("demo@t8", "api");
    out.asked = await ask("demo@t8", "web");
    out.kept = asks();
    out.declined = await answer("web", "no");
    out.afterNo = asks();
    out.noneToDecline = await answer("web", "no");
    await ask("demo@t8", "web");
    out.approved = await answer("web", "yes");
    out.afterYes = asks();
    out.slots = JSON.parse(out.approved.out).slots.map((s) => [s.slot, s.branch]);
    await ask("demo@t8", "db");
    hubLog().append({ type: "repos.set", repos: ["org/demo", "org/api", "org/web"] });
    out.afterGone = asks();
    console.log(JSON.stringify(out));`);
  assert.match(r.noLead.err, /Only the group's lead can/, "no lead, no asking");
  assert.match(r.notLead.err, /Only the group's lead can/);
  assert.match(r.inAlready.err, /api is in team already/);
  assert.equal(r.asked.code, 0, r.asked.err);
  assert.deepEqual(r.asked.sent, [{ from: "demo@t8", to: "user", message: "demo@t8 asks to bring web into the group team as its follower: answer in Coordinator." }]);
  assert.deepEqual(r.kept, [["web", "demo@t8", "demo#t8"]]);
  assert.deepEqual([r.declined.code, r.afterNo, r.declined.sent.map((m) => [m.from, m.to, m.message])], [0, [], [["the user", "demo@t8", "The user declined bringing web into team."]]]);
  assert.match(r.noneToDecline.err, /team's lead hasn't asked for web/);
  assert.equal(r.approved.code, 0, r.approved.err);
  assert.deepEqual(r.slots, [["demo@t8", "t8"], ["api@t8", "t8"], ["web@t8", "t8"]], "a slot of web placed on its lead's branch, in the lead's group");
  assert.deepEqual(r.afterYes, []);
  assert.match(r.approved.sent.find((m) => m.to === "demo@t8").message, /^web@t8 follows you now, on demo#t8: it starts on your machine/);
  assert.deepEqual(r.afterGone, [], "the ask for db went with db");
});

test("an agent's follower bus type asks on its own group: a slot that isn't its group's lead is refused", (t) => {
  const r = hubCalls(t, [["bus", "follower", { repo: "web" }]]);
  assert.match(r.results[0].stderr ?? r.results[0].error ?? JSON.stringify(r.results[0]), /Only the group's lead can/);
});

test("a group's old asks are moved once under plugins as its log opens", (t) => {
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
    const again = (await import(mod + "/worker/log.js")).openLog(dir).state();
    console.log(JSON.stringify({ group: s.groups.team, moves: s.imported.filter((x) => x === "feature:follower-asks").length, same: JSON.stringify(again.groups.team) === JSON.stringify(s.groups.team) }));`);
  assert.deepEqual(r.group.plugins["follower-asks"], { items: [{ repo: "web", by: "demo@team", at: "t" }] });
  assert.ok(!("follower_requests" in r.group));
  assert.equal(r.moves, 1);
  assert.ok(r.same);
});

// The popups, drawn with a group whose lead asked for web on t3.
const led = (issue) => ({ groups: { t3: { name: "t3", repos: ["demo"], lead: "demo@t3", created: "t", plugins: { "follower-asks": { items: [{ repo: "web", by: "demo@t3", at: "t", ...(issue ? { issue } : {}) }] } } } } });
async function popupOf(props, issue) {
  const made = issuesState([{ slug: "t3", title: "Led", leash: "free", repos: ["demo"], slots: [{ repo: "demo", status: "working", lead: true, machine: "box" }] }]);
  const v = await slotView({}, { state: { ...made, ...led(issue), slots: { ...made.slots, "demo@t3": { ...made.slots["demo@t3"], issue: "demo#t3" } } } });
  const shown = v.popup(props);
  return { ...v, draw: () => shown.render(v.cx) };
}

test("a lead's ask shows on its issue's popup with Approve and Decline, which answer it", async () => {
  const { draw, cx, calls, fake } = await popupOf({ dialog: "issue-show", repo: "demo", slug: "t3" }, "demo#t3");
  const text = textOf(draw());
  assert.ok(text.includes("demo@t3 asks to bring web into t3, following its lead.") && text.includes("Approve") && text.includes("Decline"), text);
  find(draw(), "iv-follow-no-0").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(calls.at(-1), ["feature", "follower-asks", "t3", "--action", "answer", "--json"]);
  find(draw(), "iv-follow-yes-0").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(calls.at(-1), ["feature", "follower-asks", "t3", "--action", "answer", "--json"]);
  assert.ok(JSON.stringify(fake.shared["coordinator.notices"] ?? "").includes("web follows in t3"), "the user told where it starts");
});

test("an ask on another issue isn't shown on this issue's popup", async () => {
  const { draw } = await popupOf({ dialog: "issue-show", repo: "demo", slug: "t3" }, "demo#other");
  assert.ok(!find(draw(), "iv-follow-0"));
});

test("a lead's asks show in its group's dialog with Approve and Decline", async () => {
  const { draw, cx, calls } = await popupOf({ dialog: "group", id: "t3" }, "demo#t3");
  assert.ok(textOf(draw()).includes("demo@t3 asks to bring web in, following it on demo#t3."), textOf(draw()));
  find(draw(), "gd-follow-yes-0").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(calls.at(-1), ["feature", "follower-asks", "t3", "--action", "answer", "--json"]);
});
