// Plan feedback (hub/feature-plan-feedback.js, feature-plan-feedback.js): the user's request for changes to one version
// of a document a slot's Runbook waits on, sent from the document's page or its Wait in the Slot view: recorded on its
// issue as a comment naming the document and version, and told to each slot waiting on it, which revises and
// republishes it while its Wait stays open.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { textOf, find } from "gpui-kit";
import { hubCalls, slotView, SLOT } from "./feature-helpers.js";
import { scratch, makeHub, coord, node, placeOn, planIn, MOD } from "./helpers.js";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";

const SHIP = `{ const { shipFeatures } = await import(mod + "/hub/server.js"); shipFeatures((await import(mod + "/worker/hub-log.js")).hubLog()); }`;
const ISSUE = `${SHIP} { const i = await import(mod + "/worker/issues.js"); i.create({ slug: "x", title: "Store design", repos: ["demo"] }); i.workOn(${JSON.stringify(SLOT)}, "demo#x"); }`;
const send = (input) => ["here", ["feature", "plan-feedback", "demo", "--action", "send"], JSON.stringify(input)];
const templatesIn = (shipped) => ({ hubPlugins: { hub: { plugins: { templates: { shipped, yours: {} } } } } });

test("the user's request for changes to the version of a document a slot waits on: recorded on its issue naming the document and version, told to the slot from the user (kept for its next agent), and after it republishes, its Wait stays open on the new version", (t) => {
  const at = scratch(t);
  const r = hubCalls(t, [
    ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ use: "plan", for: "demo#x" }), "--json"]],
    ["bus", "doc", { path: planIn(join(at, "one"), "The store."), name: "store-design" }],
    ["bus", "step", { close: true, result: "store-design" }],
    send({ issue: "demo#x", document: "store-design", version: 1, text: "Split the store in two." }),
    send({ issue: "demo#x", document: "store-design", version: 2, text: "No such version." }),
    send({ issue: "demo#x", document: "notes", version: 1, text: "Nothing waits on it." }),
    send({ issue: "demo#x", document: "store-design", version: 1, text: "   " }),
    ["as", SLOT, ["feature", "plan-feedback", "demo", "--action", "send"]],
    ["bus", "doc", { path: planIn(join(at, "two"), "The store, in two."), name: "store-design" }],
    send({ issue: "demo#x", document: "store-design", version: 1, text: "Replaced since." }),
    send({ issue: "demo#x", document: "store-design", version: 2, text: "Name the halves." }),
    ["bus", "issue", {}],
  ], { setup: ISSUE, mail: true });
  const [, published, closed, first, noVersion, notWaited, empty, agent, republished, replaced, second, issue] = r.results;
  assert.equal(published.code, 0, published.stderr);
  assert.equal(closed.code, 0, closed.stderr);
  assert.equal(first.code, 0, first.stderr ?? first.error);
  const told = r.sent.filter((m) => m.to === SLOT && /Changes requested/.test(m.message));
  assert.equal(told.length, 2, "each request told to the slot waiting on it");
  assert.deepEqual(told[0].from, { name: "the user" }, "from the user");
  for (const [m, v, text] of [[told[0], 1, "Split the store in two."], [told[1], 2, "Name the halves."]]) {
    assert.match(m.message, new RegExp(`Changes requested on store-design, version ${v}, of demo#x`), "naming the document, its version and its issue");
    assert.ok(m.message.includes(text), "the user's words");
    assert.match(m.message, /\/docs\/demo%23x\/store-design\//, "its link");
    assert.match(m.message, /republish it under the same name/, "what to do");
  }
  assert.match(r.kept[SLOT] ?? "", /Changes requested on store-design, version 1/, "kept for the slot's next agent, none running");
  assert.match(noVersion.stderr ?? noVersion.error ?? "", /version 2 of store-design/i);
  assert.match(notWaited.stderr ?? notWaited.error ?? "", /Nothing waits on notes/);
  assert.match(empty.stderr ?? empty.error ?? "", /Say what to change/);
  assert.match(agent.stderr, /Only the user can run plan-feedback's send/, "the user's alone");
  assert.equal(republished.code, 0, republished.stderr);
  assert.match(replaced.stderr ?? replaced.error ?? "", /Version 1 of store-design was replaced by version 2/);
  assert.equal(second.code, 0, second.stderr ?? second.error);
  assert.equal(r.plugins.runbook.states["plan/approve"].state, "running", "the Wait stays open on the new version");
  const comments = JSON.parse(issue.stdout).comments;
  assert.deepEqual(comments.map((c) => [c.by, c.text, c.doc]), [
    ["the user", "Split the store in two.", { name: "store-design", version: 1, open: true }],
    ["the user", "Name the halves.", { name: "store-design", version: 2, open: true }],
  ], "recorded on the issue, each naming its document and version");
});

test("a comment on a plan's part is told at once, quoting it, and stays open until the agent's next version names it; one reworded or taken back is told too, and none once it's handled", (t) => {
  const at = scratch(t);
  const about = { issue: "demo#x", document: "store-design" };
  const change = (input) => ["here", ["feature", "plan-feedback", "demo", "--action", "change"], JSON.stringify({ ...about, ...input })];
  const r = hubCalls(t, [
    ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ use: "plan", for: "demo#x" }), "--json"]],
    ["bus", "doc", { path: planIn(join(at, "one"), "The store."), name: "store-design" }],
    ["bus", "step", { close: true, result: "store-design" }],
    send({ ...about, version: 1, part: "the con", text: "Why?" }),
    send({ ...about, version: 1, part: "the con", quote: "It takes a day.", text: " Why? " }),
    change({ comment: "2000-01-01T00:00:00.000Z", text: "x" }),
    ["bus", "doc", { path: planIn(join(at, "two"), "The store, in two."), name: "store-design", handled: ["2000-01-01T00:00:00.000Z"] }],
    ["bus", "doc", { path: planIn(join(at, "two"), "The store, in two."), name: "store-design" }],
    // About words of a version replaced meanwhile: it quotes them, so it's taken.
    send({ ...about, version: 1, part: "the problem", quote: "The store.", text: "Which one?" }),
    ["bus", "issue", {}],
  ], { setup: ISSUE, mail: true });
  const [, , , noQuote, made, unknown, wrong, second, late, issue] = r.results;
  assert.match(noQuote.stderr ?? noQuote.error ?? "", /needs its part and its quote/);
  assert.equal(made.code, 0, made.stderr ?? made.error);
  const told = r.sent.filter((m) => /Changes requested/.test(m.message));
  assert.equal(told.length, 2);
  assert.ok(told[0].message.includes('On the con, "It takes a day.":\nWhy?'), told[0].message);
  assert.ok(told[0].message.includes(`handled "${JSON.parse(made.stdout).comment}"`), "how the agent clears it");
  assert.match(unknown.stderr ?? unknown.error ?? "", /handled already/);
  assert.match(wrong.stderr, /No open comment on store-design was made at 2000/);
  assert.match(second.stdout, /version 2[\s\S]*Still open on it: .*Why\?/, "nothing published by the refused one, and what's left is said");
  assert.equal(late.code, 0, late.stderr ?? late.error);
  assert.deepEqual(JSON.parse(issue.stdout).comments.map((c) => [c.text, c.doc]), [
    ["Why?", { name: "store-design", version: 1, part: "the con", quote: "It takes a day.", open: true }],
    ["Which one?", { name: "store-design", version: 1, part: "the problem", quote: "The store.", open: true }],
  ]);
});

test("a plan's page offers Request changes beside Approve while it waits, sending the user's words for the version on screen, from a paired browser on the hub's own page alone", async (t) => {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["repos", "add", "org/demo"]);
  coord(home, ["issue", "new", "fix-login", "Fix login", "--repos", "demo"]);
  placeOn(home, "demo", "fix-login");
  planIn(join(home, "plan"));
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = probe.address();
      probe.close(() => done(String(p)));
    });
  });
  const r = node(home, `
    ${SHIP}
    (await import(mod + "/worker/issues.js")).workOn("demo@fix-login", "demo#fix-login");
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const methods = { send: async (p) => { sent.push(p); return {}; } };
    const s = await a.listen(() => {}, () => true, () => methods);
    await new Promise((done) => s[0].listening ? done() : s[0].once("listening", done));
    const runbook = (change, as = null) => runHere(["feature", "runbook", "demo@fix-login", "--change", JSON.stringify(change)], { as, methods });
    await runbook({ add: { id: "write", kind: "work", text: "Write the plan." } });
    await runbook({ add: { id: "approve", kind: "wait", text: "Approve the plan.", with: { for: "document", document: "plan" } } });
    const publish = () => runHere(["doc", "publish", ${JSON.stringify(join(home, "plan"))}, "--name", "plan", "--issue", "fix-login"], { methods, as: "demo@fix-login" });
    await publish();
    await runbook({ close: "write" });
    const { newCode, pair } = await import(mod + "/hub/pages.js");
    const cookie = "coord_browser=" + pair(newCode().code);
    const origin = made.url;
    const get = (path) => fetch(made.url + path, { headers: { cookie } }).then((r) => r.text());
    const seenOn = (html) => ({ version: Number(/version: (\\d+), at/.exec(html)[1]), at: /at: "([^"]+)"/.exec(html)[1] });
    const feedback = (body, { c = cookie, o = origin, type = "application/json" } = {}) => fetch(made.url + "/docs/fix-login/plan/feedback", { method: "POST", headers: { cookie: c, origin: o, "content-type": type }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const out = {};
    out.waiting = await get("/docs/fix-login/plan/");
    const seen = seenOn(out.waiting);
    out.refused = {
      none: await feedback({ ...seen, text: "x" }, { c: "" }),
      elsewhere: await feedback({ ...seen, text: "x" }, { o: "https://elsewhere.example" }),
      form: await feedback({ ...seen, text: "x" }, { type: "text/plain" }),
      empty: await feedback({ ...seen, text: "" }),
    };
    out.sent = await feedback({ ...seen, text: "Cover the sign out too." });
    out.told = sent.splice(0).filter((m) => m.to === "demo@fix-login" && /Changes requested/.test(m.message)).map((m) => m.message);
    await new Promise((d) => setTimeout(d, 5));
    await publish();
    out.replaced = await feedback({ ...seen, text: "Too late." });
    out.issue = JSON.parse((await runHere(["issue", "fix-login", "--json"], { methods })).stdout);
    await runHere(["plan", "approve", "plan", "--issue", "fix-login", "--json"], { methods });
    out.approved = await get("/docs/fix-login/plan/");
    s.forEach((x) => x.close());
    console.log(JSON.stringify(out));`, { COORD_API_PORT: port });
  assert.match(r.waiting, /<button class="waiting quiet" id="changes">Request changes<\/button>/, "beside Approve while it waits");
  assert.match(r.waiting, /id="approve">Approve version 1</);
  assert.deepEqual(Object.fromEntries(Object.entries(r.refused).map(([k, v]) => [k, v.status])), { none: 401, elsewhere: 403, form: 415, empty: 400 });
  assert.equal(r.sent.status, 200, JSON.stringify(r.sent.body));
  assert.deepEqual(r.sent.body.slots, ["demo@fix-login"], "says who it went to");
  assert.equal(r.told.length, 1);
  assert.match(r.told[0], /Changes requested on plan, version 1, of demo#fix-login.*Cover the sign out too\./s);
  assert.equal(r.replaced.status, 409, "a version replaced since isn't the one on screen");
  assert.equal(r.replaced.body.newest, 2);
  assert.deepEqual(r.issue.comments.map((c) => [c.text, c.doc]), [["Cover the sign out too.", { name: "plan", version: 1, open: true }]]);
  assert.ok(!r.approved.includes('id="changes"'), "an approved plan's page has no Request changes");
});

test("a Wait on a document offers Request changes in its row and its task popup, opening a popup that sends what the user says about the document's newest version through the hub", async () => {
  const { default: feature } = await import("../mods/coordinator/shared/feature-runbook.js");
  const state = { ...templatesIn(SHIPPED), issues: { demo: { x: { title: "Store design", state: "held", leash: "gated" } } }, docs: { demo: { x: { "store-design": { title: "Store design", versions: [{ n: 1, at: "t1" }, { n: 2, at: "t2" }] } } } } };
  const refuse = (why) => { throw new Error(why); };
  const made = feature.change(feature.empty(), { use: "plan", for: "demo#x" }, { at: "t", by: null, state: { ...state, slots: { [SLOT]: { issue: "demo#x" } } }, slot: SLOT, refuse });
  const runbook = { ...made, states: { "plan/write": { state: "done", result: "store-design", at: "t", by: SLOT }, "plan/approve": { state: "running", at: "t", by: null } } };
  const v = await slotView({ runbook }, { state, record: { issue: "demo#x" }, answer: () => ({ comment: "t3", slots: [SLOT] }) });
  const row = find(v.view.render(v.theme), "slot-step-plan-approve-changes");
  assert.ok(row && textOf(row).includes("Request changes"), textOf(v.view.render(v.theme)));
  row.handlers.on_click(null, v.cx);
  const props = v.fake.overlays.at(-1).props;
  assert.deepEqual([props.dialog, props.issue, props.document, props.version], ["plan-feedback", "demo#x", "store-design", 2], "about the version the user reads now");
  const task = v.popup({ dialog: "slot-task", slot: SLOT, address: "plan/approve", after: null });
  find(task.render(v.cx), "slot-task-changes").handlers.on_click(null, v.cx);
  assert.equal(v.fake.overlays.at(-1).props.dialog, "plan-feedback", "and from its task popup");
  v.fake.props = { ...props, overlay: "ov-pf" };
  v.fake.closed = [];
  const Dialog = (await import(join(MOD, "features.js"))).featureDialogs()["plan-feedback"];
  const popup = new Dialog(null, v.cx);
  const drawn = popup.render(v.theme);
  assert.ok(textOf(drawn).includes("store-design") && textOf(drawn).includes("version 2"), "naming the document and version");
  find(drawn, "plan-feedback-send").handlers.on_click(null, v.cx);
  await v.cx.settle();
  const asked = () => v.calls.filter((c) => c.includes("plan-feedback"));
  assert.equal(asked().length, 0, "nothing sent with nothing said");
  popup.text.set_value("  Split the store in two.  ");
  find(popup.render(v.theme), "plan-feedback-send").handlers.on_click(null, v.cx);
  await v.cx.settle();
  const [call] = asked();
  assert.ok(call, JSON.stringify(v.calls));
  assert.deepEqual(call.slice(call.indexOf("feature")), ["feature", "plan-feedback", "demo", "--action", "send", "--json"]);
  assert.deepEqual(JSON.parse(call.input), { issue: "demo#x", document: "store-design", version: 2, text: "Split the store in two." });
  assert.ok(v.fake.closed.length, "closed once sent");
});

test("a document that isn't a plan, beside the user's Approve on a Wait for them, takes Request changes as one waiting on its own approval does: on its page, in its row, and its agent republishes it while the Wait stays open", async (t) => {
  const wait = { id: "ok", kind: "wait", text: "Fix these findings?", with: { for: "user", document: "findings" } };
  const r = hubCalls(t, [
    ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ add: { id: "review", kind: "work", text: "List the findings." } }), "--json"]],
    ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ add: wait }), "--json"]],
    ["bus", "doc", { html: "<p>three findings</p>", name: "findings" }],
    ["bus", "step", { close: true }],
    send({ issue: "demo#x", document: "findings", version: 1, text: "Leave the second." }),
    ["bus", "doc", { html: "<p>two findings</p>", name: "findings" }],
  ], { setup: ISSUE, mail: true });
  const [, , published, , asked, again] = r.results;
  assert.equal(published.code, 0, published.stderr);
  assert.equal(asked.code, 0, asked.stderr ?? asked.error);
  assert.match(r.kept[SLOT] ?? "", /Changes requested on findings, version 1, of demo#x[\s\S]*Leave the second\./);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /version 2/);
  assert.equal(r.plugins.runbook.states.ok.state, "running", "still the user's to approve");

  const state = { ...templatesIn(SHIPPED), issues: { demo: { x: { title: "Store design", state: "held", leash: "gated" } } }, docs: { demo: { x: { findings: { title: "Findings", versions: [{ n: 1, at: "t1" }] } } } } };
  const v = await slotView({ runbook: { template: null, held: false, sections: { "": [{ add: wait, after: null, by: null, at: "t" }] }, states: { ok: { state: "running", at: "t", by: null } } } }, { state, record: { issue: "demo#x" } });
  find(v.view.render(v.theme), "slot-step-ok-changes").handlers.on_click(null, v.cx);
  assert.deepEqual([v.fake.overlays.at(-1).props.dialog, v.fake.overlays.at(-1).props.document], ["plan-feedback", "findings"]);

  const home = scratch(t);
  makeHub(home);
  coord(home, ["repos", "add", "org/demo"]);
  coord(home, ["issue", "new", "x", "Store design", "--repos", "demo"]);
  placeOn(home, "demo", "x");
  writeFileSync(join(home, "findings.html"), "<p>three findings</p>");
  coord(home, ["doc", "publish", join(home, "findings.html"), "--name", "findings", "--issue", "x"]);
  const page = `const { docPage, planOf } = await import(mod + "/hub/pages.js"); console.log(JSON.stringify({ html: docPage("/docs/x/findings/").html, feedback: planOf("/docs/x/findings/feedback"), approve: planOf("/docs/x/findings/approve") }));`;
  assert.ok(!node(home, page).html.includes('id="changes"'), "nothing waits on it yet");
  node(home, `(await import(mod + "/worker/issues.js")).workOn("demo@x", "demo#x"); console.log("{}");`);
  coord(home, ["feature", "runbook", "demo@x", "--change", JSON.stringify({ add: wait })]);
  const waiting = node(home, page);
  assert.match(waiting.html, /id="changes">Request changes</);
  assert.ok(!waiting.html.includes('id="approve"'), "approved in the Slot view, never on its page");
  assert.ok(waiting.feedback, "its page may send them");
  assert.equal(waiting.approve, null);
});
