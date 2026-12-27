// PR updates in a slot's Runbook (shared/feature-pr-update.js, hub/feature-pr-update.js, feature-pr-update.js): a
// landing PR behind its base puts a task waiting for the user beside the land Step, over once the PR is up to date,
// merged or closed, whoever did it, and one that conflicts gives the agent its rebase as a Step, the land Step waiting
// on the same landing throughout. On a real hub with a PR repo and a stand-in gh; the Slot view under Herdr's fakes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { slotView, SLOT } from "./feature-helpers.js";
import { drive, updates, at, waitsOnPr, URL_, BEHIND, CLEAN, DIRTY } from "./pr-helpers.js";
import { find, textOf } from "gpui-kit";

test("a landing PR that falls behind puts one task waiting for the user just before its land Step; the user's Update PR updates it and the task closes, the agent told nothing; behind again, a new one comes", (t) => {
  const r = drive(t, [["land"], ["look"], ["pr", BEHIND, "ok"], ["look"], ["look"], ["update"], ["look"], ["pr", BEHIND, "ok"], ["look"]]);
  waitsOnPr(r.after[0], "the PR is open and go waits on it");
  assert.deepEqual(updates(r.after[1]), [], "a PR up to date asks nothing");
  const told = r.sent.length;
  const [task, ...more] = updates(r.after[3]);
  assert.deepEqual([task.kind, task.state, task.url, more.length], ["wait", "running", URL_, 0]);
  assert.match(task.text, /behind main/);
  const order = r.after[3].map((x) => x.address);
  assert.equal(order.indexOf(task.address), order.indexOf("land/go") - 1, "just above the land Step, in its Goal");
  waitsOnPr(r.after[3], "the land Step goes on waiting on the same landing");
  assert.equal(updates(r.after[4]).length, 1, "never two for one PR");
  assert.equal(r.results[5].code, 0, JSON.stringify(r.results[5]));
  assert.match(r.gh, /pr update-branch https:\/\/github.com\/o\/demo\/pull\/7/);
  assert.equal(updates(r.after[6])[0].state, "done", "closed by itself once the PR isn't behind");
  assert.match(updates(r.after[6])[0].note, /up to date with main/);
  assert.deepEqual(updates(r.after[8]).map((x) => x.state), ["done", "running"], "it fell behind again");
  waitsOnPr(r.after[8], "still the same landing");
  assert.equal(r.sent.length, told, `an update asks nothing of the agent: ${r.sent.slice(told).join("\n")}`);
});

test("a PR that catches up on GitHub, merges or closes closes its task too, saying which", (t) => {
  const caught = drive(t, [["land"], ["pr", BEHIND], ["look"], ["pr", CLEAN], ["look"]]);
  assert.deepEqual(updates(caught.after[4]).map((x) => x.state), ["done"]);
  assert.match(updates(caught.after[4])[0].note, /up to date/);
  const merged = drive(t, [["land"], ["pr", BEHIND], ["look"], ["pr", { state: "MERGED", mergeCommit: { oid: "abcdef123" } }], ["look"]]);
  assert.deepEqual(updates(merged.after[4]).map((x) => x.state), ["done"]);
  assert.match(updates(merged.after[4])[0].note, /merged/);
  assert.equal(at(merged.after[4], "land/go").state, "done", "landed");
  const closed = drive(t, [["land"], ["pr", BEHIND], ["look"], ["pr", { state: "CLOSED" }], ["look"]]);
  assert.deepEqual(updates(closed.after[4]).map((x) => x.state), ["done"]);
  assert.match(updates(closed.after[4])[0].note, /closed/);
});

test("while GitHub works out how a PR stands, its task and its conflict stay as they were", (t) => {
  const r = drive(t, [["land"], ["pr", BEHIND], ["look"], ["pr", { state: "OPEN", mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" }], ["look"], ["pr", BEHIND], ["look"]]);
  assert.deepEqual(updates(r.after[4]).map((x) => x.state), ["running"]);
  assert.deepEqual(updates(r.after[6]).map((x) => x.state), ["running"], "still the one task, never a new one");
});

test("an update GitHub refuses leaves the task waiting, and says why", (t) => {
  const r = drive(t, [["land"], ["pr", BEHIND, "refused"], ["look"], ["update"], ["look"]]);
  assert.notEqual(r.results[3].code, 0);
  assert.match(r.results[3].stderr, /GitHub is down/);
  assert.deepEqual(updates(r.after[4]).map((x) => x.state), ["running"]);
});

test("an update that conflicts gives the agent its rebase as a Step, once, the land Step waiting on the same landing: closing it needs no second landing", (t) => {
  const r = drive(t, [["land"], ["pr", BEHIND, "conflict"], ["look"], ["update"], ["look"], ["look"], ["bus", "step", { close: true }]]);
  assert.equal(JSON.parse(r.results[3].stdout).conflict, true);
  const rebase = (tasks) => tasks.filter((x) => x.kind === "work" && /rebase/i.test(x.text));
  assert.deepEqual(rebase(r.after[5]).map((x) => x.state), ["running"], "one Step, though GitHub reports the conflict at each look too");
  assert.match(rebase(r.after[5])[0].text, /origin\/main.*`push`/s);
  assert.ok(rebase(r.after[5])[0].address.startsWith("land/"), "in the landing's Goal");
  assert.deepEqual(updates(r.after[5]).map((x) => x.state), ["done"], "a conflict is the agent's, not the user's");
  waitsOnPr(r.after[5], "the same landing");
  assert.match(r.sent.at(-1), /Your current Step, land\/[a-z0-9-]+:\n.*rebase/is, "handed to its agent as its Step");
  assert.match(r.step, /^land\//, "naming that Step, so its slot is started for it when no agent runs");
  assert.ok(!r.sent.some((m) => /add the land Runbook again/.test(m)), "never a second landing");
  assert.equal(rebase(r.after[6])[0].state, "done");
  waitsOnPr(r.after[6], "go waits on for the PR to merge");
});

test("a conflict GitHub reports by itself is the same one Step, and a later conflict gives another", (t) => {
  const r = drive(t, [["land"], ["pr", DIRTY], ["look"], ["look"], ["bus", "step", { close: true }], ["pr", CLEAN], ["look"], ["pr", DIRTY], ["look"]]);
  const rebase = (tasks) => tasks.filter((x) => x.kind === "work" && /rebase/i.test(x.text)).map((x) => x.state);
  assert.deepEqual(rebase(r.after[3]), ["running"]);
  assert.deepEqual(rebase(r.after[8]), ["done", "running"]);
});

test("a landing no Runbook Step started gets the same task, the slot's only one; a slot closed while its PR is open gets none", (t) => {
  const r = drive(t, [["open"], ["pr", BEHIND, "ok"], ["look"], ["update"], ["look"]]);
  assert.equal(r.results[0].code, 0, JSON.stringify(r.results[0]));
  assert.deepEqual(r.after[2].map((x) => [x.for, x.state]), [["pr-update", "running"]]);
  assert.deepEqual(r.after[4].map((x) => [x.for, x.state]), [["pr-update", "done"]]);
  const closed = drive(t, [["open"], ["js", `(await import(mod + "/worker/records.js")).writeSlot("demo@t1", { closed: true });`], ["pr", BEHIND], ["look"]]);
  assert.deepEqual(closed.after[3], []);
});

test("an update task finished before a landing never counts as the user's approval of it on a gated issue", (t) => {
  const r = drive(t, [["open"], ["pr", BEHIND, "ok"], ["look"], ["update"], ["look"],
    ["js", `(await import(mod + "/worker/issues.js")).setLeash("demo#t1", "gated");`],
    ["bus", "step", { change: { add: { id: "sneak", kind: "action", text: "Land.", with: { action: "land", summary: "x" } } } }]]);
  assert.equal(updates(r.after[4])[0].state, "done");
  assert.notEqual(at(r.after[6], "sneak")?.state, "done", "land runs only after the user's own Approve");
  assert.ok(r.after[6].some((x) => /runs on a gated issue only after the user approves it/.test(x.text)));
});

const MERGE = ["--catch-up", "merge"];
const merges = (tasks) => tasks.filter((x) => x.kind === "work" && /merge origin\/main into your branch/.test(x.text));

test("in a repo set to merge, a conflict waits for the user's Resolve conflicts, then its agent merges the base in and pushes plainly; one rewritten since is refused, never forced", (t) => {
  const r = drive(t, [["land"], ["pr", DIRTY, "conflict"], ["look"], ["look"], ["update"], ["look"],
    ["sh", `cd ~/Development/repos/org/demo && echo theirs > theirs.txt && git add theirs.txt && git commit -qm theirs && git push -q origin main`],
    ["sh", "git fetch -q origin && git merge -q --no-edit origin/main && git rev-parse HEAD"],
    ["bus", "push", {}],
    ["sh", "git ls-remote origin refs/heads/t1 | cut -f1"],
    ["bus", "step", { close: true }],
    ["pr", CLEAN], ["look"],
    ["sh", "git commit -q --amend -m rewritten"],
    ["bus", "push", {}],
    ["sh", "git ls-remote origin refs/heads/t1 | cut -f1"],
  ], MERGE);
  const [task, ...more] = updates(r.after[3]);
  assert.deepEqual([task.state, task.url, more.length], ["running", URL_, 0], "one task, though GitHub reports the conflict at each look");
  assert.match(task.text, /conflicts with main/);
  assert.deepEqual(merges(r.after[3]), [], "nothing asked of its agent before the user's click");
  assert.equal(r.sent.filter((m) => /conflicts with main/.test(m)).length, 1, "told of it once, as the merge its Step asks");
  waitsOnPr(r.after[3], "the same landing");
  assert.equal(r.results[4].code, 0, JSON.stringify(r.results[4]));
  assert.deepEqual(updates(r.after[5]).map((x) => x.state), ["done"]);
  assert.deepEqual(merges(r.after[5]).map((x) => x.state), ["running"]);
  assert.doesNotMatch(merges(r.after[5])[0].text, /, rebase onto/);
  assert.match(merges(r.after[5])[0].text, /`push`/);
  assert.equal(r.results[8].code, 0, JSON.stringify(r.results[8]));
  assert.equal(r.results[9], r.results[7], "the merge pushed");
  assert.deepEqual([merges(r.after[12]).map((x) => x.state), updates(r.after[12]).map((x) => x.state)], [["done"], ["done"]]);
  waitsOnPr(r.after[12], "still the same landing");
  assert.notEqual(r.results[14].code, 0);
  assert.match(r.results[14].stderr, /never forced.*merge origin\/t1/is);
  assert.equal(r.results[15], r.results[9], "origin's branch as it was");
});

test("in a repo set to merge, a conflict gone before the click closes its task, and an Update PR that finds one gives the merge at once", (t) => {
  const gone = drive(t, [["land"], ["pr", DIRTY], ["look"], ["pr", CLEAN], ["look"], ["pr", DIRTY], ["look"]], MERGE);
  assert.deepEqual(updates(gone.after[4]).map((x) => x.state), ["done"]);
  assert.match(updates(gone.after[4])[0].note, /no longer conflicts/);
  assert.deepEqual(updates(gone.after[6]).map((x) => x.state), ["done", "running"], "another conflict asks again");
  const updated = drive(t, [["land"], ["pr", BEHIND, "conflict"], ["look"], ["update"], ["look"], ["look"]], MERGE);
  assert.deepEqual(updates(updated.after[5]).map((x) => x.state), ["done"], "the user has clicked already");
  assert.deepEqual(merges(updated.after[5]).map((x) => x.state), ["running"]);
});

test("landing again on a PR whose conflict waits for the user leaves it waiting", (t) => {
  const r = drive(t, [["land"], ["pr", DIRTY, "conflict"], ["look"], ["open"], ["look"], ["update"], ["look"]], MERGE);
  assert.equal(r.results[3].code, 0, JSON.stringify(r.results[3]));
  assert.deepEqual(updates(r.after[4]).map((x) => x.state), ["running"]);
  assert.deepEqual(merges(r.after[6]).map((x) => x.state), ["running"], "and the click still gives the merge");
});

test("a conflict found while the repo's settings can't be read waits until they can, never caught up the wrong way", (t) => {
  const settings = (text) => ["sh", `cd ~/Development/repos/org/demo && printf '%s' '${text}' > .coordinator/settings.json && git commit -qam settings && git push -q origin main`];
  const r = drive(t, [["land"], settings("{ not json"), ["pr", DIRTY, "conflict"], ["look"], ["update"], settings('{"land":"pr","catch_up":"merge"}'), ["look"]]);
  const works = r.after[3].filter((x) => x.kind === "work" && /conflicts with main/.test(x.text));
  assert.deepEqual([works, updates(r.after[3])], [[], []]);
  assert.match(r.results[4].stderr, /settings can't be read/);
  assert.deepEqual(updates(r.after[6]).map((x) => x.state), ["running"], "then as the repo's own settings say");
  assert.deepEqual(merges(r.after[6]), []);
});

// The land Runbook's go waiting on its PR, with the update task the hub put before it.
const LANDING = {
  template: null, held: false, next: 3,
  sections: { "": [
    { add: { id: "pr-update", kind: "wait", text: "The PR is behind main. GitHub needs it up to date before it can merge.", with: { for: "pr-update", url: URL_ }, beside: true }, after: null, by: null, at: "2026-12-23T00:00:00Z" },
    { add: { id: "go", kind: "action", text: "Land t1.", with: { action: "land" } }, after: "pr-update", by: null, at: "2026-12-23T00:00:00Z" },
  ] },
  states: { "pr-update": { state: "running", at: "2026-12-23T00:01:00Z", by: null }, go: { state: "running", at: "2026-12-23T00:00:30Z", by: null, waiting: { landing: true } } },
};
const RECORD = { landing: { method: "pr", state: "pr", url: URL_, at: "2026-12-23T00:00:30Z" } };
const behind = (yes) => ({ landings: { [SLOT]: { url: URL_, base: "main", repo: "demo", behind: yes } } });

test("the Slot view draws no PR callout: the task has Update PR, in its row and its popup, asking the hub to update it, and nothing to press once it's up to date", async () => {
  const v = await slotView({ runbook: LANDING }, { record: RECORD, state: behind(true) });
  const tree = v.view.render(v.theme);
  assert.equal(find(tree, "slot-pr-behind"), null, "no callout");
  const row = find(tree, "slot-step-pr-update");
  assert.match(textOf(row), /The PR is behind main\./);
  assert.match(textOf(row), /Update PR/);
  assert.doesNotMatch(textOf(row), /Done|Approve/, "only its own button closes it");
  assert.match(textOf(tree), /Behind main/, "its Landing row still says how it stands");
  find(row, "slot-step-pr-update-update").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.ok(v.calls.some((c) => c.join(" ").includes(`land update ${SLOT}`)), JSON.stringify(v.calls));
  const popup = v.popup({ dialog: "slot-task", slot: SLOT, address: "pr-update", after: null });
  assert.match(textOf(popup.render(v.theme)), /Update PR/, "and in its popup");
  const now = await slotView({ runbook: LANDING }, { record: RECORD, state: behind(false) });
  assert.doesNotMatch(textOf(now.view.render(now.theme)), /Update PR/, "over, in the seconds before the hub closes it");
});

test("the Slot view's task of a PR that conflicts has Resolve conflicts, asking the hub for its update, and nothing to press once it's been asked", async () => {
  const runbook = structuredClone(LANDING);
  Object.assign(runbook.sections[""][0].add, { text: "The PR conflicts with main. It can't merge until that's resolved.", with: { for: "pr-update", url: URL_, conflict: true } });
  const conflicts = (resolve) => ({ landings: { [SLOT]: { url: URL_, base: "main", repo: "demo", resolve, told: { conflict: true } } } });
  const v = await slotView({ runbook }, { record: RECORD, state: conflicts(true) });
  const row = find(v.view.render(v.theme), "slot-step-pr-update");
  assert.match(textOf(row), /resolve PR 7's conflicts/);
  assert.match(textOf(row), /Resolve conflicts/);
  assert.doesNotMatch(textOf(row), /Update PR/);
  find(row, "slot-step-pr-update-update").handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.ok(v.calls.some((c) => c.join(" ").includes(`land update ${SLOT}`)), JSON.stringify(v.calls));
  const now = await slotView({ runbook }, { record: RECORD, state: conflicts(false) });
  assert.doesNotMatch(textOf(now.view.render(now.theme)), /Resolve conflicts/);
});
