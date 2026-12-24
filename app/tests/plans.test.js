// How agents plan: the one shipped plan skill (skills/default/skills/plan), the plan Runbook that hands it out, and the
// skill's page, drawn in real Chrome from its plan.json through the hub's own server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromePath } from "./chrome.js";
import { scratch, makeHub, makeRepo, startSlot, coord, json, node, freePort, planIn, publishedBefore } from "./helpers.js";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";
import { planProblems } from "../mods/coordinator/shared/plan-format.js";

const ROOT = new URL("../..", import.meta.url).pathname;
const SKILL = join(ROOT, "skills/default/skills/plan");
const skill = () => readFileSync(join(SKILL, "SKILL.md"), "utf8");
const words = (s) => s.split(/\s+/).filter(Boolean).length;

test("every machine has the one plan skill, the old plan-page gone from one that had it unpacked", (t) => {
  const home = scratch(t);
  makeHub(home);
  const shipped = join(home, ".local/state/coordinator/skills-shipped");
  mkdirSync(join(shipped, "default/plan-page"), { recursive: true });
  writeFileSync(join(shipped, "default/plan-page/SKILL.md"), "---\nname: plan-page\ndescription: old\n---\n");
  writeFileSync(join(shipped, ".sum.json"), JSON.stringify({ sum: "the bundle before" }));
  const skills = json(home, ["skills"]).shipped[0].skills;
  assert.ok(skills.includes("plan"));
  assert.ok(!skills.includes("plan-page"));
  assert.ok(!existsSync(join(shipped, "default/plan-page")));
  assert.equal(readFileSync(join(shipped, "default/plan/SKILL.md"), "utf8"), skill(), "the skill as the repo has it");
  for (const file of ["assets/index.html", "scripts/stage", "scripts/inline"]) assert.ok(existsSync(join(shipped, "default/plan", file)), file);
});

test("the plan skill opens with what a plan is, says when there's none, and is short", () => {
  const [, front, body] = skill().split(/^---$/m);
  const start = body.split(/\s+/).slice(0, 110).join(" ");
  assert.match(start, /the problem.*how it works today.*the solution.*pros and cons/i, "its first lines are what a plan is");
  assert.ok(words(body) <= 648, `${words(body)} words, no more than with three parts`);
  assert.match(body, /under 120 words/i, "four parts, shorter than the 150 words three had");
  assert.match(body, /how it works today:\*\* a sentence or two/i);
  assert.match(body, /direct and succinct, free of unnecessary words/i);
  assert.match(body, /^No files, .*or other background\./m);
  assert.match(body, /only when the user asks/i);
  assert.match(body, /can't be undone, loses data or weakens security/i, "the cons a plan always names");
  assert.match(body, /tenets.*only (when|if) .*break/is, "a tenet is named only when the plan breaks it");
  assert.match(body, /text, an icon, a color or a control that already exists isn't a new design/i);
  assert.doesNotMatch(front + body, /every (change|piece of work)|however small|what it affects/i, "nothing of the old rules");
});

test("a plan's four parts are named the same everywhere, and the skill's own example and scaffold hold them", (t) => {
  const four = /the problem, how it works today, the solution, and pros and cons/i;
  const claude = readFileSync(join(ROOT, "CLAUDE.md"), "utf8").split("\n");
  for (const [what, text] of Object.entries({
    "the skill's description": skill().split(/^---$/m)[1],
    "the plan Runbook's Step": SHIPPED.plan.items[0].text,
    "CLAUDE.md on plans": claude.find((l) => l.includes("**Plans, one format.**")),
    "CLAUDE.md on the shipped skills": claude.find((l) => l.includes("Default holds `plan`")),
    "DESIGN.md": readFileSync(join(ROOT, "DESIGN.md"), "utf8"),
  })) assert.match(text, four, what);

  const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(skill())[1]);
  assert.deepEqual(planProblems(example), []);
  const { title, choices, ...parts } = example;
  assert.deepEqual(Object.keys(parts), ["problem", "today", "solution", "pros", "cons"]);
  assert.ok(words(Object.values(parts).flat().join(" ")) < 120, "within its own limit");
  const dir = scratch(t);
  execFileSync(join(SKILL, "scripts/stage"), [dir]);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(dir, "plan.json"), "utf8"))), ["title", "problem", "today", "solution", "pros", "cons"]);
});

test("nothing agents are given names what's gone: the brief, the Runbooks, the catalog, every shipped skill", async () => {
  const { brief } = await import("../mods/coordinator/shared/shared.js");
  const { TYPES, USER_TYPES } = await import("../mods/coordinator/hub/bus.js");
  const given = { brief: brief("demo", "t1"), Runbooks: JSON.stringify(SHIPPED), catalog: JSON.stringify([TYPES, USER_TYPES]) };
  for (const f of globSync(`${ROOT}/skills/{default,extra,agents,console}/**/*.md`)) given[f.slice(ROOT.length)] = readFileSync(f, "utf8");
  for (const [what, text] of Object.entries(given)) assert.ok(!text.includes("plan-page"), `${what} names plan-page`);
});

const SLOT = "demo@t1";

// demo@t1 on its gated issue t1, given Coordinator's change Runbook, each of the agent's `calls` made through its bus:
// { answers, states }.
function change(t, calls) {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  json(home, ["issue", "new", "t1", "Fix a word", "--repos", "demo"]);
  startSlot(home, "demo", "t1");
  return node(home, `
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const { runHere } = await import(mod + "/worker/coord.js");
    const { handle } = await import(mod + "/hub/bus.js");
    (await import(mod + "/hub/feature-runbook.js")).setLaunch(() => {});
    const go = (args, as, input) => runHere(args, { as, input, methods: { send: () => ({ state: "delivered" }) } });
    await go(["feature", "templates", "hub", "--change", ${JSON.stringify(JSON.stringify({ ship: SHIPPED }))}], null);
    await go(["feature", "runbook", ${JSON.stringify(SLOT)}, "--change", JSON.stringify({ use: "change", for: "demo#t1" })], null);
    const answers = [];
    for (const [type, body] of ${JSON.stringify(calls)}) answers.push(await handle(${JSON.stringify(SLOT)}, type, body, (args, env, input) => go(args, env.COORD_AS_SLOT, input)));
    console.log(JSON.stringify({ answers, states: hubLog().state().slots[${JSON.stringify(SLOT)}].plugins.runbook.states }));`);
}
const close = (more = {}) => ["step", { close: true, ...more }];

test("a change on a gated issue goes on without a plan, the reason kept, and still waits for the user's Land", (t) => {
  const why = "Only a word changes, so there's nothing to decide.";
  const r = change(t, [close(), ["step", { change: { skip: "change/plan/approve", why } }], close({ note: why }), close(), close(), close(), close(), close({ result: "Fixes a word." })]);
  for (const a of r.answers) assert.ok(!a.error && (a.code ?? 0) === 0, JSON.stringify(a));
  const handed = JSON.stringify(r.answers[0]);
  assert.match(handed, /change\/plan\/write/);
  assert.match(handed, /needs no plan/, "the Step says a plan may not be needed");
  assert.match(handed, /change \{ skip: .*approve/, "and how to go on without one");
  assert.deepEqual([r.states["change/plan/approve"].state, r.states["change/plan/approve"].why], ["skipped", why], "the user reads why there's no plan");
  assert.equal(r.states["change/test"].state, "done", "the work went on");
  assert.equal(r.states["change/land/approve"].state, "running", "the user still says Land");
  assert.equal(r.states["change/land/go"], undefined, "nothing lands before");
});

test("a change with a plan waits for the user to approve it, as it did", (t) => {
  const r = change(t, [close(), ["doc", { name: "words", title: "Words", path: planIn(join(scratch(t), "words")) }], close({ result: "words" })]);
  assert.equal(r.states["change/plan/approve"].state, "running");
  assert.equal(r.states["change/test"], undefined);
});

const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 4h16v16H4z"/></svg>';
const PARTS = { title: "Sign-ins survive a restart", problem: "Every restart signs everyone out.", today: "The server keeps who is signed in only in memory.", solution: ["Sessions are kept on disk.", "Nothing else changes."], pros: ["No surprise sign-outs."], cons: ["Old sessions can't be recovered once cleared."] };
// Each plan published as a document by its name: its plan.json and the files beside it.
const PLANS = {
  parts: { plan: PARTS },
  "with-choice": { plan: { ...PARTS, choices: [{ question: "Where to keep them", options: ["On disk", "In Redis"], pick: "On disk", why: "Nothing new to run." }] } },
  choices: { plan: { title: "An icon for Archive", choices: [{ question: "Archive's icon", options: [{ label: "Box", src: "icons/box.svg" }, { label: "Drawer", src: "icons/drawer.svg" }], pick: "Drawer" }] }, files: { "icons/box.svg": ICON, "icons/drawer.svg": ICON } },
  mockup: { plan: { ...PARTS, mockups: [{ src: "mockups/list.html", label: "List", width: "desktop" }, { src: "mockups/empty.html", label: "Empty", width: "phone" }] }, files: { "mockups/list.html": "<!doctype html><h1>The list</h1>", "mockups/empty.html": "<!doctype html><h1>Nothing yet</h1>" } },
  more: { plan: { ...PARTS, more: [{ title: "The data model", text: ["A session has a user and an expiry."] }, { title: "Before you switch", table: [{ name: "Agents kept from credentials", label: "Medium", text: "A profile sets a `sandbox`." }, { name: "Draft PRs", text: "They open ready for review." }] }, { title: "Leave behind", list: ["The Now line.", "Off process."] }] } },
  "bad-pick": { before: true, plan: { title: "Bad", choices: [{ question: "Which", options: ["One", "Two"], pick: "Three" }] } },
  // Published before plans had one format: a plan this page can't draw, and one with its own renderer beside its plan.json, in the form it had at version 276.
  before: { before: true, page: "fixtures/plan-page-276.html", plan: { title: "An older plan", gist: "As it was.", sections: [{ title: "The problem", summary: "Something was wrong.", lines: [{ label: "Con", text: "An old line." }] }] } },
};

test("the plan page draws a four-part plan, a choices-only one and one with mockups in real Chrome, and a plan published before still opens", { skip: !chromePath() && "Google Chrome isn't installed" }, async (t) => {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["repos", "add", "org/demo"]);
  coord(home, ["issue", "new", "fix-login", "Fix login", "--repos", "demo"]);
  for (const [name, { plan, page, before, files = {} }] of Object.entries(PLANS)) {
    if (before) publishedBefore(home, "fix-login", name, { "index.html": readFileSync(page ? new URL(page, import.meta.url) : join(SKILL, "assets/index.html"), "utf8"), "plan.json": JSON.stringify(plan) });
    else json(home, ["doc", "publish", planIn(join(home, name), undefined, {}, { "plan.json": JSON.stringify(plan), ...files }), "--name", name, "--issue", "fix-login"]);
    json(home, ["plan", name, "--issue", "fix-login"]);
  }
  const r = node(home, `
    const a = await import(mod + "/hub/api.js"); const made = a.newToken();
    const { docPage } = await import(mod + "/hub/pages.js");
    const { chrome } = await import(${JSON.stringify(new URL("./chrome.js", import.meta.url).href)});
    const s = await a.listen(() => {}, () => true, () => ({}));
    await new Promise((done) => s[0].listening ? done() : s[0].once("listening", done));
    const { createPublicKey, createHash } = await import("node:crypto"); const { readFileSync } = await import("node:fs");
    const spki = createHash("sha256").update(createPublicKey(readFileSync(process.env.COORD_TEST_TLS + "/hub.key")).export({ type: "spki", format: "der" })).digest("base64");
    const b = await chrome({ spki });
    const out = {};
    try {
      await b.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 850, deviceScaleFactor: 1, mobile: false });
      for (const name of ${JSON.stringify(Object.keys(PLANS))}) {
        const frame = /<iframe src="([^"]+)"/.exec(docPage("/docs/demo%23fix-login/" + name + "/").html)[1];
        await b.send("Page.navigate", { url: made.url + frame });
        await b.until('document.readyState === "complete" && !!(document.querySelector("main")?.children.length || document.getElementById("notice")?.hidden === false)');
        await b.until('[...document.querySelectorAll("[data-src]")].every((x) => x.querySelector("svg, img"))', 2000);
        out[name] = await b.evaluate(\`(() => {
          const texts = (q) => [...document.querySelectorAll(q)].map((x) => x.innerText.trim());
          const notice = document.getElementById("notice");
          return { title: document.querySelector("h1")?.innerText, headings: texts("h2"), text: document.body.innerText, picks: texts(".pick"), icons: document.querySelectorAll(".options svg").length, rows: [...document.querySelectorAll(".more tr")].map((r) => [...r.cells].map((c) => c.innerText.trim())), items: texts(".more li"),
            frames: [...document.querySelectorAll("iframe")].map((f) => f.getAttribute("src")), notice: notice && !notice.hidden ? notice.innerText : null,
            height: document.documentElement.scrollHeight, wide: document.documentElement.scrollWidth > innerWidth };
        })()\`);
        if (name === "mockup") {
          await b.evaluate('[...document.querySelectorAll("button")].find((x) => x.innerText.trim() === "Empty").click()');
          out.second = await b.evaluate('document.querySelector("iframe").getAttribute("src")');
        }
      }
    } finally {
      await b.close();
      s.forEach((x) => x.close());
    }
    console.log(JSON.stringify(out));`, { COORD_API_PORT: await freePort() });
  const { parts, choices, mockup, more, before } = r;
  assert.equal(parts.title, PARTS.title);
  assert.deepEqual(parts.headings, ["The problem", "How it works today", "The solution", "Pros", "Cons"], "four parts in order, and nothing else");
  for (const line of [PARTS.problem, PARTS.today, ...PARTS.solution, ...PARTS.pros, ...PARTS.cons]) assert.ok(parts.text.includes(line), line);
  assert.ok(parts.height <= 850, "on one screen");
  for (const [name, x] of Object.entries(r)) if (x.title) assert.equal(x.wide, false, `${name} never scrolls sideways`);
  const chosen = r["with-choice"];
  assert.deepEqual(chosen.picks, ["On disk"]);
  assert.ok(chosen.text.indexOf("Where to keep them") < chosen.text.indexOf("The problem"), "a choice comes first");
  assert.match(chosen.text, /Nothing new to run\./, "with why it's the pick");
  assert.equal(choices.headings.length, 1, "only the choices");
  assert.match(choices.headings[0], /^Your choice\b/);
  assert.deepEqual([choices.picks, choices.icons], [["Drawer"], 2], "the icons side by side, the pick marked");
  assert.deepEqual(mockup.frames, ["mockups/list.html"]);
  assert.equal(r.second, "mockups/empty.html", "each screen a click away");
  assert.deepEqual(more.headings.slice(-3), ["The data model", "Before you switch", "Leave behind"], "what the user asked for, last");
  assert.deepEqual(more.rows, [["Agents kept from credentials\nMedium", "A profile sets a sandbox."], ["Draft PRs", "They open ready for review."]], "a table's rows: a name with its label, and what it says");
  assert.deepEqual(more.items, ["The Now line.", "Off process."]);
  assert.match(r["bad-pick"].notice, /Which.*Three/, "a pick that isn't an option is said, never drawn as if none was made");
  assert.equal(before.title, "An older plan");
  assert.match(before.text, /Something was wrong\.[\s\S]*An old line\./, "a plan published before reads as it did");
});
