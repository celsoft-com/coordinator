// Documents and plans on an issue, on its hub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, coord, json, node, MOD } from "./helpers.js";

function hubWithIssue(t) {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["issue", "new", "fix-login", "Fix login", "--repos", "demo"]);
  return home;
}
const page = (home, name, html) => {
  writeFileSync(join(home, name), html);
  return join(home, name);
};

test("a republish replaces the newest version until work on the issue lands, then adds the next", (t) => {
  const home = hubWithIssue(t);
  assert.equal(json(home, ["doc", "publish", page(home, "plan.html", "<p>one</p>"), "--issue", "fix-login"]).version, 1);
  const again = json(home, ["doc", "publish", page(home, "plan.html", "<p>two</p>"), "--issue", "fix-login", "--title", "The plan"]);
  assert.equal(again.version, 1);
  assert.equal(readFileSync(join(again.folder, "index.html"), "utf8"), "<p>two</p>");
  node(home, `const r = await import(mod + "/records.js"); r.writeSlot("demo@fix-login", { landing: { state: "landed", at: new Date(Date.now() + 1000).toISOString(), note: "abc" } }); console.log("{}");`);
  const third = json(home, ["doc", "publish", page(home, "plan.html", "<p>three</p>"), "--issue", "fix-login"]);
  assert.equal(third.version, 2);
  const [doc] = json(home, ["doc", "ls", "--issue", "fix-login"]);
  assert.equal(doc.title, "The plan");
  assert.deepEqual(doc.versions.map((v) => v.n), [1, 2]);
});

test("a folder with an index.html publishes whole, and its files are listed for copying", (t) => {
  const home = hubWithIssue(t);
  mkdirSync(join(home, "site/css"), { recursive: true });
  writeFileSync(join(home, "site/index.html"), "<link href=css/a.css>");
  writeFileSync(join(home, "site/css/a.css"), "p{}");
  json(home, ["doc", "publish", join(home, "site"), "--name", "design", "--issue", "fix-login"]);
  assert.deepEqual(json(home, ["doc", "files", "design", "--issue", "fix-login"]).files.sort(), ["css/a.css", "index.html"]);
});

test("a plan is recorded from a document or a link, and approved with the version it was given to", (t) => {
  const home = hubWithIssue(t);
  json(home, ["doc", "publish", page(home, "plan.html", "<p>x</p>"), "--issue", "fix-login"]);
  json(home, ["plan", "plan", "--issue", "fix-login", "--name", "Phase 1"]);
  json(home, ["plan", "https://example.com/spec", "--issue", "fix-login", "--name", "Spec"]);
  // No server can start in a test: the approval still counts, its slots' messages are skipped.
  const approved = json(home, ["plan", "approve", "Phase 1", "--issue", "fix-login"]);
  assert.equal(approved.approved.version, 1);
  const i = json(home, ["issue", "fix-login"]);
  assert.deepEqual(i.plans.map((p) => [p.name, Boolean(p.approved)]), [["Phase 1", true], ["Spec", false]]);
});

test("refusals: a bad name, nothing there, not HTML, a plan of a document that isn't there", (t) => {
  const home = hubWithIssue(t);
  writeFileSync(join(home, "notes.txt"), "x");
  assert.match(coord(home, ["doc", "publish", page(home, "a.html", "x"), "--name", "Bad Name", "--issue", "fix-login"]).err, /lowercase letters/);
  assert.match(coord(home, ["doc", "publish", join(home, "nope.html"), "--issue", "fix-login"]).err, /nothing at/);
  assert.match(coord(home, ["doc", "publish", join(home, "notes.txt"), "--issue", "fix-login"]).err, /an \.html file/);
  assert.match(coord(home, ["plan", "ghost", "--issue", "fix-login"]).err, /No document ghost/);
});

test("an issue's leash is gated or free, gated by default", (t) => {
  const home = hubWithIssue(t);
  assert.equal(json(home, ["issue", "fix-login"]).leash, "gated");
  assert.equal(json(home, ["issue", "leash", "fix-login", "free"]).leash, "free");
  assert.match(coord(home, ["issue", "leash", "fix-login", "loose"]).err, /gated or free/);
});

test("an approved plan is told to the slot that made it, never the whole track; one the user recorded to the lead", async () => {
  const { approvalFor } = await import(join(MOD, "docs.js"));
  const issue = { slots: [{ repo: "api", slot: "api@t1" }, { repo: "web", slot: "web@t1", lead: true }] };
  assert.equal(approvalFor(issue, { by: "api@t1" }), "api@t1");
  assert.equal(approvalFor(issue, { by: "the user" }), "web@t1");
  assert.equal(approvalFor({ slots: [{ repo: "api", slot: "api@t1" }] }, { by: "the user" }), null);
});

test("an agent publishes a page from a folder on its own machine: the hub reads it there and keeps it as a version", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t9");
  coord(home, ["issue", "new", "t9", "Do it", "--repos", "demo"]);
  mkdirSync(join(demo, "stage/screens"), { recursive: true });
  writeFileSync(join(demo, "stage/index.html"), "<h1>Plan</h1>");
  writeFileSync(join(demo, "stage/plan.json"), "{}");
  writeFileSync(join(demo, "stage/screens/a.png"), Buffer.from([1, 2, 3]));
  const r = node(home, `
    const bus = await import(mod + "/bus.js");
    const { runHere } = await import(mod + "/coord.js");
    const out = await bus.handle("demo@t9", "doc", { path: "stage", name: "the-plan", title: "The plan" }, (args, env) => runHere(args, { as: env.COORD_AS_SLOT, methods: {} }));
    const both = await bus.handle("demo@t9", "doc", { path: "stage", html: "<p>x</p>" }, async () => ({ code: 0 }));
    const files = (await runHere(["doc", "files", "the-plan", "--issue", "t9"], { methods: {} })).stdout;
    console.log(JSON.stringify({ out, both, files: JSON.parse(files) }));`);
  assert.equal(r.out.code, 0, r.out.stderr);
  assert.match(r.out.stdout, /Published the-plan on t9, version 1/);
  assert.match(r.both.stderr, /needs one of html or path/);
  assert.deepEqual(r.files.files.map((f) => f.path ?? f).sort(), ["index.html", "plan.json", "screens/a.png"]);
});
