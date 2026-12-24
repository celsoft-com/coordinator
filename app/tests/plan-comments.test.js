// Comments on a plan's parts, on its page in real Chrome (the plan skill's page in its sandboxed frame, hub/pages.js
// around it, hub/feature-plan-feedback.js): one place per thing the plan says or asks, never on what only labels it;
// each sent to the agent as it's made, quoting its part; a new version drawn in place on the open page, clearing only
// the comments it names; Approve held back meanwhile.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { scratch, makeHub, coord, node, placeOn, planIn, publishedBefore } from "./helpers.js";
import { chromePath } from "./chrome.js";

const PLAN = {
  title: "Sign-ins survive a restart",
  choices: [
    { question: "Where are sessions kept?", options: ["On disk", "In Redis"], pick: "On disk", why: "Nothing new to run." },
    { question: "Which icon?", options: [{ label: "Box", src: "box.svg" }, { label: "Key", src: "key.svg" }], pick: "Key" },
  ],
  problem: "Every restart signs everyone out.",
  today: "The server keeps who is signed in only in memory.",
  solution: ["Sessions are read back as the server starts.", "A session ends after `30` days."],
  mockups: [{ label: "Signed in", src: "in.html", text: "What you see first." }, { label: "Signed out", src: "out.html", text: "After 30 days." }],
  pros: ["Nobody signs in again.", "Deploys are quiet."],
  cons: ["The disk holds sessions.", "A file to clean up."],
  more: [
    { title: "Screens", text: "Two change.", table: [{ name: "Sign in", label: "Small", text: "Says how long." }, { name: "Devices", label: "Medium", text: "Lists each session." }] },
    { title: "Left out", list: ["Sign-in by phone.", "Passkeys."] },
    { title: "One more look", mockups: [{ label: "Devices", src: "in.html", text: "Each with a button." }] },
  ],
};
// Each part of PLAN that takes a comment, once, in the page's order: what it's part of, and words of its own.
const PARTS = [
  ["the choice", "Where are sessions kept?"], ["the choice", "Which icon?"],
  ["the problem", "Every restart signs everyone out."],
  ["how it works today", "The server keeps who is signed in only in memory."],
  ["the solution", "Sessions are read back as the server starts."], ["the solution", "A session ends after 30 days."],
  ["the mockup", "Signed in"],
  ["the pro", "Nobody signs in again."], ["the pro", "Deploys are quiet."],
  ["the con", "The disk holds sessions."], ["the con", "A file to clean up."],
  ["“Screens”", "Two change."], ["“Screens”", "Says how long."], ["“Screens”", "Lists each session."],
  ["“Left out”", "Sign-in by phone."], ["“Left out”", "Passkeys."],
  ["the mockup", "Each with a button."],
];
const LABELS = ["Sign-ins survive a restart", "The problem", "How it works today", "The solution", "Pros", "Cons", "Screens", "Left out", "One more look"];

test("a comment on any part of a plan, never on its labels, goes to the agent at once; a version naming it clears it alone on the open page, with the scroll, the other comments and what's half typed left as they were; Approve waits for them", { skip: !chromePath() && "Google Chrome isn't installed" }, async (t) => {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["repos", "add", "org/demo"]);
  for (const slug of ["fix-login", "older"]) coord(home, ["issue", "new", slug, "Fix login", "--repos", "demo"]);
  placeOn(home, "demo", "fix-login");
  const mock = { "in.html": "<p>signed in</p>", "out.html": "<p>signed out</p>",
    "key.svg": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 2h20"/></svg>',
    // A picture that would speak as the user, were anything of it to run.
    "box.svg": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="window.ran = 1"><image href="nowhere.png" onerror="window.ran = 2"/><script>window.ran = 3</script><path d="M2 2h20"/></svg>' };
  planIn(join(home, "one"), "", PLAN, mock);
  // The next version: longer above what the user is looking at, one part reworded that they commented on.
  const next = { ...PLAN, problem: [PLAN.problem, ...Array.from({ length: 6 }, (_, i) => `More of the problem, ${i}.`)], solution: [PLAN.solution[0], "A session ends after a week."], pros: [PLAN.pros[0], "Deploys go unnoticed."] };
  planIn(join(home, "two"), "", next, mock);
  planIn(join(home, "three"), "", { ...next, title: "Sign-ins last" }, mock);
  publishedBefore(home, "older", "plan", { "index.html": '<h1>An older plan</h1><script>parent.postMessage({ "coord-plan-page": "rendered" }, "*")</script>' });
  coord(home, ["plan", "plan", "--issue", "older"]);
  // One in the plan format as version 283 had it, three parts, on the page it was published on.
  publishedBefore(home, "fix-login", "three-parts", { "index.html": readFileSync(new URL("fixtures/plan-page-283.html", import.meta.url), "utf8"), "plan.json": JSON.stringify({ title: "Three parts", problem: "It breaks.", solution: "Fix it.", pros: ["It works."], cons: ["It takes a day."] }) }, { plan: true });
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = probe.address();
      probe.close(() => done(String(p)));
    });
  });
  const r = node(home, `
    { const { shipFeatures } = await import(mod + "/hub/server.js"); shipFeatures((await import(mod + "/worker/hub-log.js")).hubLog()); }
    (await import(mod + "/worker/issues.js")).workOn("demo@fix-login", "demo#fix-login");
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const { runHere } = await import(mod + "/worker/coord.js");
    const { chrome } = await import(${JSON.stringify(new URL("./chrome.js", import.meta.url).href)});
    const sent = [];
    const methods = { send: async (p) => { sent.push(p); return {}; } };
    const s = await a.listen(() => {}, () => true, () => methods);
    await new Promise((done) => s[0].listening ? done() : s[0].once("listening", done));
    const runbook = (change) => runHere(["feature", "runbook", "demo@fix-login", "--change", JSON.stringify(change)], { as: null, methods });
    await runbook({ add: { id: "write", kind: "work", text: "Write the plan." } });
    await runbook({ add: { id: "approve", kind: "wait", text: "Approve the plan.", with: { for: "document", document: "plan" } } });
    const publish = (from, handled = []) => runHere(["doc", "publish", ${JSON.stringify(home)} + "/" + from, "--name", "plan", "--issue", "fix-login", ...(handled.length ? ["--handled", handled.join(",")] : [])], { methods, as: "demo@fix-login" });
    const out = { published: await publish("one") };
    await runbook({ close: "write" });
    const { createPublicKey, createHash } = await import("node:crypto"); const { readFileSync } = await import("node:fs");
    const spki = createHash("sha256").update(createPublicKey(readFileSync(process.env.COORD_TEST_TLS + "/hub.key")).export({ type: "spki", format: "der" })).digest("base64");
    const { newCode, pair } = await import(mod + "/hub/pages.js");
    const b = await chrome({ spki });
    try {
      await b.send("Page.bringToFront");
      await b.send("Network.setCookie", { name: "coord_browser", value: pair(newCode().code), url: made.url, secure: true, httpOnly: true });
      const shown = (id) => '(() => { const e = document.getElementById("' + id + '"); return e && getComputedStyle(e).display !== "none" && e.getClientRects().length > 0 ? { text: e.textContent.trim(), off: Boolean(e.disabled) } : null; })()';
      const bar = async () => ({ approve: await b.evaluate(shown("approve")), changes: await b.evaluate(shown("changes")), hold: await b.evaluate(shown("hold")), told: await b.evaluate(shown("told")), state: await b.evaluate('document.getElementById("bar").dataset.state') });
      const until = async (test, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((d) => setTimeout(d, 25))) { const v = await test(); if (v) return v; } return null; };
      const told = () => sent.filter((m) => m.to === "demo@fix-login" && /Changes requested on|their comment on/.test(m.message)).map((m) => m.message);
      const comments = async () => JSON.parse((await runHere(["issue", "fix-login", "--json"], { methods })).stdout).comments ?? [];
      const open = async (path) => {
        await b.send("Page.navigate", { url: "about:blank" });
        await b.send("Page.navigate", { url: made.url + path });
        await b.until('document.readyState === "complete" && document.getElementById("bar")?.dataset.load === "rendered"');
      };
      // The plan's own frame, with its commenting on.
      const plan = async (v) => { const f = await b.frame("/plan/v" + v + "/"); await f.until('document.body.classList.contains("open")'); return f; };
      const clickOn = (words) => '(() => { const p = [...document.querySelectorAll(".place")].find((x) => x.textContent.includes(' + JSON.stringify(words) + ')); p.click(); })()';
      const button = (words) => '[...document.querySelectorAll(".write button")].find((x) => x.textContent.trim() === ' + JSON.stringify(words) + ').click()';
      const type = (words) => '(() => { const a = document.querySelector(".write textarea"); a.value = ' + JSON.stringify(words) + '; a.dispatchEvent(new Event("input", { bubbles: true })); })()';
      const said = (f) => f.evaluate('[...document.querySelectorAll(".said")].map((x) => x.querySelector("span").textContent)');
      const underSaid = (f, words) => f.evaluate('(() => { const x = [...document.querySelectorAll(".said")].find((x) => x.textContent.includes(' + JSON.stringify(words) + ')); return (x?.closest(".place") ?? x?.previousElementSibling ?? x?.closest("tr")?.previousElementSibling)?.textContent; })()');
      const comment = async (f, words) => {
        const n = told().length;
        await f.evaluate(button("Comment"));
        const ok = (await until(() => told().length > n)) && (await f.until('[...document.querySelectorAll(".said")].some((x) => x.textContent.includes(' + JSON.stringify(words) + ') && x.textContent.includes("Sent"))'));
        // Nothing after it could pass: stop at once, saying what the page shows.
        if (!ok) throw new Error("not sent: " + words + " | " + told().length + " told, " + n + " before | " + (await f.evaluate('[...document.querySelectorAll(".said, .write")].map((x) => x.textContent + " " + (x.querySelector("textarea")?.value ?? "")).join(" / ")')) + " | " + JSON.stringify(await bar()));
      };

      await open("/docs/fix-login/plan/");
      let f = await plan(1);
      out.hint = await f.evaluate('document.querySelector(".hint").textContent');
      out.places = await f.evaluate('[...document.querySelectorAll(".place")].map((p) => p.textContent.replace(/\\\\s+/g, " "))');
      out.nested = await f.evaluate('document.querySelectorAll(".place .place").length');
      // Every text the page draws: how many places hold it.
      out.texts = await f.evaluate('(() => { const w = document.createTreeWalker(document.querySelector(".wrap"), NodeFilter.SHOW_TEXT), all = []; for (let n; (n = w.nextNode()); ) if (n.data.trim()) { let c = 0; for (let e = n.parentElement; e; e = e.parentElement) if (e.classList.contains("place")) c++; all.push([n.data.trim(), c, Boolean(n.parentElement.closest("button"))]); } return all; })()');
      await f.until('document.querySelectorAll(".picture svg").length === 2');
      await f.until('performance.getEntriesByType("resource").some((x) => x.name.endsWith("nowhere.png"))');
      out.picture = await f.evaluate('({ ran: window.ran ?? null, drawn: document.querySelectorAll(".picture svg path").length })');
      out.before = await bar();
      // A real click on the words, in the frame, and typing where it puts the cursor.
      const at = await f.evaluate('(() => { const r = [...document.querySelectorAll(".place")].find((x) => x.textContent.includes("A session ends")); r.scrollIntoView({ block: "center" }); const q = r.getBoundingClientRect(); return { x: q.x + 40, y: q.y + 10 }; })()');
      const top = await b.evaluate('document.querySelector("iframe").getBoundingClientRect().y');
      // Chrome sends the frame no click until it has drawn it where it is now: clicked until one arrives.
      out.focused = await until(async () => {
        for (const kind of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", { type: kind, x: at.x, y: at.y + top, button: "left", clickCount: 1 });
        return f.until('document.activeElement.tagName === "TEXTAREA" && document.hasFocus()', 200);
      });
      await f.send("Input.insertText", { text: "Make it 7 days." });
      out.typed = await f.until('document.querySelector(".write textarea")?.value', 2000);
      if (!out.typed) throw new Error("nothing typed: " + JSON.stringify(await f.evaluate('({ focus: document.hasFocus(), on: document.activeElement.outerHTML.slice(0, 200), boxes: document.querySelectorAll(".write").length, value: document.activeElement.value, high: innerHeight })')) + JSON.stringify({ at, top }));
      out.writing = await until(async () => { const x = await bar(); return x.approve.off && x; });
      await comment(f, "Make it 7 days.");
      out.first = { told: told(), bar: await until(async () => { const x = await bar(); return /has your comment/.test(x.hold?.text ?? "") && x; }), said: await said(f), under: await underSaid(f, "Make it 7 days.") };
      // A choice's other option in one click.
      await f.evaluate(clickOn("Where are sessions kept?"));
      out.offers = await f.evaluate('[...document.querySelectorAll(".write button")].map((x) => x.textContent)');
      await f.evaluate(button("In Redis instead"));
      await comment(f, "In Redis instead.");
      await f.evaluate(clickOn("Lists each session."));
      await f.evaluate(type("With a button to end it."));
      await comment(f, "With a button to end it.");
      await f.evaluate(clickOn("Deploys are quiet."));
      await f.evaluate(type("How quiet?"));
      await comment(f, "How quiet?");
      await f.evaluate(clickOn("Passkeys."));
      await f.evaluate(type("Never mind."));
      await f.evaluate(button("Cancel"));
      // A mockup's, from its bar: under its own screen, the second kept shown through what follows. Reworded, then taken back.
      await f.evaluate('[...document.querySelectorAll(".screens button")][1].click(); document.querySelector(".mockup .comment").click()');
      await f.evaluate(type("Bigger."));
      await comment(f, "Bigger.");
      await f.evaluate('[...document.querySelectorAll(".screens button")][0].click()');
      out.otherScreen = await said(f);
      await f.evaluate('[...document.querySelectorAll(".screens button")][1].click()');
      const on = (words, label) => '[...[...document.querySelectorAll(".said")].find((x) => x.textContent.includes(' + JSON.stringify(words) + ')).querySelectorAll("button")].find((x) => x.textContent === "' + label + '").click()';
      await f.evaluate(on("Bigger.", "Edit"));
      await f.evaluate(type("Much bigger."));
      await comment(f, "Much bigger.");
      out.reworded = told().at(-1);
      await f.evaluate(on("Much bigger.", "Remove"));
      await until(() => /took back/.test(told().at(-1)));
      out.took = told().at(-1);
      await f.until('![...document.querySelectorAll(".said")].some((x) => x.textContent.includes("bigger"))');
      out.all = { said: await said(f), told: told().length, bar: await until(async () => { const x = await bar(); return /has your 4 comments/.test(x.hold?.text ?? "") && x; }) };

      // The user is typing further down as the agent publishes a version naming the first comment alone.
      await f.evaluate(clickOn("A file to clean up."));
      await f.evaluate(type("Who cleans it up"));
      const where = '(() => { const a = document.activeElement; return { typing: a.tagName === "TEXTAREA", text: a.value, cursor: a.selectionStart, top: Math.round(a.getBoundingClientRect().top), scroll: Math.round(scrollY), same: Boolean(window.same) }; })()';
      // Its web font, arriving meanwhile, would move it too.
      await f.until('document.readyState === "complete" && document.fonts.status === "loaded" && [...document.fonts].some((x) => x.status === "loaded")', 3000);
      await f.evaluate('window.same = true; document.activeElement.setSelectionRange(3, 3); document.querySelector(".cons").scrollIntoView({ block: "center" })');
      out.at = await f.evaluate(where);
      const before = await comments();
      out.wrong = await publish("two", ["2000-01-01T00:00:00.000Z"]);
      out.again = await publish("two", [before.find((c) => c.text === "Make it 7 days.").at]);
      if (!(await b.until('document.getElementById("approve").textContent === "Approve version 2" && document.getElementById("bar").dataset.load === "rendered"'))) throw new Error("version 2 not shown: " + JSON.stringify({ again: out.again, bar: await bar(), load: await b.evaluate('document.getElementById("bar").dataset.load + " " + document.getElementById("failed").textContent'), notice: await f.evaluate('document.getElementById("notice").textContent'), now: await b.evaluate('performance.getEntriesByType("resource").filter((x) => x.name.includes("/now?")).map((x) => [x.responseStatus, Math.round(x.startTime), Math.round(x.duration)]).slice(-5)'), at: await b.evaluate("Math.round(performance.now())") }));
      await until(async () => !(await said(f)).includes("Make it 7 days."));
      out.updated = { at: await f.evaluate(where), said: await said(f), others: await f.evaluate('document.querySelector(".others")?.textContent'), text: await f.evaluate('document.querySelector("main").innerText'), bar: await bar(), screen: await f.evaluate('document.querySelector(".mockup .bar b").textContent'), under: await underSaid(f, "In Redis instead.") };
      await f.send("Input.insertText", { text: "!" });
      out.updated.typed = await f.until('document.activeElement.value?.includes("!") && document.activeElement.value');

      // A reload: the sent ones from the hub, the half-typed one from this browser.
      await open("/docs/fix-login/plan/");
      f = await plan(2);
      await f.until('document.querySelector(".write textarea")?.value');
      out.reloaded = { said: await said(f), typed: await f.evaluate('document.querySelector(".write textarea")?.value'), on: await f.evaluate('document.querySelector(".write")?.closest(".place")?.textContent') };
      await f.evaluate(button("Cancel"));

      // One on the whole plan, then a version naming all of them: nothing is left, and Approve is back.
      await b.evaluate('document.getElementById("changes").click(); const w = document.getElementById("said"); w.value = "Shorter, please."; w.dispatchEvent(new Event("input", { bubbles: true })); document.getElementById("send").click()');
      await f.until('document.querySelector(".others")?.textContent.includes("Shorter, please.")');
      out.whole = { others: await f.evaluate('document.querySelector(".others").textContent'), told: told().at(-1), bar: await bar() };
      out.issue = await comments();
      out.last = await publish("three", out.issue.filter((c) => c.doc.open).map((c) => c.at));
      await b.until('document.getElementById("approve").textContent === "Approve version 3" && !document.getElementById("approve").disabled && document.getElementById("bar").dataset.load === "rendered"');
      out.clear = { bar: await bar(), said: await said(f), others: await f.evaluate('Boolean(document.querySelector(".others"))'), title: await f.evaluate('document.getElementById("title").textContent') };
      out.done = await comments();
      await b.evaluate('document.getElementById("approve").click()');
      out.approved = await b.until('document.getElementById("bar").dataset.state === "approved" && document.getElementById("approved-v").textContent');
      out.closed = await f.until('!document.body.classList.contains("open")');

      await runbook({ add: { id: "three", kind: "wait", text: "Approve the plan.", with: { for: "document", document: "three-parts" } }, after: "write" });
      await open("/docs/fix-login/three-parts/");
      const three = await b.frame("/three-parts/v1/");
      await three.until('document.body.classList.contains("open")');
      out.three = { headings: await three.evaluate('[...document.querySelectorAll("h2")].map((x) => x.textContent)'), notice: await three.evaluate('document.getElementById("notice").hidden') };
      await three.evaluate(clickOn("It breaks."));
      await three.evaluate(type("Where?"));
      await comment(three, "Where?");
      Object.assign(out.three, { told: told().at(-1), said: await said(three), bar: await until(async () => { const x = await bar(); return x.hold && x; }) });

      await open("/docs/older/plan/");
      const older = await b.frame("/older/plan/v1/");
      out.older = { bar: await bar(), title: await older.until('document.querySelector("h1")?.textContent') };
      await b.evaluate('document.getElementById("approve").click()');
      out.olderApproved = await b.until('document.getElementById("bar").dataset.state === "approved"');
      // Approved, or an earlier version: nothing takes a comment.
      await b.send("Page.navigate", { url: made.url + "/docs/fix-login/plan/v1/" });
      const first = await b.frame("/fix-login/plan/v1/");
      await first.until('document.getElementById("title")?.textContent');
      await new Promise((d) => setTimeout(d, 300));
      out.old = await first.evaluate('({ open: document.body.classList.contains("open"), hint: getComputedStyle(document.querySelector(".hint")).display })');
    } finally {
      await b.close();
      s.forEach((x) => x.close());
    }
    console.log(JSON.stringify(out));`, { COORD_API_PORT: port });
  assert.equal(r.published.code, 0, r.published.stderr);
  assert.equal(r.hint, "Click any part to comment on it.");

  assert.equal(r.places.length, PARTS.length, r.places.join("\n"));
  PARTS.forEach(([, words], i) => assert.ok(r.places[i].includes(words), `place ${i} is ${words}: ${r.places[i]}`));
  assert.equal(r.nested, 0, "no place inside another");
  for (const label of LABELS) assert.equal(r.texts.find(([text]) => text === label)?.[1], 0, `${label} only labels, and takes no comment`);
  const free = r.texts.filter(([text, n, button]) => n !== 1 && !button && !LABELS.includes(text) && text !== r.hint && !/^(Your choices|comment on it for another)/.test(text) && !/^[✓(),.;]*$/.test(text));
  assert.deepEqual(free, [], "every other text is in one place");

  assert.deepEqual(r.picture, { ran: null, drawn: 2 }, "a picture is drawn, and nothing of it runs");
  assert.deepEqual([r.before.approve, r.before.changes.text, r.before.hold], [{ text: "Approve version 1", off: false }, "Request changes", null]);
  assert.ok(r.focused, "a click on the words opens a box there, ready to type in");
  assert.equal(r.typed, "Make it 7 days.");
  assert.match(r.writing.hold.text, /^Send or cancel what you're writing/, "Approve waits while one is written");
  assert.equal(r.first.told.length, 1, "sent as it's made, on its own");
  assert.match(r.first.told[0], /^Changes requested on plan, version 1, of demo#fix-login/);
  assert.ok(r.first.told[0].includes('On the solution, "A session ends after 30 days.":\nMake it 7 days.'), r.first.told[0]);
  assert.match(r.first.told[0], /handled "20/, "saying how to clear it");
  assert.deepEqual(r.first.said, ["Make it 7 days."]);
  assert.match(r.first.under, /A session ends after/);
  assert.equal(r.first.bar.approve.off, true, "and while its agent has it");
  assert.deepEqual(r.offers, ["Comment", "Cancel", "In Redis instead"]);
  assert.ok(!r.otherScreen.includes("Bigger."), "a mockup's comment is under its own screen");
  assert.match(r.reworded, /reworded their comment on plan[\s\S]*On the mockup, "Signed out: After 30 days\.":\nMuch bigger\./);
  assert.match(r.took, /took back their comment on plan[\s\S]*Much bigger\./);
  assert.deepEqual(r.all.said.sort(), ["How quiet?", "In Redis instead.", "Make it 7 days.", "With a button to end it."], "a cancelled one is no comment");
  assert.equal(r.all.told, 7, "each told once, and the two changes to one");

  assert.equal(r.wrong.code, 2);
  assert.match(r.wrong.stderr, /No open comment on plan was made at 2000-01-01T00:00:00\.000Z\. Still open on it: /, "a comment that isn't there is refused, nothing published");
  assert.equal(r.again.code, 0, r.again.stderr);
  assert.match(r.again.stdout, /version 2[\s\S]*Still open on it: .*In Redis instead\./, "the agent is told which are left");
  const { at, updated } = r;
  assert.ok(at.scroll > 0, "scrolled down");
  assert.deepEqual(updated.at.same && [updated.at.typing, updated.at.text, updated.at.cursor], [true, "Who cleans it up", 3], "the page never reloaded: still typing, the cursor where it was");
  assert.ok(Math.abs(updated.at.top - at.top) <= 1, `what they were at hasn't moved on the screen: ${at.top}, ${updated.at.top}`);
  assert.ok(updated.at.scroll > at.scroll, "though the plan grew above it");
  assert.equal(updated.typed, "Who! cleans it up", "and the next key goes there");
  assert.match(updated.text, /A session ends after a week\./, "the new version is on the page");
  assert.deepEqual(updated.said.sort(), ["How quiet?", "In Redis instead.", "With a button to end it."], "only the comment it named is gone");
  assert.match(updated.under, /Where are sessions kept/);
  assert.match(updated.others, /On the pro of version 1.*Deploys are quiet\..*How quiet\?/s, "one whose words are gone is shown with them");
  assert.ok(!/In Redis/.test(updated.others));
  assert.equal(updated.screen, "Signed out", "the screen they chose is still shown");
  assert.equal(updated.bar.approve.off, true);

  assert.deepEqual(r.reloaded.said.sort(), ["How quiet?", "In Redis instead.", "With a button to end it."]);
  assert.equal(r.reloaded.typed, updated.typed, "what's half typed survives a reload");
  assert.match(r.reloaded.on, /A file to clean up/);
  assert.match(r.whole.others, /On the whole plan.*Shorter, please\./s);
  assert.match(r.whole.told, /version 2, of demo#fix-login[^\n]*\nShorter, please\./);
  assert.deepEqual(r.issue.map((c) => [c.text, c.doc.part ?? null, c.doc.quote ?? null, c.doc.open ?? c.doc.handled]), [
    ["Make it 7 days.", "the solution", "A session ends after 30 days.", 2],
    ["In Redis instead.", "the choice", "Where are sessions kept? On disk (your pick) or In Redis", true],
    ["With a button to end it.", "“Screens”", "Devices (Medium): Lists each session.", true],
    ["How quiet?", "the pro", "Deploys are quiet.", true],
    ["Shorter, please.", null, null, true],
  ], "each on its issue, with its words and what became of it");
  assert.equal(r.last.code, 0, r.last.stderr);
  assert.ok(!/Still open/.test(r.last.stdout));
  assert.deepEqual([r.clear.said, r.clear.others, r.clear.title, r.clear.bar.approve], [[], false, "Sign-ins last", { text: "Approve version 3", off: false }]);
  assert.ok(r.done.every((c) => !c.doc.open));
  assert.equal(r.approved, "3");
  assert.ok(r.closed, "an approved plan takes no more comments");

  assert.deepEqual([r.three.headings, r.three.notice, r.three.said], [["The problem", "The solution", "Pros", "Cons"], true, ["Where?"]], "a plan published with three parts opens and takes a comment as it did");
  assert.match(r.three.told, /^Changes requested on three-parts, version 1[\s\S]*On the problem, "It breaks\.":\nWhere\?/);
  assert.equal(r.three.bar.approve.text, "Approve version 1");

  assert.equal(r.older.title, "An older plan");
  assert.deepEqual([r.older.bar.approve, r.older.bar.changes.text], [{ text: "Approve version 1", off: false }, "Request changes"], "a plan from before opens as it did");
  assert.ok(r.olderApproved, "and can be approved");
  assert.deepEqual(r.old, { open: false, hint: "none" }, "a version replaced since takes no comment");
});
