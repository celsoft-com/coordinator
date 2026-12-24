// The plan format (shared/plan-format.js): what a document put before the user for approval must be, checked as an agent
// publishes it, with Coordinator's own page drawing it; every other document stays any page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hubCalls, SLOT } from "./feature-helpers.js";
import { scratch, makeHub, coord, json, node, planIn, publishedBefore } from "./helpers.js";
import { planProblems } from "../mods/coordinator/shared/plan-format.js";

const SHIP = `{ const { shipFeatures } = await import(mod + "/hub/server.js"); shipFeatures((await import(mod + "/worker/hub-log.js")).hubLog()); }`;
const ISSUE = `${SHIP} { const i = await import(mod + "/worker/issues.js"); i.create({ slug: "x", title: "Store design", repos: ["demo"] }); i.workOn(${JSON.stringify(SLOT)}, "demo#x"); }`;
const runbook = (change) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify(change), "--json"]];
const doc = (body) => ["bus", "doc", { name: "store", ...body }];
const step = (body) => ["bus", "step", body];
const SKILL_PAGE = readFileSync(new URL("../../skills/default/skills/plan/assets/index.html", import.meta.url), "utf8");
const PLAN = { title: "T", problem: "P.", today: "Now.", solution: ["S.", "S2."], pros: ["Pro."], cons: ["Con."] };

test("what's wrong with a plan.json is said by field: one missing, one unknown, one of the wrong form", () => {
  const says = (more, files = []) => planProblems({ ...PLAN, ...more }, files);
  assert.deepEqual(says({}), []);
  assert.deepEqual(planProblems({ title: "An icon", choices: [{ question: "Which?", options: ["A", "B"], pick: "A" }] }, []), [], "a plan may be only its choice");
  assert.deepEqual(says({ more: [{ title: "Sizes", text: "Each.", list: ["One."], table: [{ name: "Sandbox", label: "Medium", text: "Needed." }, { name: "Drafts", text: "Later." }] }] }), []);
  assert.deepEqual(says({ mockups: [{ label: "Empty", src: "mockups/a.html", width: "phone" }] }, ["mockups/a.html"]), []);
  for (const [more, said] of [
    [{ cons: undefined }, /cons is missing/],
    [{ title: "" }, /title is missing/],
    [{ today: undefined }, /today is missing/],
    [{ today: ["Now.", "And."] }, /today must be a text$/],
    [{ pros: [] }, /pros is missing/],
    [{ gist: "x" }, /gist isn't part of a plan/],
    [{ problem: { text: "x" } }, /problem must be a text, or a list of texts/],
    [{ pros: "Pro." }, /pros must be a list of texts/],
    [{ choices: [{ question: "Which?", options: ["A", "B"], pick: "C" }] }, /choices\[0\]\.pick must be one of its options/],
    [{ choices: [{ question: "Which?", options: ["A"], pick: "A" }] }, /choices\[0\]\.options must be two or more/],
    [{ choices: [{ options: ["A", "B"], pick: "A" }] }, /choices\[0\]\.question is missing/],
    [{ mockups: [{ label: "Empty", src: "mockups/a.html" }] }, /mockups\[0\]\.src names mockups\/a\.html, which isn't in the folder/],
    [{ mockups: [{ label: "Empty", src: "a.html", width: "tablet" }] }, /mockups\[0\]\.width must be phone or desktop/],
    [{ more: [{ title: "Sizes" }] }, /more\[0\] holds nothing/],
    [{ more: [{ title: "Sizes", table: [{ name: "Sandbox", size: "Medium", text: "x" }] }] }, /more\[0\]\.table\[0\]\.size isn't part of a table's row: name, text, label/],
    [{ more: [{ title: "Sizes", table: [{ name: "Sandbox" }] }] }, /more\[0\]\.table\[0\]\.text is missing/],
  ]) assert.match(says(more, ["a.html"]).join("; "), said);
  assert.match(planProblems([], []).join(), /plan\.json must be an object/);
  const choices = [{ question: "Which?", options: ["A", "B"], pick: "A" }];
  assert.deepEqual(planProblems({ title: "T", choices, cons: ["Con."] }, []), ["problem", "today", "solution", "pros"].map((k) => `${k} is missing`), "a plan that's more than its choices has every part, in order");
});

test("a document headed for the user's approval is refused as it's published unless it's in the plan format, saying what's wrong and how to ask for what the format lacks; in it, it's published on Coordinator's own page", (t) => {
  const at = scratch(t);
  const r = hubCalls(t, [
    runbook({ use: "plan", for: "demo#x" }),
    doc({ html: "<!doctype html><h1>My own plan</h1>" }),
    doc({ path: planIn(join(at, "bad"), "P.", { cons: undefined, gist: "x" }) }),
    doc({ path: planIn(join(at, "broken"), "P.", {}, { "plan.json": "not json{" }) }),
    doc({ path: planIn(join(at, "own"), "P.", {}, { "index.html": "<h1>Drawn my way</h1>" }) }),
    doc({ path: planIn(join(at, "good")) }),
    ["bus", "docs", { name: "store" }],
    step({ close: true, result: "store" }),
    doc({ html: "<!doctype html><h1>Revised, my own way</h1>" }),
    doc({ path: planIn(join(at, "again"), "Said better.") }),
    ["bus", "issue", {}],
  ], { setup: ISSUE });
  const [, html, bad, broken, own, good, files, closed, revised, again, issue] = r.results;
  for (const [x, what] of [[html, "an HTML page"], [bad, "a plan.json with the wrong fields"], [broken, "a broken plan.json"], [own, "a page of its own beside plan.json"], [revised, "a hand-written revision"]]) {
    assert.notEqual(x.code, 0, `${what} was published`);
    assert.match(x.stderr, /plan format/, what);
    assert.match(x.stderr, /`draft` and `open` an issue/, `${what}: how to ask for what the format lacks`);
  }
  assert.match(html.stderr, /plan\.json/);
  assert.match(bad.stderr, /cons is missing/);
  assert.match(bad.stderr, /gist isn't part of a plan/);
  assert.match(broken.stderr, /plan\.json isn't JSON/);
  assert.match(own.stderr, /index\.html/);
  assert.equal(good.code, 0, good.stderr);
  assert.match(good.stdout, /version 1/, "nothing refused took a version");
  const kept = JSON.parse(files.stdout);
  assert.deepEqual(kept.files.sort(), ["index.html", "plan.json"], "the page is Coordinator's, none given");
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(r.plugins.runbook.states["plan/approve"].state, "running");
  assert.equal(again.code, 0, again.stderr);
  assert.equal(JSON.parse(issue.stdout).docs[0].version, 2);
});

test("the page a plan is published on is the hub's current one, whatever the agent staged", (t) => {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["repos", "add", "org/demo"]);
  coord(home, ["issue", "new", "t1", "Do it", "--repos", "demo"]);
  const dir = planIn(join(home, "p"), "P.", {}, { "index.html": '<p>an older page</p><script>parent.postMessage({ "coord-plan-page": "rendered" }, "*")</script>' });
  const { folder } = json(home, ["doc", "publish", dir, "--name", "plan", "--issue", "t1"]);
  assert.equal(readFileSync(join(folder, "index.html"), "utf8"), SKILL_PAGE);
});

test("a document that isn't for approval stays any page, from its own Step; a Wait for its approval then fails, saying what to do instead", (t) => {
  const r = hubCalls(t, [
    runbook({ add: { id: "notes", kind: "work", text: "Write notes." } }),
    doc({ html: "<!doctype html><h1>Notes</h1>" }),
    step({ change: { add: { id: "ok", kind: "wait", text: "Approve the notes.", with: { for: "document", document: "store" } } } }),
    doc({ html: "<!doctype html><h1>Notes, longer</h1>" }),
    runbook({ remove: "ok" }),
    doc({ html: "<!doctype html><h1>Notes, longer</h1>" }),
    step({ change: { add: { id: "ok2", kind: "wait", text: "Approve the notes.", with: { for: "document", document: "store" } } } }),
    step({ close: true }),
  ], { setup: ISSUE });
  const [, first, , waited, , after] = r.results;
  assert.equal(first.code, 0, first.stderr);
  assert.match(waited.stderr ?? "", /plan format/, "once a Wait asks for its approval, it's a plan");
  assert.equal(after.code, 0, after.stderr);
  const failed = r.plugins.runbook.states.ok2.failed?.[0]?.why ?? "";
  assert.match(failed, /plan format/);
  assert.match(failed, /for: "user"/, "how to put any other document before the user");
});

test("a plan published before there was a format still opens and is approved", (t) => {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["repos", "add", "org/demo"]);
  coord(home, ["issue", "new", "t1", "Do it", "--repos", "demo"]);
  publishedBefore(home, "t1", "old", { "index.html": "<h1>An older plan</h1>" });
  json(home, ["plan", "old", "--issue", "t1"]);
  const page = node(home, `const { docPage } = await import(mod + "/hub/pages.js"); console.log(JSON.stringify(docPage("/docs/t1/old/").html));`);
  assert.match(page, /id="approve">Approve version 1</);
  assert.equal(json(home, ["plan", "approve", "old", "--issue", "t1"]).approved.version, 1);
});

test("every agent's brief says to ask for what Coordinator lacks, never to work around it", async () => {
  const { brief } = await import("../mods/coordinator/shared/shared.js");
  const line = brief("demo", "t1").split("\n").find((l) => /no good way/.test(l)) ?? "";
  assert.match(line, /ask for (it|the feature)/);
  assert.match(line, /`draft`.*`open`/);
  assert.match(line, /never work around/);
});
