// Runbooks, the pure model (shared/runbook.js): Templates inheriting and including each other, a slot's Runbook made
// from them with its Overrides and progress, what runs next, and who may change what.
import { test } from "node:test";
import assert from "node:assert/strict";
import { library, bound, resolve, next, due, make, change, itemAt, adding, checkTemplate, stepForm } from "../mods/coordinator/shared/runbook.js";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";

const AT = "2026-12-19T00:00:00.000Z";
const AGENT = "demo@t1";

const shipped = () => ({
  fix: {
    on: ["start"],
    items: [
      { id: "read", kind: "work", text: "Read the issue." },
      { id: "plan", include: ["plan-page", "no-plan"] },
      { id: "build", kind: "work", text: "Build it; run {tests} tests.", options: { tests: { choices: ["changed", "all"] }, size: { choices: ["small", "big"], owner: "user" } } },
      { id: "checks", lanes: [{ id: "lint", include: ["lint"] }, { id: "types", include: ["types"] }] },
      { id: "approve", kind: "wait", text: "Wait for the user.", with: { for: "user" } },
      { id: "land", kind: "action", text: "Land.", with: { action: "land", tests: "{tests}" } },
    ],
  },
  "plan-page": { items: [{ id: "write", kind: "work", text: "Write the plan page." }, { id: "ok", kind: "wait", text: "Wait for approval.", with: { for: "user" } }] },
  "no-plan": { items: [] },
  lint: { items: [{ id: "run", kind: "script", text: "Lint.", with: { script: "lint" } }] },
  types: { items: [{ id: "run", kind: "script", text: "Types.", with: { script: "tsc" } }] },
});
// The user's own fix: Coordinator's, held for their approval of the list, with no plan.
const yours = () => ({ fix: { from: "fix", hold: true, overrides: [{ choose: "plan", option: "template", value: "no-plan" }] } });

const lib = (...scopes) => library(...scopes);
const ids = (steps) => steps.map((x) => x.address);
// Applies changes in order, as [change, by] pairs or changes by the user.
const run = (runbook, l, ...changes) => changes.reduce((r, c) => (Array.isArray(c) ? change(r, c[0], { at: AT, by: c[1], lib: l }) : change(r, c, { at: AT, lib: l })), runbook);
const refused = (fn, words) => assert.throws(fn, (e) => e.refused === true && (words ? e.message.includes(words) : true));
const freeze = (x) => (x && typeof x === "object" ? Object.freeze(Object.values(x).forEach(freeze) ?? x) : x);

test("a Template inheriting its own name gets the one below it, its hold and Overrides on top; an event's binding is found from the highest scope", () => {
  const l = lib({}, yours(), shipped());
  const tree = resolve(make("fix", l), l);
  assert.equal(tree.hold, true, "the user's hold, over Coordinator's none");
  assert.equal(itemAt(tree, "plan").template, "no-plan", "its Override picks the plan's Template");
  assert.deepEqual(ids(tree.items), ["read", "plan", "build", "checks", "approve", "land"]);
  assert.deepEqual(bound(l, "start"), ["fix"], "the user's copy keeps Coordinator's events");
  assert.deepEqual(bound(lib({}, { fix: { from: "fix", on: [] } }, shipped()), "start"), [], "until it sets its own");
  assert.deepEqual(bound(lib({}, { mine: { from: "fix" } }, shipped()), "start"), ["fix"], "a clone by another name runs on none");
  assert.deepEqual(bound(l, "resume"), []);
  refused(() => resolve(make("nope", l), l), "There's no Runbook nope.");
});

test("a held Runbook runs nothing until it's released (by the user or the slot's agent); then Steps come in order, Sections inside them, an empty Section passed", () => {
  const l = lib({}, yours(), shipped());
  let r = make("fix", l);
  assert.deepEqual(due(resolve(r, l)), [], "held: nothing due");
  assert.equal(run(r, l, [{ release: true }, AGENT]).held, false, "the slot's agent releases it too");
  r = run(r, l, { release: true });
  assert.deepEqual(ids(due(resolve(r, l))), ["read"]);
  r = run(r, l, { begin: "read" }, [{ close: "read", note: "Holds." }, AGENT]);
  assert.equal(r.states.read.state, "done");
  assert.equal(r.states.read.note, "Holds.");
  assert.deepEqual(ids(due(resolve(r, l))), ["build"], "no-plan's Section is empty, so build is next");
});

test("a Section's Steps are addressed by its path, and the plan page Template runs its own Steps before build", () => {
  const l = lib(shipped());
  let r = run(make("fix", l), l, { begin: "read" }, { close: "read" });
  assert.deepEqual(ids(due(resolve(r, l))), ["plan/write"]);
  r = run(r, l, { begin: "plan/write" }, { close: "plan/write" });
  assert.deepEqual(ids(due(resolve(r, l))), ["plan/ok"], "a Wait Step is the hub's to start");
});

test("Lanes run side by side, Coordinator's Steps in every Lane at once, and what follows waits for all of them", () => {
  const l = lib({}, yours(), shipped());
  let r = run(make("fix", l), l, { release: true }, { begin: "read" }, { close: "read" }, { begin: "build" }, { close: "build" });
  assert.deepEqual(ids(due(resolve(r, l))), ["checks/lint/run", "checks/types/run"]);
  r = run(r, l, { begin: "checks/lint/run" }, { begin: "checks/types/run" }, { close: "checks/lint/run" });
  assert.deepEqual(ids(next(resolve(r, l)).running), ["checks/types/run"]);
  assert.deepEqual(due(resolve(r, l)), [], "approve waits for the other Lane");
  r = run(r, l, { close: "checks/types/run" });
  assert.deepEqual(ids(due(resolve(r, l))), ["approve"]);
  r = run(r, l, { begin: "approve" }, { close: "approve" }, { begin: "land" }, { close: "land" });
  assert.equal(next(resolve(r, l)).done, true);
});

test("an agent gets one Work Step at a time, even when Lanes have several ready", () => {
  const l = lib({
    two: { items: [{ id: "both", lanes: [{ id: "a", include: ["one"] }, { id: "b", include: ["one"] }] }] },
    one: { items: [{ id: "do", kind: "work", text: "Do it." }] },
  });
  let r = make("two", l);
  assert.deepEqual(ids(next(resolve(r, l)).ready), ["both/a/do", "both/b/do"]);
  assert.deepEqual(ids(due(resolve(r, l))), ["both/a/do"]);
  r = run(r, l, { begin: "both/a/do" });
  assert.deepEqual(due(resolve(r, l)), [], "the other waits while one is running");
  refused(() => change(r, { begin: "both/b/do" }, { at: AT, lib: l, strict: true }), "isn't due");
});

test("Options fill a Step's text and with; the agent picks with a reason, an Option the user owns is theirs alone", () => {
  const l = lib(shipped());
  let r = make("fix", l);
  assert.equal(itemAt(resolve(r, l), "build").text, "Build it; run changed tests.");
  r = run(r, l, [{ choose: "build", option: "tests", value: "all", why: "It touches the schema." }, AGENT]);
  const build = itemAt(resolve(r, l), "build");
  assert.equal(build.text, "Build it; run all tests.");
  assert.deepEqual([build.options.tests.by, build.options.tests.why], [AGENT, "It touches the schema."]);
  assert.equal(itemAt(resolve(r, l), "land").with.tests, "{tests}", "only a Step's own Options fill it; another name is left as it is");
  refused(() => run(r, l, [{ choose: "build", option: "size", value: "big" }, AGENT]), "the user's to choose");
  refused(() => run(r, l, { choose: "build", option: "tests", value: "some" }), "tests is one of changed, all");
  assert.equal(itemAt(resolve(run(r, l, { choose: "build", option: "size", value: "big" }), l), "build").options.size.value, "big");
});

test("an agent takes back a Wait for the user it added itself while it waits (skipped, with why), never one it didn't add, one the user added, or one finished", () => {
  const l = lib(shipped());
  const ask = { kind: "wait", text: "Confirm the map", with: { for: "user", label: "Confirm", document: "runbooks-map" } };
  let r = make("fix", l);
  r = run(r, l, [{ add: { ...ask, id: "mine" }, after: null }, AGENT], { add: { ...ask, id: "theirs" }, after: "mine" }, { begin: "mine" });
  const back = run(r, l, [{ skip: "mine", why: "badly put" }, AGENT]);
  assert.deepEqual([back.states.mine.state, back.states.mine.why], ["skipped", "badly put"]);
  refused(() => run(r, l, [{ skip: "mine" }, "other@t1"]), "mine has started");
  r = run(r, l, { close: "mine" }, { begin: "theirs" });
  refused(() => run(r, l, [{ skip: "theirs" }, AGENT]), "theirs has started");
  refused(() => run(r, l, [{ skip: "mine" }, AGENT]), "mine has started");
  assert.deepEqual(itemAt(resolve(r, l), "theirs").with, ask.with, "a Wait for the user names the document the user reads");
});

test("an agent takes back a Wait on a document it added itself while it waits, never one it didn't add", () => {
  const l = lib(shipped());
  const ask = { kind: "wait", text: "Approve the engine", with: { for: "document", document: "engine" } };
  let r = make("fix", l);
  r = run(r, l, [{ add: { ...ask, id: "mine" }, after: null }, AGENT], { add: { ...ask, id: "theirs" }, after: "mine" }, { begin: "mine" });
  const back = run(r, l, [{ skip: "mine", why: "a stale ask" }, AGENT]);
  assert.deepEqual([back.states.mine.state, back.states.mine.why], ["skipped", "a stale ask"]);
  r = run(r, l, { close: "mine" }, { begin: "theirs" });
  refused(() => run(r, l, [{ skip: "theirs" }, AGENT]), "theirs has started");
});

test("an agent takes back a running Wait on a document inside a Goal it added itself, never one in a Goal the user added, nor a Wait for the user there", () => {
  const l = lib({ doc: { items: [{ id: "ok", kind: "wait", text: "Approve the engine.", with: { for: "document", document: "engine" } }] }, ask: { items: [{ id: "ok", kind: "wait", text: "Confirm.", with: { for: "user" } }] } });
  const begun = (name, by) => run(adding(null, name, { at: AT, by, lib: l }), l, { begin: `${name}/ok` });
  const back = run(begun("doc", AGENT), l, [{ skip: "doc/ok", why: "no longer needed" }, AGENT]);
  assert.deepEqual([back.states["doc/ok"].state, back.states["doc/ok"].why], ["skipped", "no longer needed"]);
  refused(() => run(begun("doc", null), l, [{ skip: "doc/ok" }, AGENT]), "doc/ok has started");
  refused(() => run(begun("doc", AGENT), l, [{ skip: "doc/ok" }, "other@t1"]), "doc/ok has started");
  refused(() => run(begun("ask", AGENT), l, [{ skip: "ask/ok" }, AGENT]), "ask/ok has started");
});

test("the slot's agent shapes its Runbooks as the user does: adds Steps, and edits, skips, removes and moves any not started", () => {
  const l = lib(shipped());
  let r = make("fix", l);
  assert.equal(run(r, l, [{ skip: "approve" }, AGENT]).states.approve.state, "skipped");
  assert.equal(itemAt(resolve(run(r, l, [{ edit: "build", step: { text: "x" } }, AGENT]), l), "build").text, "x");
  r = run(r, l, [{ add: { kind: "work", text: "Write the migration." }, after: "build" }, AGENT]);
  const added = itemAt(resolve(r, l), "s1");
  assert.deepEqual([added.text, added.by], ["Write the migration.", AGENT]);
  assert.deepEqual(ids(resolve(r, l).items).slice(2, 4), ["build", "s1"]);
  r = run(r, l, [{ edit: "s1", step: { text: "Write both migrations." } }, AGENT]);
  assert.equal(itemAt(resolve(r, l), "s1").text, "Write both migrations.");
  r = run(r, l, [{ remove: "s1" }, AGENT], { remove: "approve" }, { skip: "land" });
  assert.deepEqual(ids(resolve(r, l).items), ["read", "plan", "build", "checks", "land"]);
  assert.equal(r.states.land.state, "skipped");
  refused(() => run(r, l, [{ add: { kind: "work", text: "x" }, after: "nope" }, AGENT]), "There's no nope");
  refused(() => run(r, l, { add: { id: "build", kind: "work", text: "x" }, after: "read" }), "There's already a build");
  refused(() => run(r, l, { add: { kind: "dance", text: "x" } }), "kind is one of");
  r = run(r, l, { begin: "read" });
  refused(() => run(r, l, { remove: "read" }), "read has started");
});

test("an agent closes only its running Work Step, once", () => {
  const l = lib(shipped());
  let r = make("fix", l);
  refused(() => run(r, l, [{ close: "read" }, AGENT]), "only its running Work Step");
  refused(() => run(r, l, [{ begin: "read" }, AGENT]), "Only the user can begin");
  r = run(r, l, { begin: "read" }, [{ close: "read" }, AGENT]);
  refused(() => run(r, l, { close: "read" }), "finished already");
});

test("a failed Step gets a Work Step put before it naming why, then runs again after it", () => {
  const l = lib(shipped());
  let r = run(make("fix", l), l, ...["read", "plan/write", "plan/ok", "build"].flatMap((s) => [{ begin: s }, { close: s }]), { begin: "checks/lint/run" });
  refused(() => run(r, l, [{ fail: "checks/lint/run", why: "x" }, AGENT]), "Only the user can fail");
  r = run(r, l, { fail: "checks/lint/run", why: "3 lint errors" });
  const tree = resolve(r, l);
  assert.deepEqual(ids(itemAt(tree, "checks/lint").items), ["checks/lint/fix-1", "checks/lint/run"]);
  assert.match(itemAt(tree, "checks/lint/fix-1").text, /checks\/lint\/run failed: 3 lint errors/);
  assert.deepEqual(ids(due(tree)), ["checks/types/run", "checks/lint/fix-1"]);
  assert.deepEqual(r.states["checks/lint/run"].failed, [{ at: AT, why: "3 lint errors" }]);
  r = run(r, l, { begin: "checks/lint/fix-1" }, { close: "checks/lint/fix-1" });
  assert.ok(ids(due(resolve(r, l))).includes("checks/lint/run"), "it runs again");
});

test("an edit's {original} is the text of the task it overrides, in a clone and in a slot", () => {
  const clone = { fix: { from: "fix", overrides: [{ edit: "read", step: { kind: "work", text: "{original} Then say what's missing." } }] } };
  const l = lib({}, clone, shipped());
  let r = adding(null, "fix", { at: AT, lib: l });
  assert.equal(itemAt(resolve(r, l), "fix/read").text, "Read the issue. Then say what's missing.");
  r = run(r, l, { edit: "fix/read", step: { text: "First: {original}" } });
  assert.equal(itemAt(resolve(r, l), "fix/read").text, "First: Read the issue. Then say what's missing.");
});

test("a task's text and with name the slot's facts, given as it's resolved; an Option of the same name wins", () => {
  const l = lib({ go: { items: [{ id: "go", kind: "script", text: "In {repo} on {branch}, {who}.", options: { who: { choices: ["me"] } }, with: { script: "x", args: ["{branch}", "{who}"] } }] } });
  const tree = resolve(adding(null, "go", { at: AT, lib: l }), l, { facts: { repo: "demo", branch: "b1", who: "them" } });
  assert.equal(itemAt(tree, "go/go").text, "In demo on b1, me.");
  assert.deepEqual(itemAt(tree, "go/go").with.args, ["b1", "me"]);
});

test("a Runbook added to a slot is copied there: editing or removing the Runbook changes nothing in the slot; Re-apply copies it again into the unstarted tasks, a slot's edit to a task now gone set aside", () => {
  const templates = shipped();
  const l = () => lib(templates);
  let r = adding(null, "fix", { at: AT, lib: l() });
  r = run(r, l(), { begin: "fix/read" }, { close: "fix/read" }, { edit: "fix/land", step: { text: "Land it carefully." } });
  templates.fix.items[2] = { ...templates.fix.items[2], text: "Build it well; run {tests} tests." };
  templates["plan-page"].items[0] = { id: "write", kind: "work", text: "Write it better." };
  let tree = resolve(r, l());
  assert.equal(itemAt(tree, "fix/build").text, "Build it; run changed tests.", "the slot's copy, not the edit");
  assert.equal(itemAt(tree, "fix/plan/write").text, "Write the plan page.", "an included Runbook copied too");
  assert.equal(itemAt(tree, "fix/land").text, "Land it carefully.");
  assert.equal(itemAt(tree, "fix/read").state, "done");
  delete templates.lint;
  assert.equal(itemAt(resolve(r, l()), "fix/checks/lint/run").text, "Lint.", "a Runbook gone from the library is still the slot's");
  templates.lint = shipped().lint;
  templates.fix.items.splice(5, 1);
  r = run(r, l(), { reapply: "fix" });
  tree = resolve(r, l());
  assert.equal(itemAt(tree, "fix/build").text, "Build it well; run changed tests.", "Re-apply copies the Runbook as it is now");
  assert.equal(itemAt(tree, "fix/plan/write").text, "Write it better.", "and what it includes");
  assert.equal(itemAt(tree, "fix/read").state, "done", "progress kept");
  assert.equal(itemAt(tree, "fix/land"), null);
});

test("a Goal: a Runbook added with a goal is named for it; the user or the slot's agent removes a Goal, started or not, its progress going with it, so one added after under its name starts afresh", () => {
  const l = lib({}, {}, shipped());
  let r = adding(null, "plan-page", { at: AT, lib: l, goal: "Add the login form" });
  r = adding(r, "lint", { at: AT, lib: l });
  assert.deepEqual(resolve(r, l).items.map((x) => [x.address, x.goal ?? null]), [["plan-page", "Add the login form"], ["lint", null]]);
  r = run(r, l, { edit: "plan-page/ok", step: { text: "Wait twice." } }, { begin: "plan-page/write" });
  assert.deepEqual(ids(resolve(run(r, l, [{ remove: "plan-page" }, AGENT]), l).items), ["lint"], "the slot's agent too");
  r = run(r, l, { remove: "plan-page" });
  assert.deepEqual(ids(resolve(r, l).items), ["lint"]);
  assert.ok(!Object.keys(r.states).some((a) => a.startsWith("plan-page")), "its progress gone with it");
  r = adding(r, "plan-page", { at: AT, lib: l });
  assert.equal(itemAt(resolve(r, l), "plan-page/write").state, undefined, "a new one by its name starts afresh");
  assert.equal(itemAt(resolve(r, l), "plan-page/ok").text, "Wait for approval.", "without the old one's edits");
});

test("a Template including or inheriting itself is refused", () => {
  const loop = lib({ a: { items: [{ id: "b", include: ["b"] }] }, b: { items: [{ id: "a", include: ["a"] }] } });
  refused(() => resolve(make("a", loop), loop), "includes itself");
  const inherit = lib({ a: { from: "b" }, b: { from: "a" } });
  refused(() => resolve(make("a", inherit), inherit), "inherits from itself");
});

test("a change never touches the Runbook or Templates it's given", () => {
  const l = lib(freeze(shipped()));
  const r = freeze(make("fix", l));
  const after = run(r, l, { begin: "read" }, { close: "read" }, { add: { kind: "work", text: "More." }, after: "build" }, { choose: "build", option: "tests", value: "all" });
  assert.equal(after.states.read.state, "done");
  assert.deepEqual(r.states, {});
});

test("a slot's Runbook holds the Runbooks added to it, each a Section named for it after the last, and tasks added by hand, run in order", () => {
  const l = lib({}, {}, shipped());
  const add = (r, name, by = null) => adding(r, name, { at: AT, by, lib: l });
  let r = add(add(add(null, "lint"), "plan-page"), "lint", AGENT);
  r = run(r, l, { add: { kind: "work", text: "Tell the docs slot." }, after: "lint-2" });
  const tree = resolve(r, l);
  assert.deepEqual(ids(tree.items), ["lint", "plan-page", "lint-2", "s1"], "each after the last; the same Runbook twice gets its own name");
  assert.deepEqual(tree.items.map((x) => x.template ?? x.text), ["lint", "plan-page", "lint", "Tell the docs slot."]);
  assert.equal(itemAt(tree, "plan-page/write").text, "Write the plan page.");
  assert.ok(tree.items[3].added, "a task added here says so");
  assert.ok(!itemAt(tree, "plan-page/write").added, "a Runbook's own task doesn't");
  assert.deepEqual(ids(due(tree)), ["lint/run"]);
  assert.equal(r.held, false);
  assert.equal(add(null, "fix").held, false);
  const held = lib({}, yours(), shipped());
  assert.equal(adding(null, "fix", { at: AT, lib: held }).held, true, "a slot's first Runbook holds it when that Runbook says so");
  refused(() => add(null, "nope"), "There's no Runbook nope.");
  const finished = run(add(null, "no-plan"), l);
  assert.ok(next(resolve(finished, l)).done);
  assert.deepEqual(ids(resolve(add(finished, "lint"), l).items), ["no-plan", "lint"], "one added after the rest are done runs next");
});

test("Re-apply puts a Runbook in the slot back as it is now: the slot's changes to its unfinished tasks dropped, those to finished ones kept; by the slot's agent, the user's kept", () => {
  const l = lib({}, {}, shipped());
  let r = adding(null, "plan-page", { at: AT, lib: l });
  r = run(r, l,
    { edit: "plan-page/write", step: { text: "Write it twice." } },
    { begin: "plan-page/write" }, { close: "plan-page/write" },
    { edit: "plan-page/ok", step: { text: "Wait twice." } },
    { add: { kind: "work", text: "Tell the lead." }, after: "plan-page/ok" });
  assert.deepEqual(resolve(r, l).items[0].items.map((x) => x.text), ["Write it twice.", "Wait twice.", "Tell the lead."]);
  assert.deepEqual(resolve(run(r, l, [{ reapply: "plan-page" }, AGENT]), l).items[0].items.map((x) => x.text), ["Write it twice.", "Wait twice.", "Tell the lead."], "its agent's keeps what the user made");
  refused(() => run(r, l, { reapply: "plan-page/ok" }), "plan-page/ok isn't a Runbook in this slot.");
  const back = run(r, l, { reapply: "plan-page" });
  assert.deepEqual(resolve(back, l).items[0].items.map((x) => [x.text, x.state ?? null]), [["Write it twice.", "done"], ["Wait for approval.", null]]);
});

test("a Runbook added next goes ahead of the slot's unfinished tasks, after what's finished, and its tasks come first", () => {
  const l = lib({}, {}, shipped());
  const add = (r, name, opts = {}) => adding(r, name, { at: AT, lib: l, ...opts });
  let r = add(add(null, "plan-page"), "lint");
  r = run(r, l, { begin: "plan-page/write" }, { close: "plan-page/write" });
  r = add(r, "types", { next: true });
  const tree = resolve(r, l);
  assert.deepEqual(ids(tree.items), ["types", "plan-page", "lint"], "ahead of plan-page, begun but unfinished...");
  assert.deepEqual(ids(due(tree)), ["types/run"], "so types runs before what was begun goes on");
  r = add(add(null, "plan-page"), "lint");
  r = run(r, l, { begin: "plan-page/write" }, { close: "plan-page/write" }, { close: "plan-page/ok" });
  r = add(r, "types", { next: true });
  assert.deepEqual(ids(resolve(r, l).items), ["plan-page", "types", "lint"], "...and after plan-page once it's finished");
  assert.deepEqual(ids(due(resolve(r, l))), ["types/run"]);
  assert.deepEqual(ids(resolve(add(null, "types", { next: true }), l).items), ["types"], "with none, it's the first");
});

test("a task names an earlier task's result, note or Option by its address from where it stands, outward: {id.result}, {id.note}, {id.option}; one not finished stays as written", () => {
  const l = lib({ go: { items: [
    { id: "ask", kind: "work", text: "Ask." },
    { id: "pick", kind: "work", text: "Pick.", options: { size: { choices: ["small", "big"] } } },
    { id: "inner", include: ["inner"] },
    { id: "use", kind: "script", text: "Use {ask.result} ({ask.note}), {pick.size}, {inner/deep.result}, {later.result}.", with: { script: "s", args: ["{ask.result}", "{pick.size}"] } },
    { id: "later", kind: "work", text: "Later." },
  ] }, inner: { items: [{ id: "deep", kind: "work", text: "Deep: {ask.result}, {deep.note}, {nope.result}." }] } });
  let r = adding(make(null, l), "go", { at: AT, lib: l });
  r = run(r, l, { begin: "go/ask" }, { close: "go/ask", note: "Asked.", result: "42" }, { choose: "go/pick", option: "size", value: "big" });
  let tree = resolve(r, l);
  assert.equal(itemAt(tree, "go/inner/deep").text, "Deep: 42, {deep.note}, {nope.result}.", "outward from its Section; its own unfinished stays");
  r = run(r, l, { close: "go/pick" }, { begin: "go/inner/deep" }, { close: "go/inner/deep", result: "deeper" });
  tree = resolve(r, l);
  const use = itemAt(tree, "go/use");
  assert.equal(use.text, "Use 42 (Asked.), big, deeper, {later.result}.");
  assert.deepEqual(use.with.args, ["42", "big"]);
  assert.equal(r.states["go/ask"].result, "42");
  refused(() => run(r, l, { close: "go/use", result: 7 }), "A result is text.");
});

test("an item's if decides whether it runs: {name}=value or {name}!=value, filled as its text is; false skips it by itself, and one its values don't decide yet waits", () => {
  const l = lib({ go: { items: [
    { id: "ask", kind: "work", text: "Ask." },
    { id: "gate", kind: "wait", text: "Wait for you.", with: { for: "user" }, if: "{leash}=gated" },
    { id: "free", kind: "work", text: "Free.", if: "{leash}!=gated" },
    { id: "then", kind: "work", text: "Then.", if: "{ask.result}=yes" },
    { id: "end", kind: "work", text: "End." },
  ] } });
  const r = adding(make(null, l), "go", { at: AT, lib: l });
  const free = resolve(r, l, { facts: { leash: "free" } });
  assert.deepEqual(["gate", "free"].map((id) => itemAt(free, `go/${id}`).state ?? null), ["skipped", null]);
  assert.equal(itemAt(free, "go/gate").why, "its if, {leash}=gated, is false");
  const gated = resolve(r, l, { facts: { leash: "gated" } });
  assert.deepEqual(["gate", "free"].map((id) => itemAt(gated, `go/${id}`).state ?? null), [null, "skipped"]);
  const done = run(r, l, { begin: "go/ask" }, { close: "go/ask", result: "no" });
  assert.equal(itemAt(resolve(done, l, { facts: { leash: "free" } }), "go/then").state, "skipped", "decided by an earlier result");
  assert.deepEqual(ids(next(resolve(r, l, { facts: { leash: "free" } })).ready), ["go/ask"]);
  const asFree = (rb, ...cs) => cs.reduce((x, c) => change(x, c, { at: AT, lib: l, facts: { leash: "free" } }), rb);
  const waiting = asFree(r, { begin: "go/ask" }, { close: "go/ask" }, { begin: "go/free" }, { close: "go/free" });
  assert.deepEqual(ids(next(resolve(waiting, l, { facts: { leash: "free" } })).ready), [], "{ask.result} not known: it waits");
  assert.deepEqual(ids(due(resolve(run(r, l, { begin: "go/ask" }, { close: "go/ask", result: "yes" }), l, { facts: { leash: "free" } }))), ["go/free"]);
});

test("a Step's with is checked against its kind's form as it's saved, the refusal naming the right form; references pass, and nothing is checked unless strict", () => {
  const one = (x) => ({ items: [{ id: "s", text: "Do it.", ...x }] });
  const refused = (x, form) => assert.throws(() => checkTemplate("r", one(x), { strict: true }), (e) => e.refused && form.test(e.message), JSON.stringify(x));
  refused({ kind: "script", with: { name: "publish" } }, /Script Step's with is \{ script: "repo\/name"/);
  refused({ kind: "script", with: { script: "publish", args: "x y" } }, /args\?: \[/);
  refused({ kind: "action", with: { summary: "x" } }, /Action Step's with is \{ action: a bus type/);
  refused({ kind: "wait", with: { for: "document" } }, /\{ for: "document", document/);
  refused({ kind: "wait", with: { for: "step", slot: "a@b" } }, /\{ for: "step", slot, step \}/);
  refused({ kind: "wait", with: { for: "nobody" } }, /Wait Step's with is/);
  refused({ kind: "wait", with: { for: "plan" } }, /Wait Step's with is/);
  for (const x of [
    { kind: "script", with: { script: "demo/publish", args: ["a", 1] } },
    { kind: "script", with: { script: "{which}" } },
    { kind: "action", with: { action: "land", summary: "{summary.result}" } },
    { kind: "wait" },
    { kind: "wait", with: { for: "user" } },
    { kind: "wait", with: { for: "document", document: "{write.result}", title: "Plan" } },
    { kind: "wait", with: { for: "step", slot: "demo@t2", step: "build" } },
    { kind: "work" },
  ]) checkTemplate("r", one(x), { strict: true });
  checkTemplate("r", one({ kind: "script", with: { name: "publish" } }));
  assert.throws(() => checkTemplate("r", { from: "change", overrides: [{ add: { id: "p", kind: "script", text: "Publish.", with: { name: "publish" } }, after: "go" }] }, { strict: true }), /Script Step's with is/);
  for (const [name, t] of Object.entries(SHIPPED)) checkTemplate(name, t, { strict: true });
});

test("a slot's added or edited Step is checked as strictly as a Runbook's", () => {
  const lib = library({});
  const add = (strict) => change({ template: null, held: false, sections: {}, states: {}, next: 1 }, { add: { kind: "script", text: "Publish.", with: { name: "publish" } } }, { at: 1, lib, strict });
  assert.throws(() => add(true), /Script Step's with is/);
  assert.doesNotThrow(() => add(false));
});

test("stepForm says each kind's with and the facts a Step names", () => {
  for (const s of ['{ script: "repo/name"', "{ action: a bus type", '{ for: "step", slot, step }', "{issue_title}", "{id.result}", "replace"]) assert.ok(stepForm().includes(s), s);
});

test("one Work Step runs at a time wherever Steps sit: an add with no after goes after the rest, one put ahead of a running Step waits, and Steps already running are handed out in turn", () => {
  const l = lib({});
  const empty = { template: null, held: false, sections: {}, states: {}, next: 1 };
  const begun = (r) => due(resolve(r, l)).reduce((r, d) => change(r, { begin: d.address }, { at: AT, lib: l }), r);
  const add = (r, text, extra = {}) => begun(change(r, { add: { kind: "work", text }, ...extra }, { at: AT, by: AGENT, lib: l }));
  const states = (r) => resolve(r, l).items.map((x) => `${x.address}:${x.state ?? "-"}`);

  const three = ["First.", "Second.", "Third."].reduce((r, text) => add(r, text), empty);
  assert.deepEqual(states(three), ["s1:running", "s2:-", "s3:-"], "after the rest, and only the first runs");
  const ahead = add(three, "Ahead.", { after: null });
  assert.deepEqual(states(ahead).slice(0, 2), ["s4:-", "s1:running"]);
  assert.deepEqual(ids(due(resolve(ahead, l))), [], "a Step put ahead of the running one isn't due while it runs");
  const moved = begun(run(three, l, [{ move: "s3", after: null }, AGENT]));
  assert.deepEqual(ids(due(resolve(moved, l))), [], "nor one moved ahead of it");

  // A Runbook the bug left with several Work Steps running: each is the current one in turn, closed as any other.
  const stuck = { ...empty, next: 4, sections: { "": [1, 2, 3].map((n) => ({ add: { id: `s${n}`, kind: "work", text: `${n}.` }, after: n > 1 ? `s${n - 1}` : null })) }, states: Object.fromEntries([1, 2, 3].map((n) => [`s${n}`, { state: "running", at: AT }])) };
  assert.deepEqual(ids(next(resolve(stuck, l)).running), ["s1", "s2", "s3"]);
  const closed = run(stuck, l, [{ close: "s1" }, AGENT]);
  assert.deepEqual(ids(next(resolve(closed, l)).running), ["s2", "s3"], "the next running one is the agent's");
});

// Goals in one slot, each waiting on the user in its own way.
const goals = () => ({
  planned: { items: [{ id: "write", kind: "work", text: "Write." }, { id: "ok", kind: "wait", text: "Wait.", with: { for: "document", document: "d" } }, { id: "build", kind: "work", text: "Build." }] },
  ship: { items: [{ id: "summary", kind: "work", text: "Say." }, { id: "approve", kind: "wait", text: "Land?", with: { for: "user" } }, { id: "tag", kind: "script", text: "Tag.", with: { script: "tag" } }, { id: "go", kind: "action", text: "Land.", with: { action: "land" } }] },
  asks: { items: [{ id: "q", kind: "wait", text: "Which?", with: { for: "user" } }, { id: "act", kind: "work", text: "Act." }] },
  script: { items: [{ id: "run", kind: "script", text: "Run.", with: { script: "s" } }, { id: "read", kind: "work", text: "Read." }] },
});
const goalsOf = (l, ...names) => names.reduce((r, name) => adding(r, name, { at: AT, lib: l }), null);
const dueIn = (r, l) => ids(due(resolve(r, l)));

test("a Wait holds only its own Goal: the next Goal's Step is due while it waits, nothing after the Wait in its Goal starts early, and that goes on, one Work Step at a time, once it's over", () => {
  const l = lib(goals());
  let r = run(goalsOf(l, "planned", "planned", "asks"), l, { begin: "planned/write" }, { close: "planned/write" });
  assert.deepEqual(dueIn(r, l), ["planned/ok"], "nothing later before the Wait itself has begun");
  r = run(r, l, { begin: "planned/ok" });
  assert.deepEqual(dueIn(r, l), ["planned-2/write"]);
  r = run(r, l, { begin: "planned-2/write" });
  assert.deepEqual(dueIn(r, l), []);
  const approved = run(r, l, { close: "planned/ok" });
  assert.deepEqual(dueIn(approved, l), [], "the first goes on only once the agent's Step is closed");
  assert.deepEqual(dueIn(run(approved, l, { close: "planned-2/write" }), l), ["planned/build"]);
  r = run(r, l, { close: "planned-2/write" }, { begin: "planned-2/ok" });
  assert.deepEqual(dueIn(r, l), ["asks/q"], "past every waiting Goal");
  r = run(r, l, { begin: "asks/q" });
  assert.deepEqual(dueIn(r, l), []);
  assert.equal(next(resolve(r, l)).done, false, "waiting everywhere is never done");
});

test("a script waiting for the user's review holds only its own Goal; one running holds the slot, as does a Wait in no Goal", () => {
  const l = lib(goals());
  let r = run(goalsOf(l, "script", "planned"), l, { begin: "script/run" });
  assert.deepEqual(dueIn(r, l), [], "running");
  assert.deepEqual(dueIn(run(r, l, { waiting: "script/run", on: "review" }), l), ["planned/write"]);
  assert.deepEqual(dueIn(run(r, l, { waiting: "script/run", on: { landing: true } }), l), [], "a wait that isn't on the user");
  r = run({ template: null, held: false, sections: {}, states: {}, next: 1 }, l, { add: { kind: "wait", text: "Go ahead?", with: { for: "user" } } }, { begin: "s1" });
  assert.deepEqual(dueIn(adding(r, "planned", { at: AT, lib: l }), l), []);
});

test("a Wait right before a landing holds the slot until that has landed: no later Goal starts, and an earlier one whose Wait is over goes on only after it, a failed landing's fix first", () => {
  const l = lib(goals());
  let r = run(goalsOf(l, "planned", "ship", "asks"), l, { begin: "planned/write" }, { close: "planned/write" }, { begin: "planned/ok" }, { begin: "ship/summary" }, { close: "ship/summary" }, { begin: "ship/approve" });
  assert.deepEqual(dueIn(r, l), [], "asks waits: its commits would go in with what the user approves");
  r = run(r, l, { close: "planned/ok" });
  assert.deepEqual(dueIn(r, l), [], "as does the first Goal, its plan approved meanwhile");
  assert.throws(() => change(r, { begin: "planned/build" }, { at: AT, lib: l, strict: true }), /planned\/build isn't due/);
  r = run(r, l, { close: "ship/approve" }, { begin: "ship/tag" }, { close: "ship/tag" }, { begin: "ship/go" });
  assert.deepEqual(dueIn(r, l), [], "nor while it lands");
  assert.deepEqual(dueIn(run(r, l, { fail: "ship/go", why: "a rebase" }), l), ["ship/fix-1"]);
  assert.deepEqual(dueIn(run(r, l, { close: "ship/go" }), l), ["planned/build"]);
});

test("an Event that began a Step before a rule on what's due replays as it was", () => {
  const l = lib(goals());
  const r = run(goalsOf(l, "planned", "ship"), l, { begin: "planned/write" }, { close: "planned/write" }, { begin: "planned/ok" }, { begin: "ship/summary" }, { close: "ship/summary" }, { begin: "ship/approve" }, { close: "planned/ok" }, { begin: "planned/build" });
  assert.equal(r.states["planned/build"].state, "running");
});

test("a Runbook's edit giving no kind keeps the kind the Step had, so it's still the agent's to close; it's the whole Step otherwise, an if, an Option or a with it leaves out taken off", () => {
  const base = { planned: { items: [
    { id: "write", kind: "work", text: "Write.", if: "{leash}=gated", options: { size: { choices: ["small", "big"] } } },
    { id: "ok", kind: "wait", text: "Wait.", with: { for: "document", document: "d" }, if: "{leash}=gated" },
    { id: "more", include: ["lint"] },
  ] }, lint: shipped().lint };
  const edited = (...overrides) => {
    const l = lib({ planned: { from: "planned", overrides } }, base);
    return [l, goalsOf(l, "planned")];
  };
  const kept = ([, r]) => r.copies.planned.items;
  const [l, r] = edited({ edit: "write", step: { text: "First: {original}" } });
  assert.deepEqual(kept([l, r])[0], { id: "write", kind: "work", text: "First: Write." }, "only its kind kept");
  assert.equal(run(r, l, { begin: "planned/write" }, [{ close: "planned/write" }, AGENT]).states["planned/write"].state, "done");
  assert.deepEqual(kept(edited({ edit: "ok", step: { kind: "work", text: "Read it." } }))[1], { id: "ok", kind: "work", text: "Read it." }, "a Wait made work keeps none of its with");
  assert.deepEqual(kept(edited({ edit: "write", step: { kind: "work", text: "Write." } }))[0], { id: "write", kind: "work", text: "Write." }, "its if and Options off");
  assert.deepEqual(kept(edited({ edit: "more", step: { include: ["lint"], goal: "Lint" } }))[2], { id: "more", include: ["lint"], goal: "Lint" }, "an Include has no kind to keep");
});

test("a slot holding a copy with a Step of no kind, begun and no one's to do, gets out by re-applying its Runbook or giving the Step its kind", () => {
  const l = lib(goals());
  const stuck = run(goalsOf(l, "planned"), l, { begin: "planned/write" });
  stuck.copies.planned.items[0] = { id: "write", text: "Write." };
  refused(() => run(stuck, l, [{ close: "planned/write" }, AGENT]), "An agent closes only its running Work Step");
  for (const out of [{ reapply: "planned" }, { edit: "planned/write", step: { kind: "work" } }]) {
    const r = run(stuck, l, [out, AGENT]);
    assert.equal(itemAt(resolve(r, l), "planned/write").state, "running");
    assert.equal(run(r, l, [{ close: "planned/write" }, AGENT]).states["planned/write"].state, "done");
  }
});
