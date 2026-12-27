// The issue popup (feature-issue.js): an issue's details, opened from wherever an issue is named.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { slotView, issuesState } from "./feature-helpers.js";

// The popup of `repo`'s issue `slug`, with these issues (and `state`) in the hub's State: { p (the popup, its own
// fields), draw(), calls, cx, fake, event }.
async function issuePopup(slug, issues, { repo = "demo", state = {}, exec = null } = {}) {
  const made = issuesState(issues);
  const v = await slotView({}, { state: { ...state, ...made, slots: { ...made.slots, ...state.slots } }, exec });
  const shown = v.popup({ dialog: "issue-show", repo, slug });
  return { ...v, p: shown.shown, draw: () => shown.render(v.cx) };
}

test("an issue's popup: its waiting plan listed in its Documents to open and approve on its page (no Approve of its own, never called out: a Runbook's Wait asks), a comment added there, Edit opens its dialog", async () => {
  const { p, draw, cx, calls, fake } = await issuePopup("the-work", [{ slug: "the-work", title: "The work", repos: ["demo"], plans: [{ name: "Plan", doc: true, target: "plan", approved: null }] }]);
  assert.ok(!textOf(draw()).includes("waits for your review"), "no callout of its own: the slot's Runbook asks");
  assert.ok(find(draw(), "iv-plan-0") && textOf(find(draw(), "iv-plan-0")).includes("Waiting for you") && !find(draw(), "iv-plan-approve-0"), "listed, opened from its row, never approved here");
  p.commentInput.set_value("Looks right");
  find(draw(), "iv-comment").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.join(" ").includes("issue comment demo#the-work") && c.includes("Looks right")), JSON.stringify(calls));
  find(draw(), "iv-edit").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "issue", slug: "demo#the-work" }, "Edit opens the issue's dialog");
});

test("an issue's popup shows its slots, leash, plans and documents", async () => {
  // t1 in demo and in other, each repo's own issue: demo's popup shows demo's slots alone.
  const issues = [
    { slug: "t1", title: "Two repos", type: "feature", leash: "gated", repos: ["demo", "other"], slots: [{ repo: "demo", status: "stopped", lead: true }, { repo: "other", status: "not started" }],
      plans: [{ name: "Phase 1", target: "plan", doc: true, approved: null }], body: "Do it." },
    { slug: "t2", title: "Later", repos: [], slots: [] },
  ];
  // demo@old: a slot of demo that landed for it before.
  const { draw, cx, calls, fake } = await issuePopup("t1", issues, { state: {
    repos: ["org/demo", "org/other"],
    docs: { t1: { plan: { title: "The plan", versions: [{ n: 2 }] } } },
    slots: { "demo@old": { machine: "mini", properties: [], badges: [], issue: "t1", landing: { state: "landed", note: "abc123", at: "t" } } },
  } });
  const detail = textOf(draw());
  for (const want of ["Two repos", "Held", "Edit", "Close", "t1 · feature · Medium · 1 of 2 landed", "Start demo@t1", "demo@old", "landed · abc123", "stopped", "Gated", "plan first and wait for your approval", "Waiting for you", "Do it."]) assert.ok(detail.includes(want), want);
  for (const gone of ["Lead", "Make lead", "No lead", "works on it, in the group", "waits for your review"]) assert.ok(!detail.includes(gone), `no ${gone}: an issue names no group or lead`);
  assert.ok(!detail.includes("other@t1"), "other's t1 is other's own issue");
  assert.ok(!detail.includes("plan · version 2"), "a plan's document is listed once, as the plan");
  const said = () => calls.map((c) => c.join(" "));
  // Each slot names the group it works in, opened from it.
  const group = find(draw(), "iv-group-demo@t1");
  assert.ok(group, "its slot's group, named on its row");
  assert.ok(detail.includes(textOf(group)));
  group.handlers.on_click(null, cx);
  assert.equal(fake.overlays.at(-1).props.dialog, "group");
  // Its slot's space, here or on another machine.
  for (const [id, machine] of [["sp9", "mini"], ["sp10", "laptop"]]) {
    fake.spaces = [{ id, machine, folder: "/u/.herdr/worktrees/demo/t1" }];
    find(draw(), "iv-slot-demo@t1").handlers.on_click(null, cx);
    assert.deepEqual(fake.runs.at(-1), ["space.select", { id }]);
  }
  find(draw(), "iv-leash").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(said().some((c) => c.includes("issue leash demo#t1 free")));
});

test("an issue's popup: a slot started whose agent isn't running is stopped, and Start brings it back on its own machine", async () => {
  const issues = [{ slug: "t7", title: "Seven", leash: "free", repos: ["demo"], slots: [{ repo: "demo", status: "stopped", machine: "box" }] }];
  const calls = [];
  const exec = async (_cmd, args, opts) => {
    calls.push([opts?.on ?? null, args.join(" ")]);
    return { code: 0, stdout: "{}", stderr: "" };
  };
  const { draw, cx, fake, event } = await issuePopup("t7", issues, { state: { hub: { machines: ["box", "mini"] } }, exec });
  fake.shared["coordinator.checks"] = { box: { problems: [], at: Date.now() } };
  fake.coordCurrent = ["mini", "box"];
  const tree = draw();
  assert.ok(textOf(tree).includes("stopped · t7 · box"), "its agent closed: stopped, its branch, on its machine");
  assert.ok(!find(tree, "iv-on"), "no machine to pick: it starts where it was");
  find(tree, "iv-start").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some(([, a]) => a.includes("issue start demo#t7 --slot demo@t7 --on box")), JSON.stringify(calls));
  assert.ok(!fake.runs.some(([n]) => n === "space.new"), "the hub opens its space, never the mod");
  // Its agent running, as the hub read it from herdr-core (not this app's Herdr, which shows no space for it).
  await event({ type: "agents.read", agents: { "demo@t7": { machine: "box", address: "box/t1", status: "working" } } });
  const running = draw();
  assert.ok(textOf(running).includes("working · t7 · box") && !find(running, "iv-start"), "its agent running: working, nothing to start");
});

test("an issue's comments, links, what it waits on, and its order are shown and changed from its view", async () => {
  const issues = [{ slug: "t3", title: "Third", repos: ["demo"], blocked_by: ["first"], blocked: ["first"], links: [{ label: "Ticket", url: "https://x.example.com/9" }], comments: [{ by: "the user", at: "2026-11-12T00:00:00Z", text: "go slow" }] }];
  const { p, draw, cx, calls } = await issuePopup("t3", issues);
  // Its order among the open ones, in its header.
  find(draw(), "iv-move-top").handlers.on_click(null, cx);
  await cx.settle();
  const text = textOf(draw());
  for (const want of ["Waits on first: it starts once that has landed.", "Waits on", "not landed yet", "Links", "Ticket", "https://x.example.com/9", "Comments", "You", "go slow"]) assert.ok(text.includes(want), want);
  p.commentInput.set_value("now faster");
  find(draw(), "iv-comment").handlers.on_click(null, cx);
  await cx.settle();
  find(draw(), "iv-wait-new").handlers.on_click(null, cx);
  p.waitInput.set_value("second");
  find(draw(), "iv-wait").handlers.on_click(null, cx);
  await cx.settle();
  find(draw(), "iv-link-new").handlers.on_click(null, cx);
  p.linkLabel.set_value("Spec");
  p.linkUrl.set_value("https://x.example.com/spec");
  find(draw(), "iv-link-add").handlers.on_click(null, cx);
  await cx.settle();
  const said = calls.map((c) => c.join(" "));
  for (const want of ["issue comment demo#t3 now faster", "issue block demo#t3 second", "issue link demo#t3 Spec https://x.example.com/spec", "issue move demo#t3 top"]) assert.ok(said.some((c) => c.includes(want)), want);
});

test("an issue's comment is edited or removed from its view, on hover, and an edited one says so", async () => {
  const issues = [{ slug: "t3", title: "Third", repos: ["demo"], comments: [{ by: "the user", at: "2026-11-12T00:00:00.000Z", text: "go wide" }, { by: "api@t3", at: "2026-11-12T01:00:00.000Z", edited: "2026-11-12T02:00:00.000Z", text: "on it" }] }];
  const { p, draw, cx, calls } = await issuePopup("t3", issues);
  const text = textOf(draw());
  assert.ok(text.includes("edited") && text.includes("on it"));
  assert.equal(find(draw(), "iv-comment-0-edit"), null, "nothing to change until hovered");
  find(draw(), "iv-comment-0").handlers.on_hover(true, cx);
  find(draw(), "iv-comment-0-edit").handlers.on_click(null, cx);
  assert.equal(p.editInput.value(), "go wide");
  p.editInput.set_value("go narrow");
  find(draw(), "iv-comment-0-save").handlers.on_click(null, cx);
  await cx.settle();
  assert.equal(p.editing, null);
  find(draw(), "iv-comment-1").handlers.on_hover(true, cx);
  find(draw(), "iv-comment-1-remove").handlers.on_click(null, cx);
  await cx.settle();
  const said = calls.map((c) => c.join(" "));
  for (const want of ["issue comment demo#t3 --at 2026-11-12T00:00:00.000Z go narrow", "issue comment demo#t3 --at 2026-11-12T01:00:00.000Z --remove"]) assert.ok(said.some((c) => c.includes(want)), want);
});

test("an issue's actions, from the profiles on for its repos, give its slots the action's task", async () => {
  const issues = [{ slug: "t5", title: "Fifth", repos: ["demo"], slots: [{ repo: "demo", status: "working" }] }];
  // The user's profile on for every repo gives Review; the repo's own, read by the hub, gives Release; another
  // repo's gives nothing here.
  const { draw, cx, calls } = await issuePopup("t5", issues, { state: {
    repos: ["org/demo", "org/other"],
    profiles: { mine: { on_for: ["*"], actions: [{ label: "Review", task: "Review the work." }] }, theirs: { on_for: ["org/other"], actions: [{ label: "Elsewhere", task: "x" }] } },
    repoOwn: { "org/demo": { settings: {}, profiles: [{ name: "team", on_for: ["*"], actions: [{ label: "Release", task: "Cut a release." }] }], error: null } },
  } });
  const tree = draw();
  assert.ok(textOf(tree).includes("Release") && textOf(tree).includes("Review"), "the repo's own first, then the user's");
  assert.ok(!textOf(tree).includes("Elsewhere"), "only profiles on for its repos");
  find(tree, "iv-action-1").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.join(" ").includes("send demo@t5 Review: Review the work.")), JSON.stringify(calls));
});

test("an issue's popup lists slots of two groups working on it at once, each with its own group, and offers no lead action", async () => {
  const issues = [{ slug: "t1", title: "Shared", repos: ["demo"], slots: [] }];
  const at = { machine: "mini", properties: [], badges: [], issue: "t1" };
  const { draw, cx, fake } = await issuePopup("t1", issues, { state: {
    repos: ["org/demo"],
    groups: { alpha: { name: "Alpha", repos: [], lead: "demo@a" }, beta: { name: "Beta", repos: [], lead: null } },
    slots: { "demo@a": { ...at, group: "alpha" }, "demo@b": { ...at, group: "beta" } },
  } });
  const tree = draw();
  assert.equal(textOf(find(tree, "iv-group-demo@a")), "Alpha");
  assert.equal(textOf(find(tree, "iv-group-demo@b")), "Beta");
  const text = textOf(tree);
  for (const gone of ["Lead", "Make lead", "No lead"]) assert.ok(!text.includes(gone), gone);
  assert.ok(!find(tree, "iv-lead-demo@a") && !find(tree, "iv-lead-demo@b"));
  find(tree, "iv-group-demo@b").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "group", id: "beta" });
});

test("an open issue's popup sends it on to another of the hub's repos the user picks, then shows the issue opened there", async () => {
  const { draw, cx, calls, p } = await issuePopup("group-name", [{ slug: "group-name", title: "Show the group name", repos: ["demo"] }], { state: { repos: ["org/demo", "org/other", "org/third"] } });
  assert.ok(!find(draw(), "iv-send-other"), "its repos listed only once Send to is clicked");
  find(draw(), "iv-send").handlers.on_click(null, cx);
  const listed = textOf(draw());
  assert.ok(listed.includes("other") && listed.includes("third"), listed);
  assert.ok(!find(draw(), "iv-send-demo"), "never its own repo");
  find(draw(), "iv-send-other").handlers.on_click(null, cx);
  await cx.settle();
  const sent = calls.find((c) => c.join(" ").includes("--action forward"));
  assert.deepEqual(sent.slice(0, 5), ["feature", "feedback", "demo", "--action", "forward"]);
  assert.deepEqual(JSON.parse(sent.input), { issue: "demo#group-name", to: "other" });
  assert.deepEqual([p.repo, p.slug], ["other", "group-name"], "the popup goes on to the issue sent on");
});

test("an issue's popup: a slot done with it, its Goal for it removed, is said so and never offered to Start, which makes a new one", async () => {
  const at = "2026-12-01T00:00:00.000Z";
  const runbook = { template: null, held: false, next: 2, states: {}, copies: {}, sections: { "": [{ add: { id: "created", include: ["created"], issue: "filed" }, after: null, by: null, at }, { remove: "created", by: null, at }] } };
  const { draw, cx, calls } = await issuePopup("filed", [{ slug: "filed", title: "Handed on", repos: ["demo"], slots: [] }], { state: { repos: ["org/demo"], slots: { "demo@lead": { machine: "mini", properties: [], badges: [], issue: "demo#filed", plugins: { runbook } } } } });
  const detail = textOf(draw());
  for (const want of ["Open", "demo@lead", "done with it, not landed"]) assert.ok(detail.includes(want), `${want}: ${detail}`);
  for (const gone of ["Start demo@lead", "Held", "0 of 1 landed"]) assert.ok(!detail.includes(gone), gone);
  find(draw(), "iv-start").handlers.on_click(null, cx);
  await cx.settle();
  const start = calls.map((c) => c.join(" ")).find((c) => c.includes("issue start demo#filed"));
  assert.ok(start && !start.includes("--slot"), start);
});
