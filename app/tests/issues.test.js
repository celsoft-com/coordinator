// Issues on a hub: work across repos taken on by a group, each repo's slot in it with its status, held once one
// starts, closed when every slot lands for it (through the real landing code), or by hand.
import { test } from "node:test";
import { createServer } from "node:net";
import { chmodSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { scratch, makeHub, makeRepo, startSlot, coord, json, node, sh, env, MOD, freePort } from "./helpers.js";

const land = (home, cwd, more = false) =>
  node(home, `const { Landings } = await import(mod + "/hub/land.js"); console.log(JSON.stringify(new Landings({ landings: {}, save() {} }, { hc: () => "", tell: () => {}, addressOf: () => null }).land({ cwd: ${JSON.stringify(cwd)}, more: ${more} })));`);

test("a machine that isn't a hub refuses issues", (t) => {
  const home = scratch(t);
  const r = coord(home, ["issue", "ls"]);
  assert.equal(r.code, 6);
  assert.match(r.err, /isn't a hub/);
});

test("an issue is one repo's: made in each repo named, owned by the slot working on it, closed when it lands", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  makeRepo(home, "other");
  assert.equal(json(home, ["issue", "new", "t1", "Two repos", "--repos", "demo,other"]).id, "demo#t1");
  assert.deepEqual(json(home, ["issue", "ls"]).map((i) => i.id).sort(), ["demo#t1", "other#t1"], "one in each repo's own list");
  assert.match(coord(home, ["issue", "t1"]).err, /2 repos have an issue t1 \(demo#t1, other#t1\): name one as repo#t1/);
  let i = json(home, ["issue", "demo#t1"]);
  assert.deepEqual([i.state, i.owner, i.slots], ["open", null, []], "no slot has worked on it");
  const demo = startSlot(home, "demo", "t1");
  i = json(home, ["issue", "t1"], demo);
  assert.deepEqual([i.id, i.state, i.owner, i.slots.map((s) => [s.slot, s.status])], ["demo#t1", "held", "demo@t1", [["demo@t1", "stopped"]]], "a bare name, the slot's own repo's");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const first = land(home, demo);
  assert.match(first.issue, /demo#t1 is closed: demo@t1 landed it/);
  i = json(home, ["issue", "demo#t1"]);
  assert.deepEqual([i.state, i.closed.how, i.slots[0].status, i.slots[0].landed.note], ["closed", "landed", "landed", first.commit]);
  assert.equal(json(home, ["issue", "other#t1"]).state, "open", "the other repo's is its own");
  assert.match(coord(home, ["issue", "edit", "other#t1", "--repos", "demo"]).err, /other#t1 is other's issue/);
  assert.deepEqual(json(home, ["issue", "ls"]).map((i) => i.id), ["other#t1"]);
  assert.equal(json(home, ["issue", "ls", "--all"]).length, 2);
});

test("a slot owns its issue while it's on a machine; gone, it leaves the issue for another slot, which carries its history on", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "t2", "Handed on", "--repos", "demo"]);
  startSlot(home, "demo", "t2");
  json(home, ["issue", "comment", "demo#t2", "where it stands"]);
  startSlot(home, "demo", "next");
  const take = () => node(home, `const issues = await import(mod + "/worker/issues.js");
    try { console.log(JSON.stringify(issues.workOn("demo@next", "t2"))); } catch (e) { console.log(JSON.stringify(e.message)); }`);
  assert.match(take(), /demo@t2 works on demo#t2 now; it's one slot's at a time/);
  node(home, `const { writeSlot } = await import(mod + "/worker/records.js"); writeSlot("demo@t2", { machine: null }); console.log("{}");`);
  assert.equal(json(home, ["issue", "demo#t2"]).state, "open", "its slot gone: unowned");
  assert.equal(take(), "demo#t2");
  const i = json(home, ["issue", "demo#t2"]);
  assert.deepEqual([i.state, i.owner, i.comments.map((c) => c.text)], ["held", "demo@next", ["where it stands"]]);
  assert.match(node(home, `const issues = await import(mod + "/worker/issues.js");
    try { issues.workOn("other@x", "demo#t2"); } catch (e) { console.log(JSON.stringify(e.message)); }`), /isn't a slot|demo's issue/);
});

test("a piece of the work (--more) doesn't count as the slot landing", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "t2", "One repo", "--repos", "demo"]);
  const demo = startSlot(home, "demo", "t2");
  sh(home, "git commit -q --allow-empty -m piece", demo);
  assert.equal(land(home, demo, true).issue, null);
  assert.equal(json(home, ["issue", "demo#t2"]).slots[0].status, "stopped", "not landed: started, with no agent running here");
});

test("an issue closes and reopens by hand", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "t3", "By hand", "--repos", "demo"]);
  assert.equal(json(home, ["issue", "close", "t3", "--note", "not needed"]).closed.note, "not needed");
  assert.equal(json(home, ["issue", "reopen", "t3"]).state, "open");
});

test("refusals name what's wrong", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "t4", "Once", "--repos", "demo"]);
  assert.match(coord(home, ["issue", "new", "t4", "Twice", "--repos", "demo"]).err, /already/);
  assert.match(coord(home, ["issue", "new", "Bad_Slug", "x", "--repos", "demo"]).err, /lowercase letters, digits and single dashes/);
  assert.match(coord(home, ["issue", "new", "t5", "", "--repos", "demo"]).err, /Give it a title/);
  assert.match(coord(home, ["issue", "new", "t5", "x", "--repos", "demo", "--type", "epic"]).err, /A type is bug, feature, task, chore/);
  assert.match(coord(home, ["issue", "nope"]).err, /No issue nope/);
});

test("inside a slot's worktree, coord issue shows the issue it works on", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "t6", "Mine", "--repos", "demo"]);
  const demo = startSlot(home, "demo", "t6");
  assert.match(coord(home, ["issue"], demo).out, /^demo#t6: Mine, held/);
});

test("a new issue's name, a group's name and a title follow one rule, worded the same for the dialog and coord", async () => {
  const { slugError, groupError, titleError } = await import(MOD + "/shared/shared.js");
  for (const check of [slugError, groupError]) {
    for (const ok of ["fix-login", "t1", "a", "issue-42-hub-headers"]) assert.equal(check(ok), null, ok);
    for (const bad of ["", "Fix-login", "fix--login", "-fix", "fix-", "fix_login", "fix.login", "x".repeat(61)]) assert.ok(check(bad), bad);
  }
  assert.equal(titleError("Make hub headers stand out"), null);
  assert.ok(titleError(" "));
  assert.ok(titleError("two\nlines"));
  assert.ok(titleError("x".repeat(121)));
});

test("an issue keeps its type", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  assert.equal(json(home, ["issue", "new", "t7", "Typed", "--repos", "demo", "--type", "bug"]).type, "bug");
  assert.equal(json(home, ["issue", "edit", "t7", "--type", "chore"]).type, "chore");
});

// A stand-in claude on PATH answering each call with the next line of answers.json, its last argument (the prompt)
// kept in prompt-<n>.
function fakeClaude(home, answers) {
  const bin = `${home}/bin`;
  sh(home, `mkdir -p "${bin}"`);
  writeFileSync(`${home}/answers.json`, answers.map((a) => JSON.stringify({ structured_output: a })).join("\n") + "\n");
  writeFileSync(`${bin}/claude`, `#!/bin/sh\nn=$(cat "${home}/calls" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${home}/calls"\nfor a; do last="$a"; done; printf %s "$last" > "${home}/prompt-$n"\nsed -n "\${n}p" "${home}/answers.json"\n`);
  chmodSync(`${bin}/claude`, 0o755);
  return bin;
}
const draft = (home, bin, text) => {
  try {
    return { out: JSON.parse(execFileSync("node", [MOD + "/hub/hub-run.js", "issue", "draft", text, "--json"], { env: { ...env(home), PATH: `${bin}:${env(home).PATH}` }, encoding: "utf8" })) };
  } catch (e) {
    return { err: e.stderr };
  }
};

test("Claude drafts a new issue's name, title, body, type and priority, told how an issue is written", (t) => {
  const home = scratch(t);
  makeHub(home);
  const bin = fakeClaude(home, [{ slug: "debug-hello", title: "Debug saying hello", body: "Saying hello is buggy.\nTests: hello says hello.", type: "bug", priority: 2 }]);
  assert.deepEqual(draft(home, bin, "saying hello is buggy").out, { slug: "debug-hello", title: "Debug saying hello", body: "Saying hello is buggy.\nTests: hello says hello.", type: "bug", priority: 2 });
  const prompt = readFileSync(`${home}/prompt-1`, "utf8");
  for (const want of ["bug: something that worked, or should, behaves wrongly.", "chore: upkeep the user doesn't see", "1 Urgent: something is broken or blocking work now.", "2 High: hurts daily use, or blocks other issues.", "3 Medium: wanted, no hurry.", "4 Low: nice to have.", 'then a last line "Tests: "', "The work:\nsaying hello is buggy"])
    assert.ok(prompt.includes(want), want);
});

test("every draft carries a priority and a body: Medium and the description as given when Claude gives none", (t) => {
  const home = scratch(t);
  makeHub(home);
  const bin = fakeClaude(home, [{ slug: "debug-hello", title: "Debug saying hello", type: "bug", priority: 9 }]);
  const d = draft(home, bin, "saying hello is buggy").out;
  assert.deepEqual([d.priority, d.body], [3, "saying hello is buggy"]);
});

test("a taken or badly formed name is asked for again, then numbered", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "debug-hello", "Taken", "--repos", "demo"]);
  coord(home, ["issue", "new", "hello-fix", "Taken too", "--repos", "demo"]);
  const bin = fakeClaude(home, [
    { slug: "debug-hello", title: "x", type: "bug" },
    { slug: "Hello_Fix", title: "x", type: "bug" },
    { slug: "hello-fix", title: "Fix hello", type: "bug" },
  ]);
  assert.equal(draft(home, bin, "hello").out.slug, "hello-fix-2");
});

test("drafting needs something to go on", (t) => {
  const home = scratch(t);
  makeHub(home);
  assert.match(draft(home, fakeClaude(home, []), " ").err, /Say what it's about first/);
});

// A stand-in gh: no PR for a branch until one is created; a PR's state is whatever pr-state holds.
function fakeGh(home) {
  const bin = `${home}/gh-bin`;
  sh(home, `mkdir -p "${bin}"`);
  writeFileSync(`${bin}/gh`, `#!/bin/sh
case "$*" in
  "pr create"*) echo "https://github.com/org/demo/pull/7" ;;
  "pr view https://"*) cat "${home}/pr.json" ;;
  *) exit 1 ;;
esac
`);
  chmodSync(`${bin}/gh`, 0o755);
  return bin;
}

// Landings as the server runs them, its slot's agent at t99 whose terminal is gone (every hc call throws);
// what it tells the slot recorded.
const landings = (home, bin, code) =>
  JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const { Landings } = await import(${JSON.stringify(MOD + "/hub/land.js")});
    const store = { landings: {}, save() {} };
    const calls = [];
    const told = [];
    const l = new Landings(store, { hc: (...a) => { calls.push(a.join(" ")); throw new Error("no running terminal"); }, tell: (slot, text) => told.push(slot + ": " + text), addressOf: () => "t99" });
    ${code}
  `], { env: { ...env(home), PATH: `${bin}:${env(home).PATH}` }, encoding: "utf8" }).trim().split("\n").pop());

test("a merged PR lands its slot and closes its issue even when the agent's terminal is gone", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo", "pr");
  coord(home, ["issue", "new", "t8", "By PR", "--repos", "demo"]);
  const demo = startSlot(home, "demo", "t8");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const bin = fakeGh(home);
  writeFileSync(`${home}/pr.json`, JSON.stringify({ state: "MERGED" }));
  const r = landings(home, bin, `
    const opened = l.land({ cwd: ${JSON.stringify(demo)} });
    l.watch();
    console.log(JSON.stringify({ opened, left: Object.keys(store.landings), calls, told }));`);
  assert.equal(r.opened.url, "https://github.com/org/demo/pull/7");
  assert.deepEqual(r.left, []);
  assert.match(r.told[0], /^demo@t8: https:\/\/github.com\/org\/demo\/pull\/7 merged: demo@t8 has landed/);
  const i = json(home, ["issue", "t8"]);
  assert.equal(i.state, "closed");
  assert.equal(i.slots[0].landed.note, "https://github.com/org/demo/pull/7");
});

test("a push that fails takes the slot's stage off Landing", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t9");
  sh(home, `git commit -q --allow-empty -m work && git remote set-url --push origin "${home}/nowhere.git"`, demo);
  const r = landings(home, fakeGh(home), `
    let error = null;
    try { l.land({ cwd: ${JSON.stringify(demo)} }); } catch (e) { error = e.message; }
    console.log(JSON.stringify({ error, calls }));`);
  assert.match(r.error, /push failed/);
  assert.deepEqual(r.calls.filter((c) => c.startsWith("label")), ["label t99 coord.stage=landing", "label t99 coord.stage="]);
});

test("an edit made while the issue closes never reopens it", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "t10", "Racing", "--repos", "demo"]);
  const r = node(home, `
    const issues = await import(mod + "/worker/issues.js");
    const stale = issues.show("t10");
    issues.close("t10", { how: "landed", note: "abc" });
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const before = hubLog().state().issues.demo.t10.state;
    issues.update("t10", { title: "Renamed" });
    console.log(JSON.stringify({ before, after: issues.show("t10") }));`);
  assert.equal(r.before, "closed");
  assert.equal(r.after.state, "closed");
  assert.equal(r.after.title, "Renamed");
  assert.equal(r.after.closed.how, "landed");
});

test("an open landing PR's reviews, comments, failed checks and conflicts are each told to its slot once", async () => {
  const { feedback } = await import(MOD + "/hub/land.js");
  const l = { url: "https://github.com/o/r/pull/3", base: "main" };
  const pr = {
    reviews: [{ id: "r1", author: { login: "ana" }, state: "CHANGES_REQUESTED", body: "rename it" }, { id: "r2", author: { login: "bo" }, state: "PENDING" }],
    comments: [{ id: "c1", author: { login: "cy" }, body: "nice" }],
    statusCheckRollup: [{ name: "test", conclusion: "FAILURE" }, { name: "lint", conclusion: "SUCCESS" }],
    mergeable: "CONFLICTING",
  };
  const first = feedback(l, pr);
  assert.deepEqual(first.said, [
    "Review on https://github.com/o/r/pull/3 from ana, changes requested: rename it",
    "Comment on https://github.com/o/r/pull/3 from cy: nice",
    "Checks failed on https://github.com/o/r/pull/3: test. Read why with gh run view, fix it, commit, and land again.",
    "https://github.com/o/r/pull/3 has conflicts with main: rebase onto origin/main, check your work again, then land again to update the PR.",
  ]);
  assert.deepEqual(feedback({ ...l, told: first.told }, pr).said, [], "nothing twice");
  const fixed = feedback({ ...l, told: first.told }, { ...pr, statusCheckRollup: [], mergeable: "MERGEABLE" });
  const failsAgain = feedback({ ...l, told: fixed.told }, pr);
  assert.equal(failsAgain.said.length, 2, "a check failing again, and a new conflict, are told again");
  const quiet = { ...pr, statusCheckRollup: [], mergeable: "MERGEABLE" };
  const same = feedback({ ...l, told: first.told }, { ...quiet, comments: [{ id: "c1", author: { login: "cy" }, body: "nice\n" }] });
  assert.deepEqual(same.said, [], "an edit leaving the body as it was is told nothing");
  const edited = feedback({ ...l, told: same.told }, { ...quiet, comments: [{ id: "c1", author: { login: "cy" }, body: "nicer" }] });
  assert.deepEqual(edited.said, ["Comment on https://github.com/o/r/pull/3 from cy, edited: nicer"]);
  assert.deepEqual(feedback({ ...l, told: edited.told }, { ...quiet, comments: [{ id: "c1", author: { login: "cy" }, body: "nicer" }] }).said, [], "the edit told once");
});

test("a landing PR's comment reaches its slot once across watches on the hub's log; an edit that changes it, once as an edit; landing again on the PR tells nothing old", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo", "pr");
  const demo = startSlot(home, "demo", "t12");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const bin = fakeGh(home);
  const comment = (body) => writeFileSync(`${home}/pr.json`, JSON.stringify({ state: "OPEN", reviews: [], statusCheckRollup: [], mergeable: "MERGEABLE", comments: [{ id: "IC_1", author: { login: "github-actions" }, body }] }));
  // Each in a process of its own, as the hub's server starts each watch, on the hub's log and its schema.
  const run = (step) => JSON.parse(execFileSync("node", ["--input-type=module", "-e", `
    const { Landings, logStore } = await import(${JSON.stringify(MOD + "/hub/land.js")});
    const { messages } = await import(${JSON.stringify(MOD + "/hub/messages.js")});
    const { hubLog } = await import(${JSON.stringify(MOD + "/worker/hub-log.js")});
    const mail = messages({ log: hubLog(), agents: () => [], hc: () => "" });
    const l = new Landings(logStore(), { hc: () => "", tell: (slot, message) => mail.send({ from: { name: "coordinator" }, to: slot, message }), addressOf: () => null });
    ${step === "land" ? `l.land({ cwd: ${JSON.stringify(demo)} });` : "l.watch();"}
    console.log(JSON.stringify(hubLog().state().messages.filter((m) => m.to === "demo@t12").map((m) => m.message)));`], { env: { ...env(home), PATH: `${bin}:${env(home).PATH}` }, encoding: "utf8" }).trim().split("\n").pop());
  comment("<!-- platform-preview -->\nPreview: https://pr-7.example.com\n\nCommit 6a58278");
  run("land");
  run("watch");
  run("watch");
  let told = run("watch");
  assert.equal(told.length, 1, "told once over three watches");
  assert.match(told[0], /^Comment on https:\/\/github.com\/org\/demo\/pull\/7 from github-actions: <!-- platform-preview -->/);
  comment("<!-- platform-preview -->\nPreview: https://pr-7.example.com\n\nCommit 6a58278\n");
  assert.equal(run("watch").length, 1, "an edit leaving the body as it was is told nothing");
  comment("<!-- platform-preview -->\nPreview: https://pr-7.example.com\n\nCommit 9b1c2d3");
  run("watch");
  told = run("watch");
  assert.equal(told.length, 2, "the edit told once");
  assert.match(told[1], /^Comment on https:\/\/github.com\/org\/demo\/pull\/7 from github-actions, edited: .*\n\nCommit 9b1c2d3/s);
  sh(home, "git commit -q --allow-empty -m more", demo);
  run("land");
  assert.equal(run("watch").length, 2, "landing again on the same PR tells nothing old");
});

test("a merged PR's slot hears of it even with no agent running: the message is kept for its next one", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo", "pr");
  const demo = startSlot(home, "demo", "t11");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const bin = fakeGh(home);
  writeFileSync(`${home}/pr.json`, JSON.stringify({ state: "MERGED" }));
  const out = execFileSync("node", ["--input-type=module", "-e", `
    const { Landings } = await import(${JSON.stringify(MOD + "/hub/land.js")});
    const { messages } = await import(${JSON.stringify(MOD + "/hub/messages.js")});
    const mail = messages({ log: (await import(${JSON.stringify(MOD + "/worker/hub-log.js")})).hubLog(), agents: () => [], hc: () => "" });
    const l = new Landings({ landings: {}, save() {} }, { hc: () => "", tell: (slot, message) => mail.send({ from: { name: "coordinator" }, to: slot, message }), addressOf: () => null });
    l.land({ cwd: ${JSON.stringify(demo)} });
    l.watch();
    console.log(JSON.stringify(mail.take({ slot: "demo@t11" })));`], { env: { ...env(home), PATH: `${bin}:${env(home).PATH}` }, encoding: "utf8" });
  assert.match(JSON.parse(out), /From coordinator: https:\/\/github.com\/org\/demo\/pull\/7 merged/);
});

test("links: added with a label, one per URL, removed by URL", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "a", "A", "--repos", "demo"]);
  json(home, ["issue", "link", "a", "Ticket", "https://x.example.com/1"]);
  assert.deepEqual(json(home, ["issue", "link", "a", "Ticket again", "https://x.example.com/1"]).links.map((l) => l.label), ["Ticket again"]);
  assert.deepEqual(json(home, ["issue", "link", "a", "-", "https://x.example.com/1", "--remove"]).links, []);
  assert.match(coord(home, ["issue", "link", "a", "Bad", "ftp://x"]).err, /http\(s\) URL/);
});

test("comments are kept in order, by who wrote them", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "a", "A", "--repos", "demo"]);
  json(home, ["issue", "comment", "a", "first"]);
  const i = json(home, ["issue", "comment", "a", "second", "thought"]);
  assert.deepEqual(i.comments.map((c) => [c.by, c.text]), [["the user", "first"], ["the user", "second thought"]]);
});

test("a comment is edited, marked edited, or removed by when it was made; an unknown one is refused", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "a", "A", "--repos", "demo"]);
  json(home, ["issue", "comment", "a", "first"]);
  const [first, second] = json(home, ["issue", "comment", "a", "second"]).comments;
  const edited = json(home, ["issue", "comment", "a", "--at", first.at, "first,", "narrower"]).comments;
  assert.deepEqual(edited.map((c) => [c.by, c.at, c.text]), [["the user", first.at, "first, narrower"], ["the user", second.at, "second"]]);
  assert.ok(edited[0].edited && !edited[1].edited);
  assert.match(coord(home, ["issue", "a"]).out, /first, narrower/);
  assert.deepEqual(json(home, ["issue", "comment", "a", "--at", second.at, "--remove"]).comments.map((c) => c.text), ["first, narrower"]);
  const r = coord(home, ["issue", "comment", "a", "--at", second.at, "--remove"]);
  assert.equal(r.code, 2);
  assert.match(r.err, /no comment made at/);
});

test("two comments made in the same millisecond are each named apart", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "a", "A", "--repos", "demo"]);
  const r = node(home, `
    const issues = await import(mod + "/worker/issues.js");
    const now = Date.now; Date.now = () => 1700000000000;
    issues.comment("a", { text: "one", by: "the user" });
    const { issue } = issues.comment("a", { text: "two", by: "the user" });
    Date.now = now;
    console.log(JSON.stringify(issue.comments.map((c) => c.at)));`);
  assert.equal(new Set(r).size, 2);
});

test("an agent changes only its own comments; the user changes any", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  makeRepo(home, "other");
  coord(home, ["issue", "new", "a", "A", "--repos", "demo,other"]);
  const demo = startSlot(home, "demo", "a");
  const other = startSlot(home, "other", "a");
  const [mine] = json(home, ["issue", "comment", "demo#a", "demo's"], demo).comments;
  const users = json(home, ["issue", "comment", "demo#a", "the user's"]).comments[1];
  for (const [c, words] of [[mine, "demo@a"], [users, "the user"]])
    for (const args of [["--at", c.at, "changed"], ["--at", c.at, "--remove"]]) {
      const r = coord(home, ["issue", "comment", "demo#a", ...args], other);
      assert.equal(r.code, 4);
      assert.match(r.err, new RegExp(`Only ${words} or the user can change that comment`));
    }
  assert.deepEqual(json(home, ["issue", "demo#a"]).comments.map((c) => [c.by, c.text, Boolean(c.edited)]), [["demo@a", "demo's", false], ["the user", "the user's", false]]);
  assert.equal(json(home, ["issue", "comment", "demo#a", "--at", mine.at, "demo's, again"], demo).comments[0].text, "demo's, again");
  assert.equal(json(home, ["issue", "comment", "demo#a", "--at", mine.at, "the user's word"]).comments[0].text, "the user's word");
  assert.deepEqual(json(home, ["issue", "comment", "demo#a", "--at", mine.at, "--remove"]).comments.map((c) => c.by), ["the user"]);
});

test("the user's edit or removal of their comment is told to the issue's started slots; an agent's isn't", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "a", "A", "--repos", "demo"]);
  const demo = startSlot(home, "demo", "a");
  const [theirs] = json(home, ["issue", "comment", "a", "go wide"]).comments;
  const agents = json(home, ["issue", "comment", "a", "noted"], demo).comments[1];
  const r = node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const run = (argv) => runHere(argv, { methods: { send: (m) => (sent.push(m), { state: "delivered" }) } });
    for (const argv of [["issue", "comment", "a", "--at", ${JSON.stringify(theirs.at)}, "go", "narrow"], ["issue", "comment", "a", "--at", ${JSON.stringify(agents.at)}, "noted, fixed"], ["issue", "comment", "a", "--at", ${JSON.stringify(theirs.at)}, "--remove"]])
      if ((await run(argv)).code) throw new Error(argv.join(" "));
    console.log(JSON.stringify(sent.map((m) => [m.to, m.message])));`);
  assert.deepEqual(r, [["demo@a", "The user edited their comment on demo#a: go narrow"], ["demo@a", "The user removed their comment on demo#a: go narrow"]]);
});

test("an issue waits on others until they've landed; cycles, itself and dead ends are refused", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  for (const s of ["a", "b", "c"]) coord(home, ["issue", "new", s, s.toUpperCase(), "--repos", "demo"]);
  assert.deepEqual(json(home, ["issue", "block", "a", "b"]).blocked, ["demo#b"], "a bare name: the same repo's");
  json(home, ["issue", "block", "b", "c"]);
  assert.match(coord(home, ["issue", "block", "c", "a"]).err, /would be a cycle/);
  assert.match(coord(home, ["issue", "block", "a", "a"]).err, /itself/);
  json(home, ["issue", "close", "c"]);
  assert.match(coord(home, ["issue", "block", "a", "c"]).err, /closed without landing/);
  node(home, `const i = await import(mod + "/worker/issues.js"); i.close("b", { how: "landed" }); console.log(JSON.stringify(i.readied("b")));`);
  assert.deepEqual(json(home, ["issue", "a"]).blocked, []);
  assert.deepEqual(json(home, ["issue", "unblock", "a", "b"]).blocked_by, []);
});

test("open issues keep an order: top, up and down", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  for (const s of ["a", "b", "c"]) coord(home, ["issue", "new", s, s.toUpperCase(), "--repos", "demo"]);
  const order = () => json(home, ["issue", "ls"]).map((i) => i.slug);
  assert.deepEqual(order(), ["a", "b", "c"]);
  json(home, ["issue", "move", "c", "top"]);
  assert.deepEqual(order(), ["c", "a", "b"]);
  json(home, ["issue", "move", "c", "down"]);
  assert.deepEqual(order(), ["a", "c", "b"]);
  json(home, ["issue", "move", "b", "up"]);
  assert.deepEqual(order(), ["a", "b", "c"]);
});

test("issues sort by priority, Urgent first, each priority keeping the order move sets among its own", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "m1", "M1", "--repos", "demo"]);
  coord(home, ["issue", "new", "low", "Low", "--repos", "demo", "--priority", "4"]);
  coord(home, ["issue", "new", "m2", "M2", "--repos", "demo", "--priority", "3"]);
  coord(home, ["issue", "new", "urgent", "Urgent", "--repos", "demo", "--priority", "1"]);
  coord(home, ["issue", "new", "m3", "M3", "--repos", "demo"]);
  coord(home, ["issue", "new", "high", "High", "--repos", "demo", "--priority", "2"]);
  const order = () => json(home, ["issue", "ls"]).map((i) => i.slug);
  assert.equal(json(home, ["issue", "m1"]).priority, 3, "opened without a priority, it's Medium");
  assert.deepEqual(order(), ["urgent", "high", "m1", "m2", "m3", "low"]);
  json(home, ["issue", "move", "m3", "top"]);
  assert.deepEqual(order(), ["urgent", "high", "m3", "m1", "m2", "low"], "top of its own priority, not of the list");
  json(home, ["issue", "move", "m3", "up"]);
  assert.deepEqual(order(), ["urgent", "high", "m3", "m1", "m2", "low"], "already first among Medium");
  json(home, ["issue", "move", "m1", "down"]);
  assert.deepEqual(order(), ["urgent", "high", "m3", "m2", "m1", "low"]);
  json(home, ["issue", "edit", "m3", "--priority", "1"]);
  assert.deepEqual(order(), ["urgent", "m3", "high", "m2", "m1", "low"], "a new priority puts it last among that priority's");
  assert.deepEqual(order().slice(3, 5), ["m2", "m1"], "Medium keeps its order without it");
  assert.match(coord(home, ["issue", "edit", "m2", "--priority", "5"]).err, /A priority is 1 Urgent, 2 High, 3 Medium, 4 Low\./);
  assert.match(coord(home, ["issue", "new", "x", "X", "--repos", "demo", "--priority", "high"]).err, /A priority is/);
});

test("when the last thing an issue waited on lands, the user is told it's ready", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "first", "First", "--repos", "demo"]);
  coord(home, ["issue", "new", "then", "Then", "--repos", "demo"]);
  json(home, ["issue", "block", "then", "first"]);
  const demo = startSlot(home, "demo", "first");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const out = node(home, `
    const { Landings } = await import(mod + "/hub/land.js");
    const told = [];
    new Landings({ landings: {}, save() {} }, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null }).land({ cwd: ${JSON.stringify(demo)} });
    console.log(JSON.stringify(told));`);
  assert.deepEqual(out, ["user: demo#then is ready: everything it waited on has landed, demo#first last."]);
});

test("the hub's API: coord hub token makes a token (kept only as a hash), and a call with it runs a coord command; without it, or with the old one, refused", async (t) => {
  const home = scratch(t);
  makeHub(home);
  // A port free now (the system's pick), not a random one another test's server may hold.
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: p } = probe.address();
      probe.close(() => done(String(p)));
    });
  });
  const e = { ...env(home), COORD_API_PORT: port };
  const run = (code) => JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)}; ${code}`], { env: e, encoding: "utf8" }).trim().split("\n").pop());
  const made = run(`const a = await import(mod + "/hub/api.js"); console.log(JSON.stringify(a.newToken()));`);
  assert.equal(made.url, `https://localhost:${port}`);
  assert.ok(!readFileSync(join(home, ".local/state/coordinator/hub/api.json"), "utf8").includes(made.token), "only a hash is kept");
  const answer = run(`const a = await import(mod + "/hub/api.js"); const s = await a.listen();
    const call = (token) => fetch(${JSON.stringify(made.url)} + "/coord", { method: "POST", headers: token ? { authorization: "Bearer " + token } : {}, body: JSON.stringify({ args: ["issue", "ls", "--json"] }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
    const ok = await call(${JSON.stringify(made.token)}); const none = await call(null); const wrong = await call("nope");
    a.newToken(); const old = await call(${JSON.stringify(made.token)});
    s.forEach((x) => x.close()); console.log(JSON.stringify({ ok, none, wrong, old }));`);
  assert.equal(answer.ok.status, 200);
  assert.equal(answer.ok.body.code, 0);
  assert.deepEqual(JSON.parse(answer.ok.body.stdout), []);
  assert.equal(answer.none.status, 401);
  assert.equal(answer.wrong.status, 401);
  assert.equal(answer.old.status, 401, "a new token ends the one before");
});

test("the hub's API on code that's no longer coord's files answers 503 to commands, State and Events, so the mod waits for the new server", async (t) => {
  const home = scratch(t);
  makeHub(home);
  const port = freePort();
  const e = { ...env(home), COORD_API_PORT: port };
  const answer = JSON.parse(execFileSync("node", ["--input-type=module", "-e", `const mod = ${JSON.stringify(MOD)};
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen(() => {}, () => false, () => ({ hubState: () => ({ seq: 0, state: {} }), events: async () => [] }));
    await Promise.all(s.map((x) => (x.listening ? null : new Promise((ok, no) => { x.once("listening", ok); x.once("error", no); }))));
    const auth = { authorization: "Bearer " + made.token };
    const r = await fetch(made.url + "/coord", { method: "POST", headers: auth, body: JSON.stringify({ args: ["issue", "ls"] }) });
    const state = await fetch(made.url + "/state", { headers: auth });
    const events = await fetch(made.url + "/events?after=0", { headers: auth });
    s.forEach((x) => x.close()); console.log(JSON.stringify({ status: [r.status, state.status, events.status] }));`], { env: e, encoding: "utf8" }).trim().split("\n").pop());
  assert.deepEqual(answer.status, [503, 503, 503], "a command, State and Events alike: the mod is never served from older code");
});

test("the user's feedback for a slot: Claude drafts an issue in its repo, the screenshot its document, and the slot gets a task for it", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["group", "new", "t1", "--repos", "demo"]);
  const bin = fakeClaude(home, [
    { slug: "save-button-dead", title: "Save button does nothing", body: "Clicking Save does nothing.\nTests: Save saves.", type: "bug", priority: 2 },
    { slug: "tidy-header", title: "Tidy the header", body: "The header is cramped.\nTests: it isn't.", type: "task", priority: 3 },
  ]);
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const send = (body, slot = "demo@t1") => {
    try {
      return { out: JSON.parse(execFileSync("node", [MOD + "/hub/hub-run.js", "issue", "feedback", slot, "--json"], { env: { ...env(home), PATH: `${bin}:${env(home).PATH}` }, input: JSON.stringify(body), encoding: "utf8" })) };
    } catch (e) {
      return { err: e.stderr };
    }
  };
  const r = send({ text: "the save button does nothing", image: { type: "png", b64: png.toString("base64") } });
  assert.ok(r.out, r.err);
  assert.deepEqual([r.out.id, r.out.title, r.out.type, r.out.priority, r.out.task], ["demo#save-button-dead", "Save button does nothing", "bug", 2, 1]);
  assert.ok(readFileSync(`${home}/prompt-1`, "utf8").includes("The work:\nthe save button does nothing"), "drafted from what the user said");
  const issue = json(home, ["issue", "demo#save-button-dead"]);
  assert.match(issue.body, /^Clicking Save does nothing\.\nTests: Save saves\.\n\nThe user's screenshot is this issue's document `feedback`/);
  const files = json(home, ["doc", "files", "feedback", "--issue", "demo#save-button-dead"]);
  assert.deepEqual(files.files.sort(), ["index.html", "screenshot.png"]);
  assert.deepEqual(readFileSync(join(files.folder, "screenshot.png")), png, "the screenshot as sent");
  assert.match(readFileSync(join(files.folder, "index.html"), "utf8"), /the save button does nothing.*<img src="screenshot.png"/s);
  // An agent on another machine gets them kept there (its steps' writeTree, here this machine's own).
  const kept = node(home, `const docs = await import(mod + "/hub/docs.js"); const { here } = await import(mod + "/worker/steps.js");
    const got = docs.filesOn(docs.files("demo#save-button-dead", "feedback"), here);
    let refused = null; try { here.writeTree({ rel: "../../escape", files: [] }); } catch (e) { refused = e.message; }
    console.log(JSON.stringify({ folder: got.folder, refused }));`);
  assert.equal(kept.folder, join(home, ".local/state/coordinator/docs/demo/save-button-dead/feedback/1"));
  assert.deepEqual(readFileSync(join(kept.folder, "screenshot.png")), png);
  assert.match(kept.refused, /isn't a document's folder/);
  // None given: no document, and the next task.
  const plain = send({ text: "the header is cramped", image: null });
  assert.deepEqual([plain.out?.id, plain.out?.task], ["demo#tidy-header", 2], plain.err);
  assert.equal(json(home, ["doc", "ls", "--issue", "demo#tidy-header"]).length, 0);
  const tasks = node(home, `const log = (await import(mod + "/worker/hub-log.js")).hubLog(); console.log(JSON.stringify(log.state().slots["demo@t1"].tasks.items.map((x) => x.text)));`);
  assert.deepEqual(tasks, ["Save button does: save-button-dead", "Tidy the header: tidy-header"]);
  assert.match(send({ text: "x", image: { type: "gif", b64: "" } }).err, /A screenshot is a PNG or a JPEG/);
  const calls = readFileSync(`${home}/calls`, "utf8");
  assert.match(send({ text: "x" }, "demo@nowhere").err, /demo@nowhere isn't a slot the hub has/);
  assert.equal(readFileSync(`${home}/calls`, "utf8"), calls, "refused before Claude is asked, so no issue is left without its task");
});

test("the task the user's feedback adds to a slot is told to its agent, by its id", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["group", "new", "t1", "--repos", "demo"]);
  const bin = fakeClaude(home, [{ slug: "save-button-dead", title: "Save button does nothing", body: "Clicking Save does nothing.\nTests: Save saves.", type: "bug", priority: 2 }]);
  const r = node(home, `const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const out = await runHere(["issue", "feedback", "demo@t1", "--json"], { input: JSON.stringify({ text: "the save button does nothing", image: null }), methods: { send: (m) => sent.push(m) } });
    console.log(JSON.stringify({ out, sent }));`, { PATH: `${bin}:${env(home).PATH}` });
  assert.equal(r.out.code, 0, r.out.stderr);
  assert.equal(JSON.parse(r.out.stdout).task, 1);
  assert.deepEqual(r.sent, [{ from: { name: "coordinator" }, to: "demo@t1", message: "Task T1 was added to your task list." }]);
});
