// The issue popup (feature-issue.js): an issue's details, opened from wherever an issue is named.
import { test } from "node:test";
import assert from "node:assert/strict";
import { textOf, find } from "gpui-kit";
import { slotView } from "./feature-helpers.js";

test("an issue's popup: its waiting plan approved there, a comment added there, Edit opens its dialog", async () => {
  const issues = { "the-work": { title: "The work", repos: ["demo"], body: "", plans: [{ name: "Plan", doc: true, target: "plan", approved: null }] } };
  const { cx, calls, popup, fake } = await slotView({}, { state: { issues } });
  const shown = popup({ dialog: "issue-show", repo: "demo", slug: "the-work" });
  assert.ok(textOf(shown.render(cx)).includes("A plan waits for your approval: Plan"));
  find(shown.render(cx), "iv-plan-approve-0").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.join(" ").includes("plan approve Plan --issue demo#the-work")), JSON.stringify(calls));
  shown.shown.commentInput.set_value("Looks right");
  find(shown.render(cx), "iv-comment").handlers.on_click(null, cx);
  await cx.settle();
  assert.ok(calls.some((c) => c.join(" ").includes("issue comment demo#the-work") && c.includes("Looks right")), JSON.stringify(calls));
  find(shown.render(cx), "iv-edit").handlers.on_click(null, cx);
  assert.deepEqual(fake.overlays.at(-1).props, { dialog: "issue", slug: "demo#the-work" }, "Edit opens the issue's dialog");
});
