import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { MOD } from "./helpers.js";

const { issuesOf } = await import(join(MOD, "shared/derive.js"));
const { apply } = await import(join(MOD, "shared/state.js"));

// Herdr interrupts a draw that runs too long, showing the last one that worked: views ask for the issues many times a
// draw (each unstarted repo's row, each part of an issue's detail), so they're worked out once per State.
test("the issues are worked out once per State, and again after each Event", () => {
  const issue = (title) => ({ title, repos: ["app"], created: "2026-12-01T00:00:00Z", updated: "2026-12-01T00:00:00Z", priority: 2 });
  let state = { seq: 1, issues: Object.fromEntries(Array.from({ length: 100 }, (_, n) => [`i${n}`, issue(`Issue ${n}`)])) };
  const first = issuesOf(state, { all: true });
  assert.equal(issuesOf(state, { all: true }), first);
  assert.equal(first.length, 100);
  assert.notEqual(issuesOf(state), first);
  assert.equal(issuesOf(state), issuesOf(state));

  state = apply(state, { seq: 2, type: "issue.saved", slug: "new", issue: issue("New") });
  const after = issuesOf(state, { all: true });
  assert.notEqual(after, first);
  assert.equal(after.length, 101);
  assert.ok(after.some((i) => i.slug === "new" && i.title === "New"));
});
