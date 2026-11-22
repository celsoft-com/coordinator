// Issues on a hub: a track across repos, each repo a slot with its status, held once one starts,
// closed when every slot lands (through the real landing code), or by hand.
import { test } from "node:test";
import { createServer } from "node:net";
import { chmodSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { scratch, makeHub, makeRepo, startSlot, coord, json, node, sh, env, MOD, keepProfile } from "./helpers.js";

const land = (home, cwd, more = false) =>
  node(home, `const { Landings } = await import(mod + "/hub/land.js"); console.log(JSON.stringify(new Landings({ landings: {}, save() {} }, { hc: () => "", tell: () => {}, addressOf: () => null }).land({ cwd: ${JSON.stringify(cwd)}, more: ${more} })));`);

test("a machine that isn't a hub refuses issues", (t) => {
  const home = scratch(t);
  const r = coord(home, ["issue", "ls"]);
  assert.equal(r.code, 6);
  assert.match(r.err, /isn't a hub/);
});

test("an issue's slots go from not started to working to landed, and it closes when all have landed", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  makeRepo(home, "other");
  assert.equal(coord(home, ["issue", "new", "t1", "Two repos", "--repos", "demo,other"]).code, 0);
  let i = json(home, ["issue", "t1"]);
  assert.equal(i.state, "open");
  assert.deepEqual(i.slots.map((s) => [s.slot, s.status]), [["demo@t1", "not started"], ["other@t1", "not started"]]);

  const demo = startSlot(home, "demo", "t1");
  assert.equal(json(home, ["issue", "t1"]).state, "held");

  sh(home, "git commit -q --allow-empty -m work", demo);
  const first = land(home, demo);
  assert.equal(first.method, "push");
  assert.match(first.issue, /t1 waits on other@t1/);
  i = json(home, ["issue", "t1"]);
  assert.equal(i.state, "held");
  assert.equal(i.slots[0].status, "landed");
  assert.equal(i.slots[0].landed.note, first.commit);

  const refused = coord(home, ["issue", "edit", "t1", "--repos", "other"]);
  assert.equal(refused.code, 4);
  assert.match(refused.err, /demo@t1 has started or landed/);

  const other = startSlot(home, "other", "t1");
  sh(home, "git commit -q --allow-empty -m work", other);
  assert.match(land(home, other).issue, /t1 is closed: every slot has landed/);
  i = json(home, ["issue", "t1"]);
  assert.equal(i.state, "closed");
  assert.equal(i.closed.how, "landed");
  assert.deepEqual(json(home, ["issue", "ls"]), []);
  assert.equal(json(home, ["issue", "ls", "--all"]).length, 1);
});

test("a piece of the work (--more) doesn't count as the slot landing", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "t2", "One repo", "--repos", "demo"]);
  const demo = startSlot(home, "demo", "t2");
  sh(home, "git commit -q --allow-empty -m piece", demo);
  assert.equal(land(home, demo, true).issue, null);
  assert.equal(json(home, ["issue", "t2"]).slots[0].status, "stopped", "not landed: started, with no agent running here");
});

test("an issue closes and reopens by hand", (t) => {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["issue", "new", "t3", "By hand"]);
  assert.equal(json(home, ["issue", "close", "t3", "--note", "not needed"]).closed.note, "not needed");
  assert.equal(json(home, ["issue", "reopen", "t3"]).state, "open");
});

test("refusals name what's wrong", (t) => {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["issue", "new", "t4", "Once"]);
  assert.match(coord(home, ["issue", "new", "t4", "Twice"]).err, /already/);
  assert.match(coord(home, ["issue", "new", "Bad_Slug", "x"]).err, /lowercase letters, digits and single dashes/);
  assert.match(coord(home, ["issue", "new", "t5", ""]).err, /Give it a title/);
  assert.match(coord(home, ["issue", "new", "t5", "x", "--type", "epic"]).err, /A type is bug, feature, task, chore/);
  assert.match(coord(home, ["issue", "nope"]).err, /No issue nope/);
});

test("inside a slot's worktree, coord issue shows that track's issue", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "t6", "Mine", "--repos", "demo"]);
  const demo = startSlot(home, "demo", "t6");
  assert.match(coord(home, ["issue"], demo).out, /^t6: Mine, held/);
});

test("a new issue's track and title follow one rule, worded the same for the dialog and coord", async () => {
  const { trackError, titleError } = await import(MOD + "/shared/shared.js");
  for (const ok of ["fix-login", "t1", "a", "issue-42-hub-headers"]) assert.equal(trackError(ok), null, ok);
  for (const bad of ["", "Fix-login", "fix--login", "-fix", "fix-", "fix_login", "fix.login", "x".repeat(61)]) assert.ok(trackError(bad), bad);
  assert.equal(titleError("Make hub headers stand out"), null);
  assert.ok(titleError(" "));
  assert.ok(titleError("two\nlines"));
  assert.ok(titleError("x".repeat(121)));
});

test("an issue keeps its type", (t) => {
  const home = scratch(t);
  makeHub(home);
  assert.equal(json(home, ["issue", "new", "t7", "Typed", "--type", "bug"]).type, "bug");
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

test("Claude drafts a new issue's track, title, body, type and priority, told how an issue is written", (t) => {
  const home = scratch(t);
  makeHub(home);
  const bin = fakeClaude(home, [{ track: "debug-hello", title: "Debug saying hello", body: "Saying hello is buggy.\nTests: hello says hello.", type: "bug", priority: 2 }]);
  assert.deepEqual(draft(home, bin, "saying hello is buggy").out, { track: "debug-hello", title: "Debug saying hello", body: "Saying hello is buggy.\nTests: hello says hello.", type: "bug", priority: 2 });
  const prompt = readFileSync(`${home}/prompt-1`, "utf8");
  for (const want of ["bug: something that worked, or should, behaves wrongly.", "chore: upkeep the user doesn't see", "1 Urgent: something is broken or blocking work now.", "2 High: hurts daily use, or blocks other issues.", "3 Medium: wanted, no hurry.", "4 Low: nice to have.", 'then a last line "Tests: "', "The work:\nsaying hello is buggy"])
    assert.ok(prompt.includes(want), want);
});

test("every draft carries a priority and a body: Medium and the description as given when Claude gives none", (t) => {
  const home = scratch(t);
  makeHub(home);
  const bin = fakeClaude(home, [{ track: "debug-hello", title: "Debug saying hello", type: "bug", priority: 9 }]);
  const d = draft(home, bin, "saying hello is buggy").out;
  assert.deepEqual([d.priority, d.body], [3, "saying hello is buggy"]);
});

test("a taken or badly formed track is asked for again, then numbered", (t) => {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["issue", "new", "debug-hello", "Taken"]);
  sh(home, `mkdir -p "${home}/.herdr/worktrees/demo/hello-fix"`);
  const bin = fakeClaude(home, [
    { track: "debug-hello", title: "x", type: "bug" },
    { track: "Hello_Fix", title: "x", type: "bug" },
    { track: "hello-fix", title: "Fix hello", type: "bug" },
  ]);
  assert.equal(draft(home, bin, "hello").out.track, "hello-fix-2");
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
  coord(home, ["issue", "new", "t10", "Racing"]);
  const r = node(home, `
    const issues = await import(mod + "/worker/issues.js");
    const stale = issues.show("t10");
    issues.close("t10", { how: "landed", note: "abc" });
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const before = hubLog().state().issues.t10.state;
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
  coord(home, ["issue", "new", "a", "A"]);
  json(home, ["issue", "link", "a", "Ticket", "https://x.example.com/1"]);
  assert.deepEqual(json(home, ["issue", "link", "a", "Ticket again", "https://x.example.com/1"]).links.map((l) => l.label), ["Ticket again"]);
  assert.deepEqual(json(home, ["issue", "link", "a", "-", "https://x.example.com/1", "--remove"]).links, []);
  assert.match(coord(home, ["issue", "link", "a", "Bad", "ftp://x"]).err, /http\(s\) URL/);
});

test("comments are kept in order, by who wrote them", (t) => {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["issue", "new", "a", "A"]);
  json(home, ["issue", "comment", "a", "first"]);
  const i = json(home, ["issue", "comment", "a", "second", "thought"]);
  assert.deepEqual(i.comments.map((c) => [c.by, c.text]), [["the user", "first"], ["the user", "second thought"]]);
});

test("a comment is edited, marked edited, or removed by when it was made; an unknown one is refused", (t) => {
  const home = scratch(t);
  makeHub(home);
  coord(home, ["issue", "new", "a", "A"]);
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
  coord(home, ["issue", "new", "a", "A"]);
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
  const [mine] = json(home, ["issue", "comment", "a", "demo's"], demo).comments;
  const users = json(home, ["issue", "comment", "a", "the user's"]).comments[1];
  for (const [c, words] of [[mine, "demo@a"], [users, "the user"]])
    for (const args of [["--at", c.at, "changed"], ["--at", c.at, "--remove"]]) {
      const r = coord(home, ["issue", "comment", "a", ...args], other);
      assert.equal(r.code, 4);
      assert.match(r.err, new RegExp(`Only ${words} or the user can change that comment`));
    }
  assert.deepEqual(json(home, ["issue", "a"]).comments.map((c) => [c.by, c.text, Boolean(c.edited)]), [["demo@a", "demo's", false], ["the user", "the user's", false]]);
  assert.equal(json(home, ["issue", "comment", "a", "--at", mine.at, "demo's, again"], demo).comments[0].text, "demo's, again");
  assert.equal(json(home, ["issue", "comment", "a", "--at", mine.at, "the user's word"]).comments[0].text, "the user's word");
  assert.deepEqual(json(home, ["issue", "comment", "a", "--at", mine.at, "--remove"]).comments.map((c) => c.by), ["the user"]);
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
  assert.deepEqual(r, [["demo@a", "The user edited their comment on a: go narrow"], ["demo@a", "The user removed their comment on a: go narrow"]]);
});

test("an issue waits on others until they've landed; cycles, itself and dead ends are refused", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const s of ["a", "b", "c"]) coord(home, ["issue", "new", s, s.toUpperCase()]);
  assert.deepEqual(json(home, ["issue", "block", "a", "b"]).blocked, ["b"]);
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
  for (const s of ["a", "b", "c"]) coord(home, ["issue", "new", s, s.toUpperCase()]);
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
  coord(home, ["issue", "new", "m1", "M1"]);
  coord(home, ["issue", "new", "low", "Low", "--priority", "4"]);
  coord(home, ["issue", "new", "m2", "M2", "--priority", "3"]);
  coord(home, ["issue", "new", "urgent", "Urgent", "--priority", "1"]);
  coord(home, ["issue", "new", "m3", "M3"]);
  coord(home, ["issue", "new", "high", "High", "--priority", "2"]);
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
  assert.match(coord(home, ["issue", "new", "x", "X", "--priority", "high"]).err, /A priority is/);
});

test("when the last thing an issue waited on lands, the user is told it's ready", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  coord(home, ["issue", "new", "first", "First", "--repos", "demo"]);
  coord(home, ["issue", "new", "then", "Then"]);
  json(home, ["issue", "block", "then", "first"]);
  const demo = startSlot(home, "demo", "first");
  sh(home, "git commit -q --allow-empty -m work", demo);
  const out = node(home, `
    const { Landings } = await import(mod + "/hub/land.js");
    const told = [];
    new Landings({ landings: {}, save() {} }, { hc: () => "", tell: (to, text) => told.push(to + ": " + text), addressOf: () => null }).land({ cwd: ${JSON.stringify(demo)} });
    console.log(JSON.stringify(told));`);
  assert.deepEqual(out, ["user: then is ready: everything it waited on has landed, first last."]);
});

test("a lead: set on one of the issue's repos, told in each slot's brief; a message to a repo not started yet is kept for its slot", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  makeRepo(home, "api");
  coord(home, ["issue", "new", "t9", "Lead and follow", "--repos", "demo,api"]);
  assert.match(coord(home, ["issue", "lead", "t9", "nope"]).err, /nope isn't on t9/);
  assert.equal(coord(home, ["issue", "lead", "t9", "demo"]).code, 0);
  const i = json(home, ["issue", "t9"]);
  assert.deepEqual(i.slots.map((s) => [s.repo, Boolean(s.lead)]), [["demo", true], ["api", false]]);
  const demo = startSlot(home, "demo", "t9");
  const r = node(home, `
    const { launchArgs } = await import(mod + "/worker/launch.js");
    const { leadBrief } = await import(mod + "/worker/issues.js");
    const { messages } = await import(mod + "/hub/messages.js");
    const a = launchArgs({ slot: { repo: "demo", track: "t9" }, cwd: ${JSON.stringify(demo)}, state: process.env.HOME + "/state" }).args;
    const m = messages({ log: (await import(mod + "/worker/hub-log.js")).hubLog(), agents: () => [], hc: () => "" });
    const sent = m.send({ from: { slot: "demo@t9" }, to: "api@t9", message: "Add the endpoint." });
    let refused = null;
    try { m.send({ from: { slot: "demo@t9" }, to: "web@t9", message: "x" }); } catch (e) { refused = e.message; }
    console.log(JSON.stringify({ prompt: a[a.indexOf("--append-system-prompt") + 1], follower: leadBrief("t9", "api"), sent: sent.state, waiting: m.waiting(), refused }));`);
  assert.match(r.prompt, /You lead issue t9: its other slots follow you \(api@t9\)/);
  assert.match(r.prompt, /There's no coord command for you: coord is the system's own\./, "every agent is told the bus is its only way to Coordinator");
  assert.match(r.follower, /^demo@t9 leads issue t9/);
  assert.equal(r.sent, "queued");
  assert.deepEqual(r.waiting, { "api@t9": 1 });
  assert.match(r.refused, /web isn't on an open issue t9/);
  coord(home, ["issue", "lead", "t9", "none"]);
  assert.ok(!json(home, ["issue", "t9"]).slots.some((s) => s.lead));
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
  const port = String(20000 + Math.floor(Math.random() * 20000));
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

test("followers: only the lead's agent asks for one, kept for the user; the user's yes brings the repo on, a no drops the ask; a landing tells the lead or its followers", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) coord(home, ["repos", "add", `org/${r}`]);
  coord(home, ["issue", "new", "t8", "Followers", "--repos", "demo,api"]);
  const asks = (slot, repo) => node(home, `
    const issues = await import(mod + "/worker/issues.js");
    try { console.log(JSON.stringify(issues.requestFollower("t8", ${JSON.stringify(repo)}, ${JSON.stringify(slot)}).follower_requests)); } catch (e) { console.log(JSON.stringify(e.message)); }`);
  assert.match(asks("demo@t8", "web"), /it has none/, "no lead, no asking");
  coord(home, ["issue", "lead", "t8", "demo"]);
  assert.match(asks("api@t8", "web"), /Only t8's lead asks for followers: demo@t8/);
  assert.match(asks("demo@t8", "api"), /api is on t8 already/);
  assert.deepEqual(asks("demo@t8", "web").map((r) => [r.repo, r.by]), [["web", "demo@t8"]]);
  assert.match(coord(home, ["issue", "t8"]).out, /demo@t8 asks to bring web on, following it/);
  const no = json(home, ["issue", "follower-answer", "t8", "web", "no"]);
  assert.deepEqual([no.repos, no.follower_requests], [["demo", "api"], []]);
  asks("demo@t8", "web");
  const yes = json(home, ["issue", "follower-answer", "t8", "web", "yes"]);
  assert.deepEqual([yes.repos, yes.follower_requests], [["demo", "api", "web"], []]);
  const news = node(home, `
    const issues = await import(mod + "/worker/issues.js");
    const i = issues.show("t8");
    console.log(JSON.stringify({ lead: issues.landingNews(i, "demo@t8"), follower: issues.landingNews(i, "api@t8") }));`);
  assert.deepEqual(news.lead.map((n) => n.to), ["api@t8", "web@t8"], "the lead landing tells each follower");
  assert.match(news.lead[0].message, /your lead\) has landed; t8 closes once you and the other followers have/);
  assert.deepEqual(news.follower.map((n) => n.to), ["demo@t8"], "a follower landing tells the lead");
});

test("a profile's words for the lead events reach its slots: a lead set and cleared, a follower added and taken off", (t) => {
  const home = scratch(t);
  makeHub(home);
  for (const r of ["demo", "api", "web"]) makeRepo(home, r);
  keepProfile(home, "team", { on_for: ["*"], handlers: { lead_given: ["Agree a plan with your lead."], lead_cleared: ["Carry on as peers."], follower_added: ["Brief the new follower."], follower_removed: ["Drop its part from the plan."] } });
  coord(home, ["issue", "new", "t7", "Together", "--repos", "demo,api"]);
  startSlot(home, "demo", "t7");
  startSlot(home, "api", "t7");
  const run = (args) => node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const sent = [];
    const r = await runHere(${JSON.stringify(args)}, { methods: { send: (m) => (sent.push({ to: m.to, message: m.message }), { state: "delivered" }) } });
    console.log(JSON.stringify({ code: r.code, err: r.stderr, sent }));`);
  const given = run(["issue", "lead", "t7", "demo"]);
  assert.equal(given.code, 0, given.err);
  assert.deepEqual(given.sent.map((m) => [m.to, /Agree a plan with your lead\.$/.test(m.message)]), [["demo@t7", true], ["api@t7", true]]);
  const added = run(["issue", "follower", "t7", "web"]);
  assert.match(added.sent.find((m) => m.to === "demo@t7").message, /web@t7 follows you now.*\n\nBrief the new follower\.$/s);
  const removed = run(["issue", "edit", "t7", "--repos", "demo,api"]);
  assert.match(removed.sent.find((m) => m.to === "demo@t7").message, /web@t7 is off t7 now: it no longer follows you\.\n\nDrop its part from the plan\.$/);
  const cleared = run(["issue", "lead", "t7", "none"]);
  assert.ok(cleared.sent.every((m) => /No one leads t7 now.*Carry on as peers\.$/s.test(m.message)) && cleared.sent.length === 2);
});
