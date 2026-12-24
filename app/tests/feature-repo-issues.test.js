// Repo issues (feature-repo-issues.js): the Slot view's Issues for its repo, a popup of that repo's open issues, each
// adopted into the slot as a task, opened as its issue's popup, or a New issue made for the repo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { slotView, SLOT } from "./feature-helpers.js";

const ISSUES = {
  "the-work": { title: "The work", repos: ["demo"], body: "", type: "feature", priority: 2 },
  "other-repo": { title: "Not ours", repos: ["api"], body: "", priority: 3 },
  "both": { title: "Shared work", repos: ["api", "demo"], body: "", type: "bug", priority: 1 },
  "done": { title: "Old work", repos: ["demo"], body: "", state: "closed", priority: 3 },
};

// The element drawing exactly this text, or null.
const drawing = (node, text) => (node.texts.includes(text) ? node : node.kids.map((k) => drawing(k, text)).find(Boolean) ?? null);

test("New issue from the Slot view's Issues fires created for that slot, from New issue, for its issue in the slot's repo alone; New issue elsewhere fires nothing", async () => {
  const made = (args) => (args.join(" ").includes("issue new") ? { id: "demo#fix-login", repo: "demo", slug: "fix-login", title: "Fix login", state: "open", repos: ["demo"], leash: "gated", slots: [] } : {});
  const { cx, calls, popup, fake } = await slotView({}, { state: { issues: ISSUES }, answer: made });
  const save = async (props) => {
    const dialog = popup(props);
    dialog.shown.slugInput.set_value("fix-login");
    dialog.shown.title.set_value("Fix login");
    const overlay = fake.props.overlay;
    find(dialog.render(cx), "is-save").handlers.on_click(null, cx);
    await cx.settle();
    assert.deepEqual(fake.closed, [overlay], "saved and closed");
  };
  await save({ dialog: "issue", repos: ["demo"], slot: SLOT });
  const created = (c) => c.join(" ").includes(`feature runbook ${SLOT} --change`);
  assert.deepEqual(calls.filter(created).map((c) => JSON.parse(c[c.indexOf("--change") + 1])), [{ event: "created", for: "demo#fix-login", source: "new" }]);
  calls.length = 0;
  await save({ dialog: "issue", repos: ["demo"] });
  assert.ok(calls.some((c) => c.join(" ").includes("issue new")) && !calls.some(created), "made from no slot: nothing fired");
});

// Herdr interrupts a draw past 50ms, and a repo holds hundreds of issues: the Issues icon's count works out no issue
// (its slots, its state among them), so the Slot view's draw after an Event never works out every issue of its repo.
test("the Slot view's draw after an Event counts its repo's open issues without working out any of them", async () => {
  const { view, event, theme } = await slotView({}, { state: { issues: ISSUES } });
  const { hubState } = await import("../mods/coordinator/hub-state.js");
  view.render(theme);
  await event({ type: "stats.read", machine: "mini", stats: { reading: { memory: { total: 8, available: 4 } } } });
  let reads = 0;
  for (const issue of Object.values(hubState().issues.demo)) {
    const body = issue.body;
    Object.defineProperty(issue, "body", { enumerable: true, get: () => (reads++, body) });
  }
  const tree = view.render(theme);
  assert.equal(textOf(find(tree, "slot-repo-issues-count")), "2", "its repo's open issues, closed ones left out");
  assert.equal(reads, 0, "no issue worked out to count them");
});

test("the Slot view's one Issues icon, with its repo's open issues' count, opens them by priority; + adds the default Runbook for issues to the slot for it; a row opens the issue's popup; the header's + files one through Feedback", async () => {
  const { view, cx, calls, popup, fake, theme } = await slotView({}, { state: { issues: ISSUES } });
  const tree = view.render(theme);
  const button = find(tree, "slot-repo-issues");
  assert.equal(button.tooltip, "Issues for demo");
  assert.equal(textOf(find(tree, "slot-repo-issues-count")), "2", "how many open issues its repo has");
  assert.equal(find(tree, "slot-feedback"), null, "no Feedback icon of its own: it's the Issues popup's +");
  button.handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "repo-issues", slot: SLOT, repo: "demo" });
  const issues = popup(fake.overlays.at(-1).props);
  assert.deepEqual(find(issues.render(cx), "ri-list").kids.map((r) => r._id), ["ri-both", "ri-the-work"], "its repo's open issues only, by priority");
  assert.ok(textOf(find(issues.render(cx), "ri-both")).includes("Shared work"));
  // Its + adds the Runbooks bound to start (the default for issues) to the slot, for that issue; the popup stays.
  find(issues.render(cx), "ri-task-both").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.join(" ").includes(`feature runbook ${SLOT} --change ${JSON.stringify({ event: "start", for: "demo#both" })}`)), JSON.stringify(calls));
  assert.deepEqual(fake.closed, [], "adding it opens nothing");
  const overlay = fake.props.overlay;
  find(issues.render(cx), "ri-new").handlers.on_click(null, cx);
  assert.deepEqual(fake.closed, [overlay]);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "feedback", slot: SLOT, repo: "demo" }, "Feedback, for the slot: Claude drafts the issue");
  fake.closed = [];
  find(issues.render(cx), "ri-the-work").handlers.on_click(null, cx);
  assert.deepEqual(fake.closed, [overlay]);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "issue-show", repo: "demo", slug: "the-work" }, "the issue's popup, never a side panel");
  assert.ok(textOf(popup({ dialog: "repo-issues", repo: "nothing" }).render(cx)).includes("No open issues for nothing."));
});

test("a repo's issues: each row its type as a chip in the type's color, and its priority; Urgent first, move's order kept within a priority", async () => {
  const issues = {
    "m-second": { title: "Second medium", type: "chore", order: 1, repos: ["demo"], body: "" },
    "low-one": { title: "Low one", type: "task", priority: 4, repos: ["demo"], body: "" },
    "m-first": { title: "First medium", type: "feature", order: 0, repos: ["demo"], body: "" },
    "fix-login": { title: "Fix login", type: "bug", priority: 1, repos: ["demo"], body: "" },
    "high-one": { title: "High one", type: "feature", priority: 2, repos: ["demo"], body: "" },
  };
  const { cx, popup } = await slotView({}, { state: { issues } });
  const tree = popup({ dialog: "repo-issues", slot: SLOT, repo: "demo" }).render(cx);
  assert.deepEqual(find(tree, "ri-list").kids.map((r) => r._id), ["ri-fix-login", "ri-high-one", "ri-m-first", "ri-m-second", "ri-low-one"], "Urgent, High, Medium in move's order, then Low");
  for (const [slug, label, color] of [["fix-login", "Bug", "#ansi1"], ["m-first", "Feature", "#ansi5"], ["low-one", "Task", "#ansi4"], ["m-second", "Chore", "#muted"]])
    assert.equal(drawing(find(tree, `ri-${slug}`), label)?.color, color, `${slug}: its ${label} chip`);
  for (const [slug, word, color] of [["fix-login", "Urgent", "#blocked"], ["high-one", "High", "#ansi3"], ["m-first", "Medium", "#dim"], ["low-one", "Low", "#dim"]])
    assert.equal(drawing(find(tree, `ri-${slug}`), word)?.color, color, `${slug}: ${word}`);
});
