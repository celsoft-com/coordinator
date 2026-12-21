// Documents and plans on an issue, on its hub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { scratch, makeHub, makeRepo, startSlot, coord, json, node, MOD, freePort, placeOn } from "./helpers.js";
import { chromePath } from "./chrome.js";

function hubWithIssue(t) {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["repos", "add", "org/demo"]);
  coord(home, ["issue", "new", "fix-login", "Fix login", "--repos", "demo"]);
  placeOn(home, "demo", "fix-login");
  node(home, `(await import(mod + "/worker/issues.js")).workOn("demo@fix-login", "demo#fix-login"); console.log("{}");`);
  return home;
}
const page = (home, name, html) => {
  writeFileSync(join(home, name), html);
  return join(home, name);
};

test("every publish adds the document's next version, before and after a landing, each kept", (t) => {
  const home = hubWithIssue(t);
  assert.equal(json(home, ["doc", "publish", page(home, "plan.html", "<p>one</p>"), "--issue", "fix-login"]).version, 1);
  const again = json(home, ["doc", "publish", page(home, "plan.html", "<p>two</p>"), "--issue", "fix-login", "--title", "The plan"]);
  assert.equal(again.version, 2, "republished: the next version, so the page says which the user reads");
  assert.equal(readFileSync(join(again.folder, "index.html"), "utf8"), "<p>two</p>");
  node(home, `const r = await import(mod + "/worker/records.js"); r.writeSlot("demo@fix-login", { landing: { state: "landed", at: new Date(Date.now() + 1000).toISOString(), note: "abc" } }); console.log("{}");`);
  const third = json(home, ["doc", "publish", page(home, "plan.html", "<p>three</p>"), "--issue", "fix-login"]);
  assert.equal(third.version, 3);
  const [doc] = json(home, ["doc", "ls", "--issue", "fix-login"]);
  assert.equal(doc.title, "The plan");
  assert.deepEqual(doc.versions.map((v) => v.n), [1, 2, 3]);
  assert.equal(readFileSync(join(again.folder, "index.html"), "utf8"), "<p>two</p>", "an earlier version stays as it was");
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

test("an approval kept from before its version was published (as a hub that republished in place kept it) is no approval: the user approves it again", (t) => {
  const home = hubWithIssue(t);
  json(home, ["doc", "publish", page(home, "plan.html", "<p>one</p>"), "--issue", "fix-login"]);
  json(home, ["plan", "plan", "--issue", "fix-login"]);
  json(home, ["doc", "publish", page(home, "plan.html", "<p>two</p>"), "--issue", "fix-login"]);
  // As a hub that replaced a version in place kept it: approved of version 2, before version 2 was published again.
  node(home, `const { setPlans, show } = await import(mod + "/worker/issues.js");
    const i = show("demo#fix-login");
    setPlans(i.id, i.plans.map((p) => ({ ...p, approved: { at: "2000-01-01T00:00:00.000Z", version: 2 } })));
    console.log("{}");`);
  const again = json(home, ["plan", "approve", "plan", "--issue", "fix-login", "--version", "2"]);
  assert.equal(again.approved.version, 2);
  assert.notEqual(again.approved.at, "2000-01-01T00:00:00.000Z");
  assert.match(coord(home, ["plan", "approve", "plan", "--issue", "fix-login", "--version", "2"]).err, /approved already/, "approved of what's there now");
});

test("a plan is named for its document unless named, and a name two plans share is refused, naming their documents", (t) => {
  const home = hubWithIssue(t);
  for (const name of ["parametric-variants", "openscad-migration"]) json(home, ["doc", "publish", page(home, "p.html", "<p>x</p>"), "--name", name, "--issue", "fix-login"]);
  json(home, ["plan", "parametric-variants", "--issue", "fix-login"]);
  json(home, ["plan", "https://example.com/spec", "--issue", "fix-login"]);
  json(home, ["plan", "parametric-variants", "--issue", "fix-login"]);
  assert.deepEqual(json(home, ["issue", "fix-login"]).plans.map((p) => p.name), ["parametric-variants", "https://example.com/spec"], "recorded again with no name, it keeps its own");
  json(home, ["plan", "parametric-variants", "--issue", "fix-login", "--name", "Plan"]);
  json(home, ["plan", "openscad-migration", "--issue", "fix-login", "--name", "Plan"]);
  assert.match(coord(home, ["plan", "approve", "Plan", "--issue", "fix-login"]).err, /2 plans on demo#fix-login are named Plan: name its document instead \(parametric-variants, openscad-migration\)/);
  json(home, ["plan", "approve", "openscad-migration", "--issue", "fix-login"]);
  assert.deepEqual(json(home, ["issue", "fix-login"]).plans.map((p) => [p.target, Boolean(p.approved)]), [["parametric-variants", false], ["https://example.com/spec", false], ["openscad-migration", true]]);
});

test("a slot withdraws a plan it recorded, or replaces it with another; never another slot's, and the user any", async (t) => {
  const home = hubWithIssue(t);
  for (const name of ["a", "b", "c", "theirs"]) json(home, ["doc", "publish", page(home, "p.html", "<p>x</p>"), "--name", name, "--issue", "fix-login"]);
  const r = node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const methods = { send: async () => ({}) };
    const as = (slot, args) => runHere(args, { as: slot, methods });
    const targets = async () => JSON.parse((await runHere(["issue", "fix-login", "--json"], { methods })).stdout).plans.map((p) => p.target);
    const out = {};
    for (const d of ["a", "b"]) await as("demo@fix-login", ["plan", d, "--issue", "fix-login"]);
    await as("web@fix-login", ["plan", "theirs", "--issue", "fix-login"]);
    out.withdrawn = await as("demo@fix-login", ["plan", "withdraw", "a", "--issue", "fix-login"]);
    out.afterWithdraw = await targets();
    out.replaced = await as("demo@fix-login", ["plan", "c", "--issue", "fix-login", "--replaces", "b"]);
    out.afterReplace = await targets();
    out.notMine = await as("demo@fix-login", ["plan", "withdraw", "theirs", "--issue", "fix-login"]);
    out.notMineReplaced = await as("demo@fix-login", ["plan", "a", "--issue", "fix-login", "--replaces", "theirs"]);
    out.unchanged = await targets();
    out.user = await runHere(["plan", "withdraw", "theirs", "--issue", "fix-login"], { methods });
    out.last = await targets();
    out.docs = JSON.parse((await runHere(["doc", "ls", "--issue", "fix-login", "--json"], { methods })).stdout).map((d) => d.name);
    console.log(JSON.stringify(out));`);
  assert.equal(r.withdrawn.code, 0, r.withdrawn.stderr);
  assert.match(r.withdrawn.stdout, /Withdrew a \(a\) from demo#fix-login/);
  assert.deepEqual(r.afterWithdraw, ["b", "theirs"]);
  assert.equal(r.replaced.code, 0, r.replaced.stderr);
  assert.deepEqual(r.afterReplace, ["theirs", "c"], "b withdrawn as c is recorded");
  assert.match(r.notMine.stderr, /theirs on demo#fix-login isn't demo@fix-login's plan/);
  assert.match(r.notMineReplaced.stderr, /isn't demo@fix-login's plan/);
  assert.deepEqual(r.unchanged, ["theirs", "c"], "nothing refused changed the plans");
  assert.equal(r.user.code, 0, r.user.stderr);
  assert.deepEqual(r.last, ["c"]);
  assert.deepEqual(r.docs.sort(), ["a", "b", "c", "theirs"], "a withdrawn plan's document stays the issue's");
});

test("two plans named alike: the page's Approve approves the one on screen", async (t) => {
  const home = hubWithIssue(t);
  for (const name of ["parametric-variants", "openscad-migration"]) json(home, ["doc", "publish", page(home, "p.html", "<p>x</p>"), "--name", name, "--issue", "fix-login"]);
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = probe.address();
      probe.close(() => done(String(p)));
    });
  });
  const r = node(home, `
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const methods = { send: async (p) => { sent.push(p); return {}; } };
    const s = await a.listen(() => {}, () => true, () => methods);
    await new Promise((done) => s[0].listening ? done() : s[0].once("listening", done));
    for (const d of ["parametric-variants", "openscad-migration"]) await runHere(["plan", d, "--issue", "fix-login", "--name", "Plan"], { as: "demo@fix-login", methods });
    const { newCode, pair } = await import(mod + "/hub/pages.js");
    const cookie = "coord_browser=" + pair(newCode().code);
    const html = await fetch(made.url + "/docs/fix-login/openscad-migration/", { headers: { cookie } }).then((r) => r.text());
    const seen = { version: Number(/version: (\\d+), at/.exec(html)[1]), at: /at: "([^"]+)"/.exec(html)[1] };
    const ok = await fetch(made.url + "/docs/fix-login/openscad-migration/approve", { method: "POST", headers: { cookie, origin: made.url, "content-type": "application/json" }, body: JSON.stringify(seen) }).then((r) => r.status);
    const plans = JSON.parse((await runHere(["issue", "fix-login", "--json"], { methods })).stdout).plans.map((p) => [p.target, Boolean(p.approved)]);
    s.forEach((x) => x.close());
    console.log(JSON.stringify({ ok, plans, sent: sent.map((m) => m.message) }));`, { COORD_API_PORT: port });
  assert.equal(r.ok, 200);
  assert.deepEqual(r.plans, [["parametric-variants", false], ["openscad-migration", true]], "the plan on screen, never the first of its name");
  assert.match(r.sent[0], /Your plan "Plan" \(document openscad-migration, version 1\) on fix-login is approved\./);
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

test("an approved plan is told to the slot that made it, never the whole group; one the user recorded to the lead", async () => {
  const { approvalFor } = await import(join(MOD, "hub/docs.js"));
  const issue = { slots: [{ repo: "api", slot: "api@t1" }, { repo: "web", slot: "web@t1", lead: true }] };
  assert.equal(approvalFor(issue, { by: "api@t1" }), "api@t1");
  assert.equal(approvalFor(issue, { by: "the user" }), "web@t1");
  assert.equal(approvalFor({ slots: [{ repo: "api", slot: "api@t1" }] }, { by: "the user" }), null);
});

test("an agent publishes a page from a folder on its own machine: the hub reads it there and keeps it as a version", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "t9", "Do it", "--repos", "demo"]);
  const demo = startSlot(home, "demo", "t9");
  // An agent publishes from the Step it's on.
  coord(home, ["feature", "runbook", "demo@t9", "--change", JSON.stringify({ add: { kind: "work", text: "Publish the plan." } })]);
  mkdirSync(join(demo, "stage/screens"), { recursive: true });
  writeFileSync(join(demo, "stage/index.html"), "<h1>Plan</h1>");
  writeFileSync(join(demo, "stage/plan.json"), "{}");
  writeFileSync(join(demo, "stage/screens/a.png"), Buffer.from([1, 2, 3]));
  const r = node(home, `
    const bus = await import(mod + "/hub/bus.js");
    const { runHere } = await import(mod + "/worker/coord.js");
    const out = await bus.handle("demo@t9", "doc", { path: "stage", name: "the-plan", title: "The plan" }, (args, env) => runHere(args, { as: env.COORD_AS_SLOT, methods: {} }));
    const both = await bus.handle("demo@t9", "doc", { path: "stage", html: "<p>x</p>" }, async () => ({ code: 0 }));
    const files = (await runHere(["doc", "files", "the-plan", "--issue", "t9"], { methods: {} })).stdout;
    console.log(JSON.stringify({ out, both, files: JSON.parse(files) }));`);
  assert.equal(r.out.code, 0, r.out.stderr);
  assert.match(r.out.stdout, /Published the-plan on demo#t9, version 1/);
  assert.match(r.both.stderr, /needs one of html or path/);
  assert.deepEqual(r.files.files.map((f) => f.path ?? f).sort(), ["index.html", "plan.json", "screens/a.png"]);
});

test("the hub serves an issue's documents live to a browser paired once with a code: never to any other, never outside the document; the pairing page asks every Coordinator for a code", async (t) => {
  const home = hubWithIssue(t);
  mkdirSync(join(home, "site/css"), { recursive: true });
  writeFileSync(join(home, "site/index.html"), "<p>the plan</p>");
  writeFileSync(join(home, "site/plan.json"), '{"a":1}');
  writeFileSync(join(home, "site/css/a.css"), "p{}");
  writeFileSync(join(home, "secret.txt"), "not yours");
  json(home, ["doc", "publish", join(home, "site"), "--name", "plan", "--issue", "fix-login"]);
  const port = freePort();
  const r = node(home, `
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const { newCode, pair } = await import(mod + "/hub/pages.js");
    const get = (path, cookie) => fetch(made.url + path, { redirect: "manual", headers: cookie ? { cookie } : {} }).then(async (r) => ({ status: r.status, type: r.headers.get("content-type"), location: r.headers.get("location"), cors: [r.headers.get("access-control-allow-origin"), r.headers.get("access-control-allow-credentials")], body: await r.text() }));
    const post = (code, back) => fetch(made.url + "/pair", { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code, back }).toString() }).then(async (r) => ({ status: r.status, location: r.headers.get("location"), cookie: r.headers.get("set-cookie"), body: await r.text() }));
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { existsSync } = await import("node:fs");
    const unpaired = await get("/docs/fix-login/plan/");
    const asked = hubLog().state().pairingAsked;
    const codeMade = existsSync(process.env.HOME + "/.local/state/coordinator/hub/pairing.json");
    const { code, minutes } = newCode();
    const wrong = await post("AAAA-AAAA", "/docs/fix-login/plan/");
    const ok = await post(code.toLowerCase(), "/docs/fix-login/plan/");
    const again = await post(code, "/docs/fix-login/plan/");
    const cookie = ok.cookie.split(";")[0];
    const index = await get("/docs/fix-login/plan/", cookie);
    const frame = /<iframe src="([^"]+)"/.exec(index.body)[1];
    const out = {
      minutes, unpaired, wrong, ok, again, index, frame, asked, codeMade, askedAfter: hubLog().state().pairingAsked,
      inner: await get(frame),
      json: await get(frame + "plan.json"),
      css: await get(frame + "css/a.css"),
      byCookie: await get("/docs/fix-login/plan/plan.json", cookie),
      htmlByCookie: await get("/docs/fix-login/plan/v1/index.html", cookie),
      bare: await get("/docs/fix-login/plan", cookie),
      escape: await get(frame + "..%2F".repeat(9) + "secret.txt"),
      landing: await get("/docs/", cookie),
      forged: await get("/docs/fix-login/plan/", "coord_browser=" + "0".repeat(64)),
      offsite: await post(newCode().code, "https://elsewhere.example/"),
    };
    const old = newCode(Date.now() - 11 * 60 * 1000).code;
    out.expired = pair(old);
    s.forEach((x) => x.close());
    console.log(JSON.stringify(out));`, { COORD_API_PORT: port });
  assert.equal(r.minutes, 10);
  assert.equal(r.unpaired.status, 401);
  assert.match(r.unpaired.body, /Pair this browser/);
  assert.ok(!r.unpaired.body.includes("the plan"), "nothing of the document before pairing");
  assert.match(r.unpaired.body, /Coordinator in Herdr shows a notification offering a code/);
  assert.match(r.unpaired.body, /<a href="\/docs\/fix-login\/plan\/">Ask again<\/a>/, "asking again is opening the page again");
  assert.ok(Date.now() - Date.parse(r.asked) < 60_000, "the page's ask is in State, for every Coordinator");
  assert.equal(r.codeMade, false, "an ask makes no code: only the user's click or console does");
  assert.equal(r.askedAfter, r.asked, "a paired browser, or a wrong code typed, asks nothing");
  assert.equal(r.wrong.status, 401);
  assert.match(r.wrong.body, /wrong or more than 10 minutes old/);
  assert.equal(r.ok.status, 303);
  assert.equal(r.ok.location, "/docs/fix-login/plan/", "back to the page it came from");
  assert.match(r.ok.cookie, /^coord_browser=[0-9a-f]{64}; HttpOnly; Secure; SameSite=Strict; Path=\//);
  assert.equal(r.again.status, 401, "a code works once");
  assert.equal(r.index.status, 200);
  assert.ok(!r.index.body.includes("the plan"), "the hub's page, never the document's own HTML");
  assert.match(r.frame, /^\/doc-files\/[0-9a-f]{64}\/fix-login\/plan\/v1\/$/);
  assert.deepEqual([r.inner.status, r.inner.body], [200, "<p>the plan</p>"], "the document in its frame, by its key");
  assert.deepEqual([r.json.type, r.json.body], ["application/json", '{"a":1}']);
  assert.deepEqual(r.json.cors, ["*", null], "the document's own sandboxed origin reads its files by key, never with credentials");
  assert.deepEqual(r.escape.cors, ["*", null], "and sees a missing file as missing");
  assert.deepEqual(r.index.cors, [null, null], "the hub's own page is read by no other origin");
  assert.deepEqual([r.css.status, r.css.body], [200, "p{}"]);
  assert.deepEqual([r.byCookie.status, r.htmlByCookie.status], [404, 404], "the cookie never serves a document's own files");
  assert.deepEqual([r.bare.status, r.bare.location], [301, "/docs/fix-login/plan/"]);
  assert.equal(r.escape.status, 404, "nothing outside the document");
  assert.equal(r.landing.status, 200);
  assert.equal(r.forged.status, 401, "only a cookie the hub gave");
  assert.equal(r.offsite.location, "/docs/", "never sent anywhere but the hub's documents");
  assert.equal(r.expired, null, "a code over 10 minutes old is refused");
  const kept = readFileSync(join(home, ".local/state/coordinator/hub/browsers.json"), "utf8");
  assert.ok(!kept.includes(r.ok.cookie.split(";")[0].split("=")[1]), "the hub keeps only the cookie's hash");
});

test("a plan is approved from its page as Herdr approves it, for the version on screen alone, from a paired browser on the hub's own page alone", async (t) => {
  const home = hubWithIssue(t);
  coord(home, ["issue", "new", "fix-twin", "Fix login too", "--repos", "demo"]);
  // demo@fix-login republishes its plan from the Step it's on.
  coord(home, ["feature", "runbook", "demo@fix-login", "--change", JSON.stringify({ add: { kind: "work", text: "Revise the plan." } })]);
  for (const slug of ["fix-login", "fix-twin"]) json(home, ["doc", "publish", page(home, "plan.html", "<p>the plan</p>"), "--name", "plan", "--issue", slug]);
  json(home, ["doc", "publish", page(home, "notes.html", "<p>notes</p>"), "--name", "notes", "--issue", "fix-login"]);
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = probe.address();
      probe.close(() => done(String(p)));
    });
  });
  const r = node(home, `
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const methods = { send: async (p) => { sent.push(p); return {}; } };
    const s = await a.listen(() => {}, () => true, () => methods);
    await new Promise((done) => s[0].listening ? done() : s[0].once("listening", done));
    for (const slug of ["fix-login", "fix-twin"]) await runHere(["plan", "plan", "--issue", slug, "--name", "Plan"], { as: "demo@" + slug, methods });
    const { newCode, pair } = await import(mod + "/hub/pages.js");
    const cookie = "coord_browser=" + pair(newCode().code);
    const origin = made.url;
    const get = (path, c = cookie) => fetch(made.url + path, { headers: { cookie: c } }).then(async (r) => ({ status: r.status, csp: r.headers.get("content-security-policy"), body: await r.text() }));
    const seenOn = (html) => ({ version: Number(/version: (\\d+), at/.exec(html)[1]), at: /at: "([^"]+)"/.exec(html)[1] });
    const approve = (seen, { c = cookie, o = origin, type = "application/json", slug = "fix-login" } = {}) => fetch(made.url + "/docs/" + slug + "/plan/approve", { method: "POST", headers: { cookie: c, origin: o, "content-type": type }, body: JSON.stringify(seen) }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const plan = async (slug) => JSON.parse((await runHere(["issue", slug, "--json"], { methods })).stdout).plans[0];
    const out = {};
    out.waiting = await get("/docs/fix-login/plan/");
    out.notes = await get("/docs/fix-login/notes/");
    const seen = seenOn(out.waiting.body);
    out.refused = {
      none: await approve(seen, { c: "" }),
      forged: await approve(seen, { c: "coord_browser=" + "0".repeat(64) }),
      elsewhere: await approve(seen, { o: "https://elsewhere.example" }),
      frame: await approve(seen, { o: "null" }),
      form: await approve(seen, { type: "text/plain" }),
    };
    out.unapproved = await plan("fix-login");
    // Republished in place: the same number, a newer page.
    await new Promise((d) => setTimeout(d, 5));
    out.republished = await runHere(["doc", "publish", ${JSON.stringify(join(home, "plan.html"))}, "--name", "plan", "--issue", "fix-login"], { methods, as: "demo@fix-login" });
    out.inPlace = await approve(seen);
    out.stillWaiting = await plan("fix-login");
    out.fresh = await get("/docs/fix-login/plan/");
    out.ok = await approve(seenOn(out.fresh.body));
    out.again = await approve(seenOn(out.fresh.body));
    out.approved = await get("/docs/fix-login/plan/");
    out.page = { plan: await plan("fix-login"), sent: sent.splice(0) };
    await runHere(["plan", "approve", "Plan", "--issue", "fix-twin", "--json"], { methods });
    out.herdr = { plan: await plan("fix-twin"), sent: sent.splice(0) };
    s.forEach((x) => x.close());
    console.log(JSON.stringify(out));`, { COORD_API_PORT: port });
  assert.match(r.waiting.body, /<button class="waiting" id="approve">Approve version 1<\/button>/);
  assert.match(r.waiting.body, /data-load="rendered"/, "a page that can't say it rendered is approved as it is");
  assert.equal(r.waiting.csp, "frame-ancestors 'none'", "no other site frames the hub's page");
  assert.match(r.waiting.body, /<iframe src="\/doc-files\/[0-9a-f]{64}\/fix-login\/plan\/v1\/" sandbox="allow-scripts allow-popups allow-forms allow-downloads"/);
  assert.ok(!r.notes.body.includes('id="bar"'), "a document that isn't a plan has no bar");
  assert.deepEqual(Object.fromEntries(Object.entries(r.refused).map(([k, v]) => [k, v.status])), { none: 401, forged: 401, elsewhere: 403, frame: 403, form: 415 });
  assert.equal(r.unapproved.approved, null, "nothing refused approved it");
  assert.equal(r.republished.code, 0, r.republished.stderr);
  assert.equal(r.inPlace.status, 409, "a version republished since isn't the one on screen");
  assert.deepEqual([r.inPlace.body.newest, r.inPlace.body.approved], [2, null]);
  assert.equal(r.stillWaiting.approved, null);
  assert.deepEqual([r.ok.status, r.ok.body], [200, { version: 2 }]);
  assert.equal(r.again.status, 409, "approved already");
  assert.equal(r.again.body.approved.version, 2);
  assert.match(r.approved.body, /data-state="approved"/);
  assert.ok(!r.approved.body.includes('id="approve"'), "an approved plan's page has no Approve button");
  const same = (x) => ({ plan: { ...x.plan, approved: { ...x.plan.approved, at: "-", version: "-" }, at: "-", by: x.plan.by.replace(/@.*/, "") }, sent: x.sent.map((m) => ({ ...m, to: m.to.replace(/@.*/, ""), about: "-", message: m.message.replace(/fix-\w+/g, "-").replace(/version \d+/g, "version -") })) });
  assert.equal(r.page.sent.length, 1, "the slot is told to build");
  assert.match(r.page.sent[0].message, /Your plan "Plan" \(document plan, version 2\) on fix-login is approved\./, "naming the document");
  assert.deepEqual(same(r.page), same(r.herdr), "the same record and message as Herdr's Approve");
});

test("an approval the user gave in the agent's own session is recorded on the bus as Herdr's, noting the session and their words; the plan's page then shows it approved", async (t) => {
  const home = hubWithIssue(t);
  coord(home, ["issue", "new", "fix-twin", "Fix login too", "--repos", "demo"]);
  for (const slug of ["fix-login", "fix-twin"]) json(home, ["doc", "publish", page(home, "plan.html", "<p>the plan</p>"), "--name", "plan", "--issue", slug]);
  json(home, ["doc", "publish", page(home, "other.html", "<p>theirs</p>"), "--name", "other", "--issue", "fix-login"]);
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ "demo@fix-login": createHash("sha256").update("agent-token").digest("hex") }));
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = probe.address();
      probe.close(() => done(String(p)));
    });
  });
  const r = node(home, `
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const methods = { send: async (p) => { sent.push(p); return {}; } };
    const s = await a.listen(() => {}, () => true, () => methods);
    await new Promise((done) => s[0].listening ? done() : s[0].once("listening", done));
    // The agent's slot works on fix-login, as its start set it.
    (await import(mod + "/worker/issues.js")).workOn("demo@fix-login", "fix-login");
    for (const slug of ["fix-login", "fix-twin"]) await runHere(["plan", "plan", "--issue", slug, "--name", "Plan"], { as: "demo@" + slug, methods });
    await runHere(["plan", "other", "--issue", "fix-login", "--name", "Theirs"], { as: "web@fix-login", methods });
    const bus = (type, body) => fetch(made.url + "/bus", { method: "POST", headers: { authorization: "Bearer agent-token" }, body: JSON.stringify({ type, body }) }).then((r) => r.json());
    const { newCode, pair } = await import(mod + "/hub/pages.js");
    const cookie = "coord_browser=" + pair(newCode().code);
    const get = (path) => fetch(made.url + path, { headers: { cookie } }).then((r) => r.text());
    const plans = async (slug) => JSON.parse((await runHere(["issue", slug, "--json"], { methods })).stdout).plans;
    const out = {};
    out.refused = {
      theirs: await bus("approved", { plan: "Theirs", version: 1, words: "approved" }),
      replaced: await bus("approved", { plan: "Plan", version: 2, words: "approved" }),
      noVersion: await bus("approved", { plan: "Plan", words: "approved" }),
      noWords: await bus("approved", { plan: "Plan", version: 1, words: "  " }),
      otherIssue: await bus("approved", { slug: "fix-twin", plan: "Plan", version: 1, words: "approved" }),
    };
    out.unapproved = await plans("fix-login");
    out.ok = await bus("approved", { plan: "Plan", version: 1, words: "Approve (Recommended)" });
    out.again = await bus("approved", { plan: "Plan", version: 1, words: "yes" });
    out.session = { plan: (await plans("fix-login"))[0], sent: sent.splice(0) };
    out.page = await get("/docs/fix-login/plan/");
    out.text = (await runHere(["issue", "fix-login"], { methods })).stdout;
    await runHere(["plan", "approve", "Plan", "--issue", "fix-twin", "--json"], { methods });
    out.herdr = { plan: (await plans("fix-twin"))[0], sent: sent.splice(0) };
    out.twinPage = await get("/docs/fix-twin/plan/");
    s.forEach((x) => x.close());
    console.log(JSON.stringify(out));`, { COORD_API_PORT: port });
  assert.match(r.refused.theirs.stderr, /isn't demo@fix-login's plan/, "only the slot that recorded a plan");
  assert.match(r.refused.replaced.stderr, /Version 2 of Plan was replaced by version 1/, "only the version the user read, the newest");
  assert.match(r.refused.noVersion.stderr, /Give the version of Plan the user read/);
  assert.match(r.refused.noWords.stderr, /Give the user's words/);
  assert.match(r.refused.otherIssue.stderr, /Plan on demo#fix-twin isn.t demo@fix-login.s plan/, "on another issue, only a plan it recorded there");
  assert.ok(Object.values(r.refused).every((x) => x.code !== 0));
  assert.ok(r.unapproved.every((p) => p.approved === null), "nothing refused approved it");
  assert.equal(r.ok.code, 0, r.ok.stderr);
  assert.match(r.again.stderr, /approved already \(version 1\)/);
  assert.deepEqual(r.session.plan.approved.session, { by: "demo@fix-login", words: "Approve (Recommended)" });
  assert.deepEqual(r.session.sent, [], "the agent that recorded it builds it: no one is told to");
  const record = ({ session, ...rest }) => ({ ...rest, at: "-" });
  assert.deepEqual(record(r.session.plan.approved), record(r.herdr.plan.approved), "the same record as Herdr's Approve");
  assert.equal(r.herdr.plan.approved.session, undefined);
  assert.match(r.page, /data-state="approved"/);
  assert.ok(!r.page.includes('id="approve"'), "no Approve button once it's approved");
  assert.match(r.page, /Approved in the session · version <b id="approved-v">1<\/b>/);
  assert.match(r.twinPage, /Approved · version <b id="approved-v">1<\/b>/, "Herdr's approval doesn't say session");
  assert.match(r.text, /plan "Plan": plan, approved in the session \(version 1\)/);
});

test("a plan's page for a version a later one replaced says so instead of approving it, and its approve is refused", async (t) => {
  const home = hubWithIssue(t);
  json(home, ["doc", "publish", page(home, "plan.html", "<p>one</p>"), "--name", "plan", "--issue", "fix-login"]);
  json(home, ["plan", "plan", "--issue", "fix-login", "--name", "Plan"]);
  node(home, `const r = await import(mod + "/worker/records.js"); r.writeSlot("demo@fix-login", { landing: { state: "landed", at: new Date(Date.now() + 1000).toISOString(), note: "abc" } }); console.log("{}");`);
  await new Promise((d) => setTimeout(d, 1100));
  assert.equal(json(home, ["doc", "publish", page(home, "plan.html", "<p>two</p>"), "--name", "plan", "--issue", "fix-login"]).version, 2);
  const r = node(home, `
    const { docPage } = await import(mod + "/hub/pages.js");
    const old = docPage("/docs/fix-login/plan/v1/").html;
    console.log(JSON.stringify({ old }));`);
  assert.match(r.old, /data-state="replaced"/);
  assert.match(r.old, /A newer version, <b id="newest">2<\/b>, has replaced the one on screen\./);
  assert.ok(!r.old.includes('id="approve"'), "no Approve for a replaced version");
  const v1 = json(home, ["doc", "ls", "--issue", "fix-login"])[0].versions[0];
  const refused = coord(home, ["plan", "approve", "Plan", "--issue", "fix-login", "--version", "1", "--at", v1.at]);
  assert.equal(refused.code, 4);
  assert.match(refused.err, /Version 1 of Plan was replaced by version 2/);
  assert.equal(json(home, ["issue", "fix-login"]).plans[0].approved, null);
});

test("a plan's page renders its plan.json in real Chrome and only then offers Approve; one that fails shows why, with no Approve", { skip: !chromePath() && "Google Chrome isn't installed" }, async (t) => {
  const home = hubWithIssue(t);
  const renderer = readFileSync(new URL("../../skills/default/skills/plan-page/assets/index.html", import.meta.url), "utf8");
  // fix-login's plan is in the shipped skill's form: the problem, the solution, its pros and cons, what it affects.
  const highLevel = { title: "Sign in again", gist: "Sessions survive a restart.", sections: [
    { title: "The problem", summary: "Users are signed out on every restart.", lines: [{ text: "Sessions live in memory." }] },
    { title: "The solution", summary: "Keep sessions on disk.", lines: [{ text: "A file per session." }] },
    { title: "Pros and cons", summary: "Fewer sign-ins, one more file.", lines: [{ label: "Pro", text: "No sign-in after a restart." }, { label: "Con", text: "A file to clean up." }] },
    { title: "What it affects", summary: "The session store alone.", lines: [{ text: "Sign-in and sign-out." }] },
  ] };
  const plans = { "fix-login": JSON.stringify(highLevel), "fix-twin": "not json{", "fix-quiet": null };
  for (const [slug, planJson] of Object.entries(plans)) {
    if (slug !== "fix-login") coord(home, ["issue", "new", slug, "Fix login too", "--repos", "demo"]);
    const dir = join(home, slug);
    mkdirSync(dir);
    writeFileSync(join(dir, "index.html"), planJson === null ? '<p>Never says "coord-plan-page".</p>' : renderer);
    if (planJson !== null) writeFileSync(join(dir, "plan.json"), planJson);
    json(home, ["doc", "publish", dir, "--name", "plan", "--issue", slug]);
    json(home, ["plan", "plan", "--issue", slug, "--name", "Plan"]);
  }
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = probe.address();
      probe.close(() => done(String(p)));
    });
  });
  const r = node(home, `
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const { chrome } = await import(${JSON.stringify(new URL("./chrome.js", import.meta.url).href)});
    const methods = { send: async () => ({}) };
    const s = await a.listen(() => {}, () => true, () => methods);
    await new Promise((done) => s[0].listening ? done() : s[0].once("listening", done));
    const { createPublicKey, createHash } = await import("node:crypto"); const { readFileSync } = await import("node:fs");
    const spki = createHash("sha256").update(createPublicKey(readFileSync(process.env.COORD_TEST_TLS + "/hub.key")).export({ type: "spki", format: "der" })).digest("base64");
    const b = await chrome({ spki });
    const out = {};
    try {
      // Paired as the user pairs, on the hub's own page at its link: the page asks, the code the click in Herdr gets
      // (hub pair) typed, its Secure cookie set over HTTPS.
      await b.send("Page.navigate", { url: made.url + "/docs/fix-login/plan/" });
      await b.until('!!document.querySelector("input[name=code]")');
      out.asked = (await import(mod + "/worker/hub-log.js")).hubLog().state().pairingAsked ?? null;
      const { runHere } = await import(mod + "/worker/coord.js");
      const code = JSON.parse((await runHere(["hub", "pair"], { methods: {} })).stdout).code;
      await b.evaluate('document.querySelector("input[name=code]").value = ' + JSON.stringify(code) + '; document.querySelector("form").submit()');
      await b.until('location.pathname === "/docs/fix-login/plan/" && !!document.getElementById("bar")');
      out.link = await b.evaluate("location.origin");
      const bar = () => b.evaluate('(() => { const bar = document.getElementById("bar"), btn = document.getElementById("approve"); return { state: bar.dataset.state, load: bar.dataset.load, approve: btn ? getComputedStyle(btn).display !== "none" : false, failed: document.getElementById("failed").textContent }; })()');
      const open = async (path) => { await b.send("Page.navigate", { url: made.url + path }); await b.until('document.readyState === "complete" && !!document.getElementById("bar")'); };
      const frameOf = () => b.evaluate('document.querySelector("iframe").src');
      for (const slug of ["fix-login", "fix-twin"]) {
        await open("/docs/" + slug + "/plan/");
        await b.until('document.getElementById("bar").dataset.load !== "loading"');
        out[slug] = { bar: await bar(), frame: await frameOf() };
      }
      await open("/docs/fix-quiet/plan/");
      await b.evaluate('postMessage({ "coord-plan-page": "rendered" }, "*")');
      await new Promise((d) => setTimeout(d, 300));
      out.forged = await bar();
      await open("/docs/fix-login/plan/");
      await b.until('getComputedStyle(document.getElementById("approve")).display !== "none"');
      await b.evaluate('document.getElementById("approve").click()');
      out.approved = await b.until('document.getElementById("bar").dataset.state === "approved" && document.getElementById("approved-v").textContent');
      out.kept = await b.until('getComputedStyle(document.querySelector("#bar .kept")).display !== "none" && document.querySelector("#bar .kept").textContent');
      // Opened in a tab of its own, as Coordinator opens a plan's page: approving it closes the tab.
      const fresh = await b.tab(made.url + "/docs/fix-quiet/plan/");
      await fresh.until('document.readyState === "complete" && getComputedStyle(document.getElementById("approve")).display !== "none"');
      await fresh.evaluate('document.getElementById("approve").click()');
      for (const end = Date.now() + 5000; Date.now() < end && (await fresh.open()); ) await new Promise((d) => setTimeout(d, 50));
      out.freshOpen = await fresh.open();
      // Opened twice, as Coordinator's Open does each time: the older tab closes, so one tab shows it.
      const first = await b.tab(made.url + "/docs/fix-twin/plan/");
      await first.until('document.readyState === "complete"');
      const second = await b.tab(made.url + "/docs/fix-twin/plan/");
      await second.until('document.readyState === "complete"');
      for (const end = Date.now() + 5000; Date.now() < end && (await first.open()); ) await new Promise((d) => setTimeout(d, 50));
      out.twice = { first: await first.open(), second: await second.open() };
      // A tab the browser keeps (one with history, as the user's own navigation makes) says where it went.
      await b.send("Page.navigate", { url: made.url + "/docs/fix-twin/plan/" });
      await b.until('document.readyState === "complete"');
      const third = await b.tab(made.url + "/docs/fix-twin/plan/");
      await third.until('document.readyState === "complete"');
      out.kept2 = await b.until('getComputedStyle(document.getElementById("moved")).display !== "none" && document.getElementById("moved").textContent');
      for (const slug of ["fix-login", "fix-twin"]) {
        await b.send("Page.navigate", { url: out[slug].frame });
        out[slug].inFrame = await b.until('document.getElementById("title")?.textContent === "Sign in again" ? "Sign in again" : document.getElementById("notice")?.hidden === false && document.getElementById("notice").textContent');
      }
    } finally {
      await b.close();
      s.forEach((x) => x.close());
    }
    console.log(JSON.stringify(out));`, { COORD_API_PORT: port });
  assert.equal(r.link, `https://localhost:${port}`, "opened at the hub's name, over HTTPS");
  assert.ok(r.asked, "the pairing page in real Chrome asked every Coordinator for a code");
  assert.deepEqual(r["fix-login"].bar, { state: "waiting", load: "rendered", approve: true, failed: "" }, "the plan rendered, so Approve is offered");
  assert.equal(r["fix-login"].inFrame, "Sign in again", "the renderer read plan.json in its sandboxed frame");
  assert.equal(r["fix-twin"].bar.approve, false, "no Approve for a plan that didn't load");
  assert.deepEqual(r.twice, { first: false, second: true }, "opened twice, one tab: the newest");
  assert.equal(r.kept2, "This document is open in a newer tab. You can close this one.", "a tab the browser keeps says where it went");
  assert.equal(r["fix-twin"].bar.load, "failed");
  assert.match(r["fix-twin"].bar.failed, /^Could not read plan\.json: .+[^.]\. It can't be approved until it loads\.$/);
  assert.match(r["fix-twin"].inFrame, /^Could not read plan\.json: /);
  assert.deepEqual([r.forged.load, r.forged.approve], ["loading", false], "only the bar's own frame says the plan rendered");
  assert.equal(r.approved, "1", "approved from real Chrome");
  assert.equal(json(home, ["issue", "fix-login"]).plans[0].approved.version, 1);
  assert.equal(r.kept, "You can close this tab.", "a tab the browser keeps (paired first, so it has history) says it can be closed");
  assert.equal(r.freshOpen, false, "approving in a tab of its own closed the tab");
  assert.equal(json(home, ["issue", "fix-quiet"]).plans[0].approved.version, 1, "the plan was approved before its tab closed");
});
