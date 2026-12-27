// Draft landing PRs in a slot's Runbook (shared/feature-pr-ready.js, hub/feature-pr-ready.js, feature-pr-ready.js): a
// repo set to it (`draft_prs`) opens its landing PRs as drafts, each with a task waiting for the user's Mark ready beside
// the land Step, over once the PR isn't a draft, merges or closes, whoever did it. The PR is watched as any other
// meanwhile. An agent marks only its own preview PR ready. On a real hub with a PR repo and a stand-in gh; the Slot view
// under Herdr's fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { slotView, SLOT } from "./feature-helpers.js";
import { drive, updates, at, waitsOnPr, URL_, CLEAN, DIRTY } from "./pr-helpers.js";
import { find, textOf } from "gpui-kit";

const DRAFTS = ["--draft-prs", "on"];
const DRAFT = { state: "OPEN", mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", isDraft: true };
const readies = (tasks) => tasks.filter((x) => x.for === "pr-ready");
const created = (r) => r.gh.split("\n").filter((l) => l.startsWith("pr create"));

test("a repo set to drafts opens its landing PR as one, with one task for the user just before its land Step; their Mark ready marks it, the task closes and the agent is told nothing; a draft again, a new one comes", (t) => {
  const r = drive(t, [["land"], ["pr", DRAFT], ["look"], ["look"], ["ready"], ["look"], ["pr", DRAFT], ["look"]], DRAFTS);
  assert.deepEqual(created(r).map((l) => l.endsWith("--draft")), [true]);
  const [task, ...more] = readies(r.after[2]);
  assert.deepEqual([task.kind, task.state, task.url, more.length], ["wait", "running", URL_, 0]);
  assert.match(task.text, /draft.*marked ready/i);
  const order = r.after[2].map((x) => x.address);
  assert.equal(order.indexOf(task.address), order.indexOf("land/go") - 1, "just above the land Step, in its Goal");
  waitsOnPr(r.after[2], "the land Step waits on the same landing");
  assert.equal(readies(r.after[3]).length, 1, "never two for one PR");
  assert.equal(r.results[4].code, 0, JSON.stringify(r.results[4]));
  assert.match(r.gh, /^pr ready https:\/\/github.com\/o\/demo\/pull\/7$/m);
  assert.equal(readies(r.after[5])[0].state, "done");
  assert.match(readies(r.after[5])[0].note, /ready for review/);
  assert.deepEqual(readies(r.after[7]).map((x) => x.state), ["done", "running"], "a draft again");
  waitsOnPr(r.after[7], "still the same landing");
  assert.ok(!r.sent.some((m) => /ready/i.test(m)), `the agent is asked nothing: ${r.sent.join("\n")}`);
});

test("with no setting a landing PR opens ready for review, and asks nothing", (t) => {
  const r = drive(t, [["land"], ["pr", { ...CLEAN, isDraft: false }], ["look"]]);
  assert.deepEqual(created(r).map((l) => l.includes("--draft")), [false]);
  assert.deepEqual(readies(r.after[2]), []);
});

test("a draft marked ready on GitHub, merged or closed closes its task too, saying which; one GitHub refuses to mark leaves it waiting", (t) => {
  for (const [then, says] of [[{ ...CLEAN, isDraft: false }, /ready for review/], [{ state: "MERGED", mergeCommit: { oid: "abcdef123" } }, /merged/], [{ state: "CLOSED" }, /closed/]]) {
    const r = drive(t, [["land"], ["pr", DRAFT], ["look"], ["pr", then], ["look"]], DRAFTS);
    assert.deepEqual(readies(r.after[4]).map((x) => x.state), ["done"], String(says));
    assert.match(readies(r.after[4])[0].note, says);
  }
  const refused = drive(t, [["land"], ["pr", DRAFT, "refused"], ["look"], ["ready"], ["look"]], DRAFTS);
  assert.notEqual(refused.results[3].code, 0);
  assert.match(refused.results[3].stderr, /GitHub is down/);
  assert.deepEqual(readies(refused.after[4]).map((x) => x.state), ["running"]);
});

test("a draft PR is watched as a ready one is: its reviews, comments, failed checks and conflict reach its slot the same", (t) => {
  const news = {
    reviews: [{ id: "r1", state: "CHANGES_REQUESTED", author: { login: "ana" }, body: "Rename it." }],
    comments: [{ id: "c1", author: { login: "bo" }, body: "Why here?" }],
    statusCheckRollup: [{ name: "lint", conclusion: "FAILURE" }],
  };
  const told = (isDraft) => {
    const r = drive(t, [["land"], ["pr", { ...DRAFT, mergeStateStatus: isDraft ? "BLOCKED" : "CLEAN", isDraft, ...news }], ["look"], ["look"], ["pr", { ...DIRTY, isDraft, ...news }], ["look"]], isDraft ? DRAFTS : []);
    assert.deepEqual(r.after[5].filter((x) => x.kind === "work" && /conflicts with main/.test(x.text)).map((x) => x.state), ["running"]);
    return r.sent.filter((m) => /pull\/7/.test(m)).map((m) => m.replace(/land\/s\d+/, "land/<step>"));
  };
  const draft = told(true);
  for (const says of [/changes requested: Rename it\./, /Comment on .* from bo: Why here\?/, /Checks failed on .*: lint/, /conflicts with main/]) assert.equal(draft.filter((m) => says.test(m)).length, 1, String(says));
  assert.deepEqual(draft, told(false));
});

test("an agent marks its own preview PR ready, never the slot's landing PR, nor one it didn't open", (t) => {
  const r = drive(t, [
    ["bus", "pr", { ready: true }],
    ["bus", "pr", { title: "Preview", draft: true }],
    ["bus", "pr", { ready: true }],
    ["bus", "pr", { ready: true, head: "elsewhere" }],
    ["land"],
    ["bus", "pr", { ready: true }],
    ["bus", "pr", {}],
  ], DRAFTS);
  assert.notEqual(r.results[0].code, 0);
  assert.match(r.results[0].stderr, /no work PR/i);
  assert.equal(r.results[2].code, 0, JSON.stringify(r.results[2]));
  assert.match(r.results[2].stdout, /pull\/7.*ready for review/);
  assert.match(r.results[3].stderr, /no work PR.*elsewhere/i);
  assert.notEqual(r.results[5].code, 0);
  assert.match(r.results[5].stderr, /landing PR.*only the user/i);
  assert.match(r.results[6].stderr, /needs a title/);
  assert.equal(r.gh.match(/^pr ready/gm).length, 1, "GitHub asked once, for the preview alone");
});

// The land Runbook's go waiting on its draft PR, with the task the hub put before it.
const LANDING = {
  template: null, held: false, next: 3,
  sections: { "": [
    { add: { id: "pr-ready", kind: "wait", text: "The PR is a draft. Reviewers aren't asked until it's marked ready.", with: { for: "pr-ready", url: URL_ }, beside: true }, after: null, by: null, at: "2026-12-23T00:00:00Z" },
    { add: { id: "go", kind: "action", text: "Land t1.", with: { action: "land" } }, after: "pr-ready", by: null, at: "2026-12-23T00:00:00Z" },
  ] },
  states: { "pr-ready": { state: "running", at: "2026-12-23T00:01:00Z", by: null }, go: { state: "running", at: "2026-12-23T00:00:30Z", by: null, waiting: { landing: true } } },
};
const RECORD = { landing: { method: "pr", state: "pr", url: URL_, at: "2026-12-23T00:00:30Z" } };
const draft = (yes) => ({ landings: { [SLOT]: { url: URL_, base: "main", repo: "demo", draft: yes } } });

test("the Slot view's task has Mark ready, in its row and its popup, asking the hub to mark it, and nothing to press once it's ready", async () => {
  const v = await slotView({ runbook: LANDING }, { record: RECORD, state: draft(true) });
  const row = find(v.view.render(v.theme), "slot-step-pr-ready");
  assert.match(textOf(row), /mark PR 7 ready/);
  assert.match(textOf(row), /Mark ready/);
  assert.doesNotMatch(textOf(row), /Done|Approve/, "only its own button closes it");
  find(row, "slot-step-pr-ready-ready").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.ok(v.calls.some((c) => c.join(" ").includes(`land ready ${SLOT}`)), JSON.stringify(v.calls));
  assert.match(textOf(v.popup({ dialog: "slot-task", slot: SLOT, address: "pr-ready", after: null }).render(v.theme)), /Mark ready/);
  const now = await slotView({ runbook: LANDING }, { record: RECORD, state: draft(false) });
  assert.doesNotMatch(textOf(now.view.render(now.theme)), /Mark ready/);
});
