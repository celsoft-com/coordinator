// Runbook Steps Coordinator runs itself (hub/feature-runbook.js): Script Steps (an approved managed script run for the
// slot), Action Steps (any of the slot's bus types, as the slot) and Lanes handed to a new slot of the same repo on the
// same issue, each run by the Feature's `run` action in a process of its own, launched as its Step is begun. On a real
// hub with a real repo; each launch is recorded, and the test runs it as that process would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { scratch, makeHub, makeRepo, startSlot, json, node, standIns, planIn } from "./helpers.js";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";

const SLOT = "demo@t1";
const SHOW = 'console.log("key", process.env.API_KEY, "args", process.argv.slice(2).join(","));\n';
const BAD = 'console.log("one"); console.log("boom", process.env.API_KEY); process.exit(3);\n';
const LATER = "console.log('later');\n";
const hash = (c) => createHash("sha256").update(c).digest("hex");

// A hub with repo demo, its issue t1 worked on by demo@t1, whose worktree holds tools/show.mjs, tools/bad.mjs and
// tools/later.mjs, each proposed by demo@t1 as demo's managed script, show and bad approved; `templates` shipped. Then
// each call in order, in one process as the hub's API runs them: ["user", args] as the user, ["run", slot, address] as
// the process a Step's launch starts, ["watch"] one look of the hub side's watcher (2 minutes after the last), each
// change it asks for then made as its process would, ["js", code] code run there (hubLog and mod given). Says { results, sent, launched (each [slot, address]), slots
// (each slot's issue and Runbook), pushed (origin's branches) }.
// `led`: demo@t1 a follower in group Team, led by demo@lead (`keep`: a Kept Follower).
// A folder holding a plan saying `words`, for a document published for approval.
const planAt = (words) => planIn(scratch(), words);

function drive(t, templates, calls, { work = null, leash = null, led = false, keep = false, hc = false } = {}) {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  json(home, ["issue", "new", "t1", "Work", "--repos", "demo"]);
  if (leash) json(home, ["issue", "leash", "demo#t1", leash]);
  // herdr-core's stand-in, for a slot closed as it finishes.
  if (led || hc) standIns(home);
  if (led) json(home, ["group", "new", "Team"]);
  startSlot(home, "demo", "t1", led ? "team" : null);
  if (led) {
    startSlot(home, "demo", "lead", "team");
    json(home, ["group", "lead", "Team", "demo@lead"]);
    if (keep) node(home, `(await import(mod + "/worker/records.js")).writeSlot("demo@t1", { keep: true });`);
  }
  const out = node(home, `
    const { mkdirSync, writeFileSync } = await import("node:fs"); const { homedir } = await import("node:os");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const tree = homedir() + "/.herdr/worktrees/demo/t1/tools"; mkdirSync(tree, { recursive: true });
    const files = { show: ${JSON.stringify(SHOW)}, bad: ${JSON.stringify(BAD)}, later: ${JSON.stringify(LATER)} };
    for (const [name, content] of Object.entries(files)) writeFileSync(tree + "/" + name + ".mjs", content);
    // A commit of the slot's own on its branch, its tools with it, for a landing.
    if (${JSON.stringify(work)}) (await import("node:child_process")).execSync("git add -A && git commit -qm work", { cwd: tree + "/.." });
    (await import(mod + "/worker/secrets-store.js")).change("demo", { API_KEY: "s3cret-value" });
    const { runHere } = await import(mod + "/worker/coord.js");
    const { handle } = await import(mod + "/hub/bus.js");
    const { hashOf } = await import(mod + "/worker/scripts.js");
    const runbook = await import(mod + "/hub/feature-runbook.js");
    const launched = [];
    runbook.setLaunch((slot, address) => launched.push([slot, address]));
    const sent = [];
    const methods = { send: (m) => (sent.push({ from: m.from?.slot ?? m.from?.name, to: m.to, message: m.message }), { state: "delivered" }) };
    const go = (args, as, input) => runHere(args, { as, input, methods });
    for (const name of Object.keys(files))
      await go(["feature", "scripts", "demo", "--change", JSON.stringify({ propose: { name, path: "tools/" + name + ".mjs", content: files[name], hash: hashOf(files[name]), description: name, by: ${JSON.stringify(SLOT)}, ...(name === "show" ? { args: "<what> <who>" } : {}) } })], null);
    for (const [name, hash] of ${JSON.stringify([["show", hash(SHOW)], ["bad", hash(BAD)]])})
      await go(["feature", "scripts", "demo", "--change", JSON.stringify({ approve: { name, hash } })], null);
    await go(["feature", "templates", "hub", "--change", JSON.stringify({ ship: ${JSON.stringify(templates)} })], null);
    sent.length = 0;
    const asked = [];
    const watch = runbook.watcher((slot, change) => asked.push([slot, change]));
    let now = 0;
    const results = [];
    for (const [kind, ...c] of ${JSON.stringify(calls)}) {
      if (kind === "watch") {
        watch({ state: hubLog().state(), now: (now += 120000) });
        const these = asked.splice(0);
        for (const [slot, change] of these) await go(["feature", "runbook", slot, "--change", JSON.stringify(change)], null);
        results.push(these);
      } else if (kind === "js") results.push(await new (Object.getPrototypeOf(async () => {}).constructor)("hubLog", "mod", c[0])(hubLog, mod));
      else if (kind === "bus") results.push(await handle(${JSON.stringify(SLOT)}, c[0], c[1], (args, env, input) => go(args, env.COORD_AS_SLOT, input)));
      else if (kind === "agent") results.push(await go(["feature", "runbook", ${JSON.stringify(SLOT)}, "--change", JSON.stringify(c[0])], ${JSON.stringify(SLOT)}));
      else results.push(kind === "run" ? await go(["feature", "runbook", c[0], "--action", "run"], null, JSON.stringify({ address: c[1] })) : await go(c[0], null));
    }
    const s = hubLog().state();
    const slots = Object.fromEntries(Object.entries(s.slots ?? {}).map(([k, r]) => [k, { issue: r.issue ?? null, runbook: r.plugins?.runbook ?? null, properties: r.plugins?.properties ?? null }]));
    console.log(JSON.stringify({ results, sent, launched, slots, issue: s.issues?.demo?.t1 ?? null, machine: s.slots[${JSON.stringify(SLOT)}]?.machine ?? null }));`);
  const pushed = execFileSync("git", ["--git-dir", `${home}/remotes/demo.git`, "branch", "--format=%(refname:short)"], { encoding: "utf8" }).split("\n").filter(Boolean);
  return { ...out, pushed };
}

const use = (template) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ use: template })]];
const scripts = (change) => ["user", ["feature", "scripts", "demo", "--change", JSON.stringify(change)]];
const toSlot = (r, slot = SLOT) => r.sent.filter((m) => m.to === slot).map((m) => m.message);
const stateOf = (r, address, slot = SLOT) => r.slots[slot].runbook.states[address] ?? {};
const ran = (r, i) => assert.equal(r.results[i].code, 0, JSON.stringify(r.results[i]));

test("a Script Step runs its approved script for the slot, launched once as it's begun: success closes it, failure puts a fix Step before it with its output's end, never a secret", (t) => {
  const r = drive(t, {
    scripted: { items: [
      { id: "show", kind: "script", text: "Show it.", with: { script: "demo/show", args: ["a", "{who}"] }, options: { who: { choices: ["b", "c"] } } },
      { id: "bad", kind: "script", text: "Fail.", with: { script: "bad" } },
      { id: "after", kind: "work", text: "After." },
    ] },
  }, [use("scripted"), ["run", SLOT, "scripted/show"], ["run", SLOT, "scripted/bad"]]);
  ran(r, 1);
  ran(r, 2);
  assert.deepEqual(r.launched, [[SLOT, "scripted/show"], [SLOT, "scripted/bad"]], "each launched once, as it was begun");
  assert.equal(stateOf(r, "scripted/show").state, "done");
  assert.equal(stateOf(r, "scripted/show").note, "It succeeded: key [API_KEY] args a,b");
  assert.deepEqual(stateOf(r, "scripted/bad").failed.map((f) => f.why.split("\n")[0]), ["the script demo/bad failed (exit status 3); the end of its output:"]);
  const [shown, told] = toSlot(r);
  assert.match(shown, /^Finished since your last Step:\n- scripted\/show \(Show it\.\) finished: It succeeded: key \[API_KEY\] args a,b\nNothing in your Runbook is yours to do now\. Where it stands:\n- Coordinator is running scripted\/bad/, "told as each task Coordinator ran finishes");
  assert.match(told, /^(?:Finished since your last Step:\n(?:- .*\n)+)?Your current Step, scripted\/fix-1:\nscripted\/bad failed: the script demo\/bad failed \(exit status 3\); the end of its output:\none\nboom \[API_KEY\]/);
  assert.ok(!JSON.stringify(r).includes("s3cret-value"), "never a value");
});

test("a Script Step whose script takes arguments the Step doesn't give is handed to the agent as its task, naming the script and its arguments, and done once the agent closes it", (t) => {
  const r = drive(t, { asks: { items: [{ id: "ask", kind: "script", text: "Show the slot.", with: { script: "show" } }, { id: "after", kind: "work", text: "After." }] } },
    [use("asks"), ["run", SLOT, "asks/ask"], ["agent", { close: true }]]);
  ran(r, 1);
  assert.deepEqual(r.launched, [[SLOT, "asks/ask"]]);
  assert.equal(JSON.parse(r.results[1].stdout).asked, "demo/show");
  assert.equal(toSlot(r)[0], "Your current Step, asks/ask:\nRun the managed script demo/show with `script`, giving its arguments (<what> <who>): Show the slot.\nDo only this Step. When it's done, send `step` with close true (and a note when there's something to say); the answer gives your next Step.");
  assert.equal(stateOf(r, "asks/ask").state, "done");
  assert.match(r.results[2].stdout, /^Your current Step, asks\/after:/, "the agent's close answered with its next");
});

test("a task names the slot's facts, filled as it's handed out; an Option of the same name wins, and a name that's neither stays as written", (t) => {
  const home = ["js", `const s = hubLog().state(); const machine = s.slots["demo@t1"].machine; hubLog().append({ type: "stats.read", machine, stats: { ...s.stats?.[machine], home: "/home/someone" } });`];
  const r = drive(t, { facts: { items: [{ id: "go", kind: "work", text: "In {repo} ({slot}) on {branch} at {worktree}, {group}, for {issue}: {issue_title}; {machine}; {nope}; {who}.", options: { who: { choices: ["me"] }, repo: { choices: ["mine"] } } }] } }, [home, use("facts")]);
  ran(r, 1);
  assert.equal(toSlot(r)[0].split("\n")[1], "In mine (demo@t1) on t1 at /home/someone/.herdr/worktrees/demo/t1, Default, for demo#t1: Work; " + r.machine + "; {nope}; me.", "{worktree} a full path on its machine, which a script takes as it is");
});

test("{worktree} stays as written while its machine's home isn't known, never a path a script can't use", (t) => {
  const r = drive(t, { facts: { items: [{ id: "go", kind: "work", text: "At {worktree}." }] } }, [use("facts")]);
  ran(r, 0);
  assert.equal(toSlot(r)[0].split("\n")[1], "At {worktree}.");
});

test("a Script Step whose script waits for review waits too, never failing for it: it runs once the user approves, once however long it takes, its agent started for what follows, and fails once they decline", (t) => {
  const later = { items: [{ id: "later", kind: "script", text: "Later.", with: { script: "later" } }, { id: "after", kind: "work", text: "After." }] };
  const approved = drive(t, { later }, [use("later"), ["run", SLOT, "later/later"], ["agent", {}], ["watch"], scripts({ approve: { name: "later", hash: hash(LATER) } }), ["watch"], ["run", SLOT, "later/later"], ["watch"]]);
  ran(approved, 1);
  assert.equal(JSON.parse(approved.results[1].stdout).waiting, "review");
  assert.match(approved.results[2].stdout, /later\/later \(Later\.\) waits for the user to review the script later\./, "its agent is told on what, not that it runs");
  assert.deepEqual(approved.launched, [[SLOT, "later/later"], [SLOT, "later/later"]], "launched again once, after the approval");
  assert.equal(stateOf(approved, "later/later").state, "done");
  assert.match(toSlot(approved).at(-1), /^(?:Finished since your last Step:\n(?:- .*\n)+)?Your current Step, later\/after:/);
  const declined = drive(t, { later }, [use("later"), ["run", SLOT, "later/later"], scripts({ decline: "later" }), ["watch"], ["run", SLOT, "later/later"]]);
  assert.deepEqual(declined.launched, [[SLOT, "later/later"], [SLOT, "later/later"]]);
  assert.match(toSlot(declined).at(-1), /^Your current Step, later\/fix-1:\nlater\/later failed: There's no managed script later of demo/, "after the Scripts Feature's own word of the decline");
});

test("a reviewed Script Step taken up to run isn't launched again while it runs, nor taken up twice", (t) => {
  const later = { items: [{ id: "later", kind: "script", text: "Later.", with: { script: "later" } }] };
  const change = (c) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify(c)]];
  const r = drive(t, { later }, [use("later"), ["run", SLOT, "later/later"], scripts({ approve: { name: "later", hash: hash(LATER) } }), ["watch"], change({ taken: "later/later" }), ["watch"], ["watch"], ["run", SLOT, "later/later"]]);
  assert.deepEqual(r.launched, [[SLOT, "later/later"], [SLOT, "later/later"]], "a minute and more on, its run still going");
  assert.match(r.results[7].stderr, /later\/later is being run already/);
});

test("an Action Step runs one of the slot's bus types as the slot, closing with its answer: a message, a property, a push", (t) => {
  const r = drive(t, {
    acts: { items: [
      { id: "tell", kind: "action", text: "Tell the user.", with: { action: "message", to: "user", text: "Checks started." } },
      { id: "show", kind: "action", text: "Show it.", with: { action: "property", name: "checks", value: "running" } },
      { id: "push", kind: "action", text: "Push.", with: { action: "push" } },
      { id: "bad", kind: "action", text: "Nothing.", with: { action: "nope" } },
      { id: "end", kind: "work", text: "End." },
    ] },
  }, [use("acts"), ["run", SLOT, "acts/tell"], ["run", SLOT, "acts/show"], ["run", SLOT, "acts/push"], ["run", SLOT, "acts/bad"]]);
  assert.deepEqual(["tell", "show", "push"].map((a) => stateOf(r, `acts/${a}`).state), ["done", "done", "done"]);
  assert.deepEqual(r.sent.filter((m) => m.to === "user").map((m) => [m.from, m.message]), [[SLOT, "Checks started."]], "sent as the slot");
  assert.deepEqual(r.slots[SLOT].properties.items.map((p) => [p.name, p.value]), [["checks", "running"]]);
  assert.ok(r.pushed.includes("t1"), "its branch is on origin");
  assert.match(stateOf(r, "acts/push").note, /^Pushed t1 at /);
  assert.match(toSlot(r).at(-1), /^Your current Step, acts\/fix-1:\nacts\/bad failed: There's no type nope/);
});

test("a Lane marked to a slot runs in a new slot of the same repo on the same issue, given a Runbook from the Lane's Template; the Lane is done once that Runbook is", (t) => {
  const templates = {
    lead: { items: [{ id: "split", lanes: [{ id: "part", include: ["part"], to: "slot" }] }, { id: "wrap", kind: "work", text: "Wrap up." }] },
    part: { items: [{ id: "do", kind: "work", text: "Do the part." }] },
  };
  const other = "demo@t1-part";
  const r = drive(t, templates, [use("lead"), ["run", SLOT, "lead/split/part"], ["watch"], ["user", ["feature", "runbook", other, "--change", JSON.stringify({ close: "part/do" })]], ["watch"]]);
  ran(r, 1);
  assert.deepEqual(r.launched, [[SLOT, "lead/split/part"]]);
  assert.equal(r.slots[other].issue, "demo#t1", "a new slot of demo, on the same issue");
  assert.deepEqual(r.slots[other].runbook.sections[""].map((o) => o.add.include), [["part"]], "a Runbook holding part");
  assert.match(toSlot(r, other)[0], /^Your current Step, part\/do:\nDo the part\./, "told its first Step, which starts its agent");
  assert.deepEqual(r.results[2], [], "nothing while that slot works");
  assert.deepEqual(r.results[4], [[SLOT, { close: "lead/split/part" }]], "closed once its Runbook is done");
  assert.deepEqual([stateOf(r, "lead/split/part").state, stateOf(r, "lead/split/part").waiting], ["done", undefined]);
  assert.match(toSlot(r).at(-1), /^(?:Finished since your last Step:\n(?:- .*\n)+)?Your current Step, lead\/wrap:/);
});

test("a Step names an earlier one's result: a script's whole output, an action's answer and what the agent closed with, passed on as a later Step's arguments and text", (t) => {
  const r = drive(t, { chain: { items: [
    { id: "first", kind: "script", text: "First.", with: { script: "show", args: ["a", "b"] } },
    { id: "second", kind: "script", text: "Second.", with: { script: "show", args: ["{first.result}", "c"] } },
    { id: "ask", kind: "work", text: "Say a number." },
    { id: "tell", kind: "work", text: "Got {ask.result} after {second.result}." },
  ] } }, [use("chain"), ["run", SLOT, "chain/first"], ["run", SLOT, "chain/second"], ["agent", { close: true, result: "42" }]]);
  ran(r, 3);
  assert.equal(stateOf(r, "chain/first").result, "key [API_KEY] args a,b");
  assert.equal(stateOf(r, "chain/second").result, "key [API_KEY] args key [API_KEY] args a,b,c");
  assert.match(r.results[3].stdout, /^Your current Step, chain\/tell:\nGot 42 after key \[API_KEY\] args key \[API_KEY\] args a,b,c\./);
});

test("Coordinator's land Runbook: the agent closes its summary with it as the result, the user approves landing on a gated issue (skipped on a free one), an Action Step lands the branch with that summary, then landed's settle closes the issue", (t) => {
  const steps = (r) => Object.fromEntries(Object.entries(r.slots[SLOT].runbook.states).map(([k, v]) => [k, v.state]));
  const gated = drive(t, SHIPPED, [use("land"), ["agent", { close: true, result: "Adds work.txt." }], ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ close: "land/approve" })]], ["run", SLOT, "land/go"], ["run", SLOT, "land/landed/settle"]], { work: "hello" });
  ran(gated, 3);
  ran(gated, 4);
  assert.deepEqual(gated.launched, [[SLOT, "land/go"], [SLOT, "land/landed/settle"]], "the landing runs once the user approves, not before, and landed's settle once it has landed");
  assert.deepEqual(steps(gated), { "land/summary": "done", "land/approve": "done", "land/go": "done", "land/landed/settle": "done" }, "a slot with no lead neither tells nor finishes: their ifs skip them");
  assert.match(stateOf(gated, "land/go").note, /^Landed demo@t1 at [0-9a-f]+/);
  assert.equal(stateOf(gated, "land/landed/settle").note, "demo#t1 is closed: demo@t1 landed it.");
  assert.equal(gated.issue.state, "closed", "landing for good closes its issue, by its settle Step");
  assert.match(gated.results[1].stdout, /^Nothing in your Runbook is yours to do now\. Where it stands:\n- land\/approve \(Land .*\) waits for the user to press Land\.\nEnd your turn/m, "says what it waits on and whom, never leaving the agent to guess");
  const told = toSlot(gated);
  assert.match(told.at(-3), /^Finished since your last Step:\n- land\/approve \(.*\) finished: the user closed it\nNothing in your Runbook is yours to do now\. Where it stands:\n- Coordinator is running land\/go/, "told as the user closes a task, with what runs now");
  assert.match(told.at(-2), /^Finished since your last Step:\n- land\/go \(.*\) finished: Landed demo@t1 at [0-9a-f]+.*\nNothing in your Runbook is yours to do now\. Where it stands:\n- Coordinator is running land\/landed\/settle/s);
  assert.match(told.at(-1), /^Finished since your last Step:\n- land\/landed\/settle \(.*\) finished: demo#t1 is closed: demo@t1 landed it\.\nYour Runbook is done\.\nAnything left goes in your Runbook, never a question in chat: committed work not landed yet is the land Runbook .*what you'd ask the user is a Wait for them/s, "and as what Coordinator ran finishes, how it went, never twice, then what to do with what's left: never ask in chat");
  assert.match(toSlot(gated).find((m) => m.includes("land/summary")) ?? "", /Say what this landing changes/);
  const free = drive(t, SHIPPED, [use("land"), ["agent", { close: true, result: "Adds work.txt." }], ["run", SLOT, "land/go"], ["run", SLOT, "land/landed/settle"]], { work: "hello", leash: "free" });
  ran(free, 2);
  assert.equal(stateOf(free, "land/approve").state, undefined, "a free issue lands without asking: its if skips the approval, never begun");
  assert.match(stateOf(free, "land/go").note, /^Landed demo@t1 at /);
  assert.equal(free.issue.state, "closed");
  const piece = drive(t, SHIPPED, [use("land"), ["agent", { change: { choose: "land/go", option: "more", value: "true", why: "more to do" } }], ["agent", { close: true, result: "Adds work.txt." }], ["run", SLOT, "land/go"]], { work: "hello", leash: "free" });
  ran(piece, 3);
  assert.match(stateOf(piece, "land/go").note, /^Landed demo@t1 at /);
  assert.deepEqual(piece.launched, [[SLOT, "land/go"]], "a piece of the work, its Option more chosen, runs nothing of landed");
  assert.notEqual(piece.issue.state, "closed", "and leaves its issue open");
  for (const r of [gated, free, piece]) assert.ok(!r.sent.some((m) => /still open/.test(m.message)), "nothing said of an issue settled, or left open on purpose");
});

test("go waits for the landing itself: a landing waiting for its Turn leaves go waiting, closed once it has landed; one taken out of the Landing Queue fails go, a fix Step for the agent", (t) => {
  const held = `hubLog().append({ type: "watch.put", kind: "queues", key: "demo", value: { turn: { slot: "demo@lead", since: new Date().toISOString(), step: "landing", pid: process.pid, land: {} }, waiting: [] } });`;
  const landing = (state) => `(await import(mod + "/worker/records.js")).writeSlot("demo@t1", { landing: { method: "push", state: "${state}", at: new Date(Date.now() + 1000).toISOString() } });`;
  const calls = [use("land"), ["agent", { close: true, result: "Adds work.txt." }], ["js", held], ["run", SLOT, "land/go"], ["watch"]];
  const r = drive(t, SHIPPED, [...calls, ["js", landing("landed")], ["watch"]], { work: "hello", leash: "free", led: true });
  ran(r, 3);
  assert.deepEqual(JSON.parse(r.results[3].stdout), { address: "land/go", waiting: { landing: true } }, "in line behind demo@lead: go waits");
  assert.deepEqual(r.results[4], [], "nothing to close while it waits");
  assert.deepEqual(r.results[6], [[SLOT, { close: "land/go" }]], "closed once it has landed");
  assert.equal(stateOf(r, "land/go").state, "done");
  assert.deepEqual(r.launched.map(([, a]) => a), ["land/go", "land/landed/settle"], "then landed runs");
  const out = drive(t, SHIPPED, [...calls, ["js", landing("withdrawn")], ["watch"]], { work: "hello", leash: "free", led: true });
  assert.deepEqual(out.results[6], [[SLOT, { fail: "land/go", why: "it was taken out of its Landing Queue" }]]);
  assert.match(toSlot(out).at(-1), /Your current Step, land\/fix-\d+:\nland\/go failed: it was taken out of its Landing Queue\./, "the agent lands again after it");
});

// The slot's agent at `address`, as herdr-core and State's agents show it, `status` (working, idle, done).
const agentIs = (status, address = "t9") => ["js", `const { homedir } = await import("node:os"); const fs = await import("node:fs");
  const file = homedir() + "/.fake-hc.json"; const s = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { machines: [] };
  s.terminals = [...(s.terminals ?? []).filter((x) => x.address !== "${address}"), { address: "${address}", labels: {}, state: "live", status: "${status}", typed: s.terminals?.find((x) => x.address === "${address}")?.typed }];
  fs.writeFileSync(file, JSON.stringify(s));
  hubLog().append({ type: "agents.read", agents: { "demo@t1": { machine: hubLog().state().hub.self, address: "${address}", status: "${status}" } } });
  return s.terminals.find((x) => x.address === "${address}").typed ?? [];`];

test("Coordinator's error Runbook, one Goal per error: the agent fixes the first, its conversation is cleared only once its turn ends, then it's handed the next", (t) => {
  const error = (id) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ event: "error", for: id })]];
  const r = drive(t, SHIPPED, [
    ["user", ["issue", "new", "t2", "Other", "--repos", "demo"]],
    error("demo#t1"), error("demo#t2"), error("demo#t1"),
    agentIs("working"),
    ["agent", { close: true, note: "Fixed and landed." }],
    ["run", SLOT, "error/clear"], ["watch"],
    agentIs("done"), ["watch"], ["run", SLOT, "error/clear"], agentIs("done"),
  ], { leash: "free", hc: true });
  assert.deepEqual(r.slots[SLOT].runbook.sections[""].map((x) => [x.add.id, x.add.issue]), [["error", "t1"], ["error-2", "t2"]], "a Goal per error, in order; the one held unfinished not added again");
  assert.match(toSlot(r)[0], /^Your current Step, error\/fix:\nA new error from Coordinator's error logs is yours: demo#t1, Work\./, "the first error's fix handed");
  ran(r, 6);
  assert.deepEqual(JSON.parse(r.results[6].stdout), { address: "error/clear", waiting: { clear: true } }, "its agent still works: clear waits");
  assert.deepEqual(r.results[7], [], "nothing while it works");
  assert.deepEqual(r.results[8], [], "nothing typed yet");
  ran(r, 10);
  assert.deepEqual(r.results[11], ["/clear"], "typed once its turn ended");
  assert.equal(stateOf(r, "error/clear").state, "done");
  assert.deepEqual(r.launched.map(([, a]) => a), ["error/clear", "error/clear"], "begun, then run again once its turn ended");
  assert.match(toSlot(r).at(-1), /Your current Step, error-2\/fix:\nA new error from Coordinator's error logs is yours: demo#t2, Other\./, "then the next error's fix handed");
  assert.equal(r.slots[SLOT].issue, "demo#t2", "the slot's issue follows its Goal");
});

test("Coordinator's rescue Runbook tells the group's lead of a follower's stuck checkout, else the user, then hands the agent sorting it out; never the change Runbook", (t) => {
  const rescue = ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ event: "rescue", for: "demo#t1" })]];
  const led = drive(t, SHIPPED, [rescue, ["run", SLOT, "rescue/tell-lead"]], { leash: "free", led: true });
  ran(led, 1);
  assert.deepEqual(led.launched.map(([, a]) => a), ["rescue/tell-lead"], "a follower's lead told, never the user");
  assert.deepEqual(toSlot(led, "demo@lead"), ["Work: demo@t1 sorts it out in demo#t1, which says what was moved."]);
  assert.match(toSlot(led).at(-1), /Your current Step, rescue\/sort:\nRead demo#t1/);
  assert.ok(!Object.keys(led.slots[SLOT].runbook.states).some((a) => a.startsWith("change")), "rescue in place of start");
  const alone = drive(t, SHIPPED, [rescue, ["run", SLOT, "rescue/tell-user"]], { leash: "free" });
  ran(alone, 1);
  assert.deepEqual(alone.launched.map(([, a]) => a), ["rescue/tell-user"]);
  assert.deepEqual(toSlot(alone, "user"), ["Work: demo@t1 sorts it out in demo#t1, which says what was moved."]);
});

test("a one-off follower's landing for good: landed tells its lead and closes the slot completely; a Kept Follower does neither", (t) => {
  const calls = [use("land"), ["agent", { close: true, result: "Adds work.txt." }], ["run", SLOT, "land/go"], ["run", SLOT, "land/landed/settle"]];
  const r = drive(t, SHIPPED, [...calls, ["run", SLOT, "land/landed/tell"], ["run", SLOT, "land/landed/finish"]], { work: "hello", leash: "free", led: true });
  for (const i of [2, 3, 4, 5]) ran(r, i);
  assert.deepEqual(r.launched.map(([, a]) => a), ["land/go", "land/landed/settle", "land/landed/tell", "land/landed/finish"]);
  assert.deepEqual(toSlot(r, "demo@lead"), ["demo@t1 landed demo#t1: demo#t1 is closed: demo@t1 landed it. A one-off follower closes once it has landed and its Runbook holds nothing more."], "its lead told, by the tell Step, from the follower");
  assert.equal(r.slots[SLOT], undefined, "finish closed the slot: out of State");
  assert.ok(r.slots["demo@lead"], "its lead stays");
  assert.equal(r.issue.state, "closed");
  const kept = drive(t, SHIPPED, calls, { work: "hello", leash: "free", led: true, keep: true });
  assert.deepEqual(kept.launched.map(([, a]) => a), ["land/go", "land/landed/settle"], "a Kept Follower's ifs skip tell and finish");
  assert.ok(kept.slots[SLOT], "so it stays");
  assert.deepEqual(toSlot(kept, "demo@lead"), []);
});

test("a one-off follower whose Runbook holds more as it lands says it stays open for it, never that it closes, and stays", (t) => {
  const more = ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ add: { id: "more", kind: "work", text: "More." } })]];
  const r = drive(t, SHIPPED, [use("land"), more, ["agent", { close: true, result: "Adds work.txt." }], ["run", SLOT, "land/go"], ["run", SLOT, "land/landed/settle"], ["run", SLOT, "land/landed/tell"], ["run", SLOT, "land/landed/finish"]], { work: "hello", leash: "free", led: true });
  for (const i of [3, 4, 5, 6]) ran(r, i);
  assert.deepEqual(toSlot(r, "demo@lead"), ["demo@t1 landed demo#t1: demo#t1 is closed: demo@t1 landed it. It stays open for what its Runbook still holds: more. A one-off follower closes once it has landed and its Runbook holds nothing more."]);
  assert.equal(stateOf(r, "more").state, "running", "it stays, on what's left");
});

test("a landing for good whose Runbook settles nothing says its issue is still open as its Goal ends: to its agent, and to its lead, else the user", (t) => {
  const bare = { ...SHIPPED, land: { items: SHIPPED.land.items.filter((x) => x.id !== "landed") } };
  const calls = [use("land"), ["agent", { close: true, result: "Adds work.txt." }], ["run", SLOT, "land/go"], ["agent", {}]];
  const open = /You landed demo#t1 for good, but it's still open/;
  const heard = (r, to) => r.sent.filter((m) => m.to === to && /demo#t1/.test(m.message)).map((m) => [m.from, m.message]);
  const said = [["coordinator", "demo@t1 landed demo#t1 for good, but it's still open: no Step of its Runbook settled it. Close it if it's done."]];
  const led = drive(t, bare, calls, { work: "hello", leash: "free", led: true });
  ran(led, 2);
  assert.notEqual(led.issue.state, "closed");
  assert.match(toSlot(led).at(-1), open);
  assert.match(led.results[3].stdout, open, "and each time it reads its Runbook done");
  assert.deepEqual(heard(led, "demo@lead"), said, "its lead told once");
  assert.deepEqual(heard(led, "user"), []);
  const alone = drive(t, bare, calls, { work: "hello", leash: "free" });
  assert.deepEqual(heard(alone, "user"), said);
});

test("a Wait on a document's approval: the document its Step names (an earlier Step's result) is put before the user for review as the Wait begins, and the Wait closes once they approve it", (t) => {
  const r = drive(t, SHIPPED, [
    use("plan"),
    ["bus", "doc", { name: "store-design", title: "Store design", path: planAt("The design.") }],
    ["agent", { close: true, result: "store-design" }],
    ["user", ["plan", "approve", "store-design", "--issue", "demo#t1", "--json"]],
    ["watch"],
  ]);
  for (const i of [1, 2, 3]) assert.equal(r.results[i].code ?? 0, 0, JSON.stringify(r.results[i]));
  assert.equal(stateOf(r, "plan/approve").state, "done", "closed once approved");
  const asked = r.results[2].stdout;
  assert.match(asked, /Nothing in your Runbook is yours to do now/, "the agent waits");
  assert.match(asked, /- plan\/approve \(.*\) waits for the user to approve the document store-design\./, "and what on");
  assert.match(asked, /If the user approves it in your own session, in words, record it with `approved` \(the document, the version they read, their words\)/, "and how to record an approval given in its session");
  assert.ok(!toSlot(r).some((m) => /is approved/.test(m)), "told only its next Step, by the Runbook, never what an approval means");
  const other = drive(t, SHIPPED, [use("plan"), ["agent", { close: true, result: "nope" }]]);
  assert.match(stateOf(other, "plan/approve").failed?.[0]?.why ?? "", /No document nope on demo#t1/, "a document that isn't there fails the Wait, a fix Step for the agent");
});

test("an agent puts a document before the user only by its Runbook's Wait on it: `plan` isn't on its bus, and a Wait for the issue's plan can't be added", (t) => {
  const r = drive(t, SHIPPED, [
    use("plan"),
    ["bus", "doc", { name: "store-design", title: "Store design", path: planAt("The design.") }],
    ["bus", "plan", { document: "store-design" }],
    ["agent", { change: { add: { id: "old", kind: "wait", text: "Waits on the issue's plan.", with: { for: "plan" } } } }],
  ]);
  assert.notEqual(r.results[2].code ?? 0, 0, JSON.stringify(r.results[2]));
  assert.match(r.results[2].stderr ?? r.results[2].error ?? "", /plan/, "no such type for an agent");
  assert.notEqual(r.results[3].code ?? 0, 0, JSON.stringify(r.results[3]));
  assert.match(r.results[3].stderr, /Step old: A Wait Step's with is/, "a Wait for the issue's plan is refused, naming the form");
  assert.deepEqual(r.issue.plans ?? [], [], "nothing was put before the user");
});

test("an agent publishes a document only from a Step: with none running it's refused; on a Work Step it's noted there; while its Runbook's Wait waits on one, only that one is republished", (t) => {
  const none = drive(t, SHIPPED, [["bus", "doc", { name: "loose", title: "Loose", html: "<!DOCTYPE html><p>Loose.</p>" }]]);
  assert.notEqual(none.results[0].code ?? 0, 0, JSON.stringify(none.results[0]));
  assert.match(none.results[0].stderr, /Publish a document from a Step of your Runbook/);
  const r = drive(t, SHIPPED, [
    use("plan"),
    ["bus", "doc", { name: "store-design", title: "Store design", path: planAt("The design.") }],
    ["agent", { close: true, result: "store-design" }],
    ["bus", "doc", { name: "store-design", title: "Store design", path: planAt("Revised.") }],
    ["bus", "doc", { name: "aside", title: "Aside", html: "<!DOCTYPE html><p>Aside.</p>" }],
  ]);
  for (const i of [1, 2, 3]) assert.equal(r.results[i].code ?? 0, 0, JSON.stringify(r.results[i]));
  assert.deepEqual(stateOf(r, "plan/write").docs, ["store-design"], "noted on the Step that published it");
  assert.equal(stateOf(r, "plan/approve").state, "running", "its Wait shows it as it's revised");
  assert.match(r.results[4].stderr, /Publish a document from a Step of your Runbook/, "no other document while only a Wait runs");
});

test("a Replace Step is handed to the agent as what's wanted and how to replace it, here and in the Runbook it came from; what it adds after it comes next", (t) => {
  const templates = { ...SHIPPED, deploy: { items: [{ id: "ship", kind: "replace", text: "a script that ships {repo}" }, { id: "after", kind: "work", text: "After." }] } };
  const r = drive(t, templates, [
    use("deploy"),
    ["agent", { change: { add: { kind: "work", text: "Run the ship script." }, after: "deploy/ship" } }],
    ["agent", { close: true }],
  ]);
  const handed = toSlot(r).find((m) => m.includes("deploy/ship")) ?? r.results[0].stdout ?? "";
  assert.match(handed, /Replace this task with what fits it: a script that ships demo/);
  assert.match(handed, /in deploy, the Runbook it came from \(`runbooks` with apply "deploy"/);
  assert.match(r.results[2].stdout, /Run the ship script\./, "what it added comes next");
});

test("on a gated issue a Runbook lands only after the user approved it: an Action Step running land with no Wait for the user before it, or after one the agent skipped, is refused; on a free one it lands", (t) => {
  const sneaky = { ...SHIPPED, ship: { items: [{ id: "go", kind: "action", text: "Land.", with: { action: "land", summary: "Sneaky." } }] } };
  const none = drive(t, sneaky, [use("ship"), ["run", SLOT, "ship/go"]], { work: "hello" });
  assert.match(stateOf(none, "ship/go").failed?.[0]?.why ?? "", /land runs on a gated issue only after the user approves it/);
  const skipped = drive(t, SHIPPED, [use("land"), ["agent", { change: { skip: "land/approve" } }], ["agent", { close: true, result: "Adds work.txt." }], ["run", SLOT, "land/go"]], { work: "hello" });
  assert.match(stateOf(skipped, "land/go").failed?.[0]?.why ?? "", /only after the user approves it/, "a Wait the agent skipped isn't the user's approval");
  const free = drive(t, sneaky, [use("ship"), ["run", SLOT, "ship/go"]], { work: "hello", leash: "free" });
  assert.match(stateOf(free, "ship/go").note ?? "", /^Landed demo@t1 at /);
});

test("on a gated issue the user's approval of its plan, by a Wait on that document earlier in the slot's Runbooks, lets a later Action Step land with no Wait of its own; one the agent skipped, or a plan republished since, doesn't", (t) => {
  const once = { ...SHIPPED, once: { items: [{ id: "plan", include: ["plan"] }, { id: "build", kind: "work", text: "Build it." }, { id: "go", kind: "action", text: "Land.", with: { action: "land", summary: "Built it." } }] } };
  const doc = (text) => ["bus", "doc", { name: "model", title: "Model", path: planAt(text) }];
  const start = [use("once"), doc("The model."), ["user", ["plan", "model", "--issue", "demo#t1"]]];
  const approved = drive(t, once, [...start, ["agent", { close: true, result: "model" }], ["user", ["plan", "approve", "model", "--issue", "demo#t1", "--json"]], ["watch"], ["agent", { close: true }], ["run", SLOT, "once/go"]], { work: "hello" });
  assert.equal(stateOf(approved, "once/plan/approve").state, "done");
  assert.match(stateOf(approved, "once/go").note ?? "", /^Landed demo@t1 at /, JSON.stringify(stateOf(approved, "once/go")));
  const skipped = drive(t, once, [...start, ["agent", { change: { skip: "once/plan/approve", why: "Not needed." } }], ["agent", { close: true, result: "model" }], ["agent", { close: true }], ["run", SLOT, "once/go"]], { work: "hello" });
  assert.equal(stateOf(skipped, "once/plan/approve").state, "skipped");
  assert.match(stateOf(skipped, "once/go").failed?.[0]?.why ?? "", /only after the user approves it/, "a Wait the agent skipped isn't the user's approval");
  const changed = drive(t, once, [...start, ["agent", { close: true, result: "model" }], ["user", ["plan", "approve", "model", "--issue", "demo#t1", "--json"]], ["watch"], doc("More than the plan said."), ["agent", { close: true }], ["run", SLOT, "once/go"]], { work: "hello" });
  assert.equal(stateOf(changed, "once/plan/approve").state, "done");
  assert.match(stateOf(changed, "once/go").failed?.[0]?.why ?? "", /only after the user approves it/, "a plan republished after its approval isn't what the user approved");
});

test("on a gated issue a landing refused for a private name, once fixed, lands only after the user approves it again: neither a Wait nor a plan approved before counts", (t) => {
  const listed = ["js", `(await import(mod + "/worker/secrets-store.js")).change("demo", { PRIVATE_NAMES: "zorblax" }); (await import(mod + "/worker/repo-settings.js")).set("demo", { private_names: true });
    const { execSync } = await import("node:child_process"); const { homedir } = await import("node:os"); execSync("echo Zorblax > n.txt && git add n.txt && git commit -qm n", { cwd: homedir() + "/.herdr/worktrees/demo/t1" });`];
  const fixed = ["js", `const { execSync } = await import("node:child_process"); const { homedir } = await import("node:os"); execSync("git reset -q --hard HEAD^", { cwd: homedir() + "/.herdr/worktrees/demo/t1" });`];
  const user = (change) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify(change)]];
  const r = drive(t, SHIPPED, [listed, use("land"), ["agent", { close: true, result: "Adds work.txt." }], user({ close: "land/approve" }), ["run", SLOT, "land/go"], fixed, ["agent", { close: true }], ["run", SLOT, "land/go"],
    ["agent", { change: { add: { id: "again", kind: "wait", text: "Land it as fixed.", with: { for: "user" } }, after: "land/fix-2" } }], ["agent", { close: true }], user({ close: "land/again" }), ["run", SLOT, "land/go"]], { work: "hello" });
  assert.match(r.results[4].stdout, /it holds private names .*\\n- n\.txt, line 1/);
  assert.match(r.results[7].stdout, /refused for a private name after the user approved it.*put a new Wait for the user before land\/go/);
  ran(r, 8);
  assert.match(stateOf(r, "land/go").note ?? "", /^Landed demo@t1 at /, JSON.stringify(r.results.slice(8).map((x) => [x.code, x.stderr, x.stdout.slice(0, 200)])));
  assert.doesNotMatch(JSON.stringify([r.results, r.sent, r.slots]), /zorblax/i);
  const once = { ...SHIPPED, once: { items: [{ id: "plan", include: ["plan"] }, { id: "go", kind: "action", text: "Land.", with: { action: "land", summary: "Built it." } }] } };
  const planned = drive(t, once, [listed, use("once"), ["bus", "doc", { name: "model", title: "Model", path: planAt("The model.") }], ["agent", { close: true, result: "model" }], ["user", ["plan", "approve", "model", "--issue", "demo#t1", "--json"]], ["watch"], ["run", SLOT, "once/go"], fixed, ["agent", { close: true }], ["run", SLOT, "once/go"]], { work: "hello" });
  assert.match(stateOf(planned, "once/go").failed?.at(-1)?.why ?? "", /refused for a private name after the user approved it/);
});

test("a Wait on a document the user approved before it began closes, when that approval is of the document as it stands; one republished since waits", (t) => {
  const early = drive(t, SHIPPED, [
    use("plan"),
    ["bus", "doc", { name: "model", title: "Model", path: planAt("The model.") }],
    ["user", ["plan", "model", "--issue", "demo#t1"]],
    ["user", ["plan", "approve", "model", "--issue", "demo#t1", "--json"]],
    ["agent", { close: true, result: "model" }],
    ["watch"],
  ]);
  assert.equal(stateOf(early, "plan/approve").state, "done", "approved while the agent iterated, before the Wait began");
  const changed = drive(t, SHIPPED, [
    use("plan"),
    ["bus", "doc", { name: "model", title: "Model", path: planAt("The model.") }],
    ["user", ["plan", "model", "--issue", "demo#t1"]],
    ["user", ["plan", "approve", "model", "--issue", "demo#t1", "--json"]],
    ["bus", "doc", { name: "model", title: "Model", path: planAt("Changed since.") }],
    ["agent", { close: true, result: "model" }],
    ["watch"],
  ]);
  assert.equal(stateOf(changed, "plan/approve").state, "running", "republished after the approval: the user hasn't approved what's there now");
});

test("a document republished after its approval, its next version, loses it, so the user approves what's there now and the Wait closes", (t) => {
  const steps = [
    use("plan"),
    ["bus", "doc", { name: "model", title: "Model", path: planAt("The model.") }],
    ["agent", { close: true, result: "model" }],
    ["user", ["plan", "approve", "model", "--issue", "demo#t1", "--json"]],
    ["bus", "doc", { name: "model", title: "Model", path: planAt("Changed since.") }],
    ["watch"],
  ];
  const before = drive(t, SHIPPED, steps);
  assert.equal(before.issue.plans.find((p) => p.target === "model").approved, null, "a republish clears the approval of what was there before");
  const byUser = drive(t, SHIPPED, [...steps, ["user", ["plan", "approve", "model", "--issue", "demo#t1", "--version", "2", "--json"]], ["watch"]]);
  ran(byUser, 6);
  assert.equal(stateOf(byUser, "plan/approve").state, "done");
  const inSession = drive(t, SHIPPED, [...steps, ["bus", "approved", { plan: "model", version: 2, words: "yes" }], ["watch"]]);
  ran(inSession, 6);
  assert.equal(stateOf(inSession, "plan/approve").state, "done");
});

test("a plan a slot published for another issue: from a slot on issue y, `doc` republishes it on its Wait's issue x and `approved` records the user's words there, closing that Wait", (t) => {
  const templates = { ...SHIPPED, ask: { items: [{ id: "ok", kind: "wait", text: "Confirm.", with: { for: "user" } }] } };
  const r = drive(t, templates, [
    ["user", ["issue", "new", "t2", "Planned", "--repos", "demo"]],
    ["agent", { change: { use: "plan", for: "demo#t2" } }],
    ["bus", "doc", { name: "model", title: "Model", path: planAt("The model.") }],
    ["agent", { close: true, result: "model" }],
    ["agent", { change: { use: "ask", for: "demo#t1", next: true } }],
    ["js", "return hubLog().state().slots['demo@t1'].issue"],
    ["bus", "doc", { name: "model", title: "Model", path: planAt("Revised.") }],
    ["bus", "approved", { plan: "model", version: 2, words: "Yes, that's it." }],
    ["watch"],
  ]);
  for (const i of [1, 2, 3, 4]) ran(r, i);
  assert.equal(r.results[5], "demo#t1", "the slot is on another issue");
  ran(r, 6);
  assert.match(r.results[6].stdout, /^Published model on demo#t2, version 2/, "republished on its Wait's issue");
  ran(r, 7);
  assert.equal(stateOf(r, "plan/approve").state, "done", "the Wait closed on the approval");
  assert.equal(stateOf(r, "ask/ok").state, "running");
});

test("a slot takes Goals only for its own repo's issues: a Runbook added for another repo's is refused, by its agent or an event, adding nothing", (t) => {
  const r = drive(t, SHIPPED, [
    ["agent", { change: { use: "plan", for: "other#t1", next: true } }],
    ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ event: "start", for: "other#t1" })]],
    ["js", "return hubLog().state().slots['demo@t1'].plugins?.runbook?.sections ?? {}"],
    ["agent", { change: { use: "plan", for: "demo#t1" } }],
  ]);
  for (const i of [0, 1]) {
    assert.notEqual(r.results[i].code, 0);
    assert.match(r.results[i].stderr, /other#t1 is other's issue: a slot takes Goals only for its own repo's issues, and demo@t1 works in demo/);
  }
  assert.deepEqual(r.results[2], {}, "nothing added");
  ran(r, 3);
});

test("a document name a slot could mean on two issues (a Wait on it for one, the Work Step it's on for another) is refused until the agent names the issue with slug", (t) => {
  const r = drive(t, SHIPPED, [
    ["user", ["issue", "new", "t2", "Planned", "--repos", "demo"]],
    ["user", ["issue", "new", "t3", "Also planned", "--repos", "demo"]],
    ["agent", { change: { use: "plan", for: "demo#t2" } }],
    ["bus", "doc", { name: "model", title: "Model", path: planAt("The model.") }],
    ["agent", { close: true, result: "model" }],
    ["agent", { change: { use: "plan", for: "demo#t3", next: true } }],
    ["bus", "doc", { name: "model", title: "Model", path: planAt("Another.") }],
    ["bus", "doc", { slug: "t3", name: "model", title: "Model", path: planAt("Another.") }],
    ["bus", "approved", { plan: "model", version: 1, words: "Yes." }],
    ["watch"],
  ]);
  for (const i of [2, 3, 4, 5]) ran(r, i);
  assert.notEqual(r.results[6].code, 0);
  assert.match(r.results[6].stderr, /model could be on demo#t2 or demo#t3: name its issue with slug/);
  ran(r, 7);
  assert.match(r.results[7].stdout, /^Published model on demo#t3, version 1/);
  ran(r, 8);
  assert.equal(stateOf(r, "plan/approve").state, "done", "approved on t2, the issue its Wait is for");
});

test("an agent never asks the user in chat: its brief says what it would ask goes in its Runbook (the land Runbook, or a question), and a Runbook done says how", async () => {
  const { brief } = await import("../mods/coordinator/shared/shared.js");
  const { AFTER_DONE } = await import("../mods/coordinator/shared/feature-runbook.js");
  const said = brief("demo", "t1");
  assert.match(said, /Never ask the user in chat whether to do something, or to choose: what you'd ask goes in your Runbook/);
  assert.match(said, /landing is the land Runbook, `step` with change \{ use: "land" \}; anything else a question/);
  assert.match(AFTER_DONE, /^Anything left goes in your Runbook, never a question in chat/);
  assert.match(AFTER_DONE, /a Wait for them \(`step` with change \{ add: \{ kind: "wait"/);
});

test("the brief keeps who an agent is and the bus, and leaves how to plan, approve, land and rebase to its Runbook's Steps", async () => {
  const { brief } = await import("../mods/coordinator/shared/shared.js");
  const said = brief("demo", "t1");
  assert.match(said, /Landing: your Runbook lands your work, never you; its Steps say what to do\./);
  assert.match(said, /git push and gh's writes are refused you/, "how its work reaches GitHub stays");
  assert.ok(!/`approved`/.test(said), "recording an approval in words is the document Wait's to say");
  assert.ok(!/rebase only when told/.test(said), "rebasing is the landing's fix Step's to say");
  assert.ok(!/Landing Queue/.test(said) && !/To land again/.test(said), "how landing works is the land Runbook's");
});

test("a slot's issue is the Goal its agent's running Work Step is in, never another Goal's running Wait: doc publishes there", (t) => {
  const r = drive(t, SHIPPED, [
    ["user", ["issue", "new", "t2", "Other", "--repos", "demo"]],
    ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ use: "plan", for: "demo#t1" })]],
    ["bus", "doc", { name: "store-design", title: "Store design", path: planAt("The design.") }],
    ["agent", { close: true, result: "store-design" }],
    ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ use: "plan", for: "demo#t2", next: true })]],
    ["js", `const { goalIssueOf } = await import(mod + "/shared/feature-runbook.js"); return goalIssueOf(hubLog().state(), "demo@t1");`],
    ["bus", "doc", { name: "other-design", title: "Other design", path: planAt("Another.") }],
    ["js", `const s = hubLog().state(); return ["t1", "t2"].map((i) => Object.keys(s.docs?.demo?.[i] ?? {}));`],
  ]);
  assert.equal(stateOf(r, "plan/approve").state, "running", "the first Goal waits on its document");
  assert.equal(stateOf(r, "plan-2/write").state, "running", "the agent is on the second's");
  assert.equal(r.results[5], "demo#t2");
  assert.equal(r.slots[SLOT].issue, "demo#t2");
  assert.equal(r.results[6].code ?? 0, 0, JSON.stringify(r.results[6]));
  assert.deepEqual(r.results[7], [["store-design"], ["other-design"]], "doc published on the issue of the Goal the agent is on");
});

test("a document Wait that fails as it begins has its fix Step begun and handed to the agent in the same answer", (t) => {
  const r = drive(t, SHIPPED, [use("plan"), ["agent", { close: true, result: "nope" }]]);
  assert.match(stateOf(r, "plan/approve").failed?.[0]?.why ?? "", /No document nope on demo#t1/);
  assert.equal(stateOf(r, "plan/fix-1").state, "running", "its fix Step begun");
  assert.match(r.results[1].stdout, /Your current Step, plan\/fix-1:\nplan\/approve failed: .*No document nope on demo#t1/, "and handed in the answer to the agent's close");
});

const useFor = (template, issue) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify({ use: template, for: issue })]];

test("two plan Goals queued: closing the first's write hands the agent the second's while the first waits, the slot's issue following; the first still closes on the user's approval", (t) => {
  const r = drive(t, SHIPPED, [
    ["user", ["issue", "new", "t2", "Other", "--repos", "demo"]],
    useFor("plan", "demo#t1"),
    useFor("plan", "demo#t2"),
    ["bus", "doc", { name: "first", title: "First", path: planAt("The first.") }],
    ["agent", { close: true, result: "first" }],
    ["js", `const s = hubLog().state(); return [s.slots["demo@t1"].issue, s.slots["demo@t1"].plugins.runbook.states];`],
    ["user", ["plan", "approve", "first", "--issue", "demo#t1", "--json"]],
    ["watch"],
  ]);
  for (const i of [1, 2, 3, 4, 6]) assert.equal(r.results[i].code ?? 0, 0, JSON.stringify(r.results[i]));
  assert.match(r.results[4].stdout, /^Your current Step, plan-2\/write:/, "handed in the answer to its close");
  const [issue, states] = r.results[5];
  assert.equal(issue, "demo#t2");
  assert.equal(states["plan/approve"].state, "running");
  assert.equal(states["plan-2/write"].state, "running");
  assert.deepEqual(r.results[7], [[SLOT, { close: "plan/approve" }]]);
  assert.equal(stateOf(r, "plan/approve").state, "done");
  assert.match(toSlot(r).at(-1), /- plan\/approve \(.*\) finished: its wait is over\nYour current Step, plan-2\/write:/, "told, and still on the second");
});

test("a landing is recorded on its own Goal's issue, whatever issue the slot is on as it lands, straight away or once its Turn comes", (t) => {
  const other = `(await import(mod + "/worker/records.js")).writeSlot("demo@t1", { issue: "demo#t2" });`;
  const start = [["user", ["issue", "new", "t2", "Other", "--repos", "demo"]], useFor("land", "demo#t1"), ["agent", { close: true, result: "Adds work.txt." }], ["js", other]];
  const landing = ["js", `const s = hubLog().state(); return [s.slots["demo@t1"].landing, s.changes?.demo ?? s.changes];`];
  const r = drive(t, SHIPPED, [...start, ["run", SLOT, "land/go"], landing], { work: "hello", leash: "free" });
  ran(r, 4);
  assert.equal(r.results[5][0].state, "landed", JSON.stringify(r.results[4]));
  assert.equal(r.results[5][0].issue, "demo#t1");

  const held = `hubLog().append({ type: "watch.put", kind: "queues", key: "demo", value: { turn: { slot: "demo@lead", since: new Date().toISOString(), step: "landing", pid: process.pid, land: {} }, waiting: [] } });`;
  const turn = `const q = hubLog().state().queues.demo; hubLog().append({ type: "watch.put", kind: "queues", key: "demo", value: { turn: { slot: q.waiting[0].slot, land: q.waiting[0].land, since: new Date().toISOString(), step: "landing", pid: null }, waiting: [] } });`;
  const queued = drive(t, SHIPPED, [...start, ["js", held], ["run", SLOT, "land/go"], landing, ["js", other], ["js", turn], ["js", `const { runHere } = await import(mod + "/worker/coord.js"); return runHere(["land", "--queued"], { as: "demo@t1", methods: { send: () => ({ state: "delivered" }) } });`], landing], { work: "hello", leash: "free", led: true });
  assert.deepEqual([queued.results[6][0].state, queued.results[6][0].issue], ["waiting", "demo#t1"], JSON.stringify(queued.results[5]));
  assert.deepEqual([queued.results[10][0].state, queued.results[10][0].issue], ["landed", "demo#t1"], JSON.stringify(queued.results[9]));
});

test("a one-off follower whose Runbook still holds another Goal isn't closed as one lands, so a plan waiting for the user is never lost with it", (t) => {
  const r = drive(t, SHIPPED, [
    ["user", ["issue", "new", "t2", "Other", "--repos", "demo"]], ["user", ["issue", "leash", "demo#t2", "gated"]],
    useFor("plan", "demo#t2"),
    ["bus", "doc", { name: "second", title: "Second", path: planAt("The second.") }],
    ["agent", { close: true, result: "second" }],
    useFor("land", "demo#t1"),
    ["agent", { close: true, result: "Adds work.txt." }],
    ["run", SLOT, "land/go"], ["run", SLOT, "land/landed/settle"], ["run", SLOT, "land/landed/tell"], ["run", SLOT, "land/landed/finish"],
  ], { work: "hello", leash: "free", led: true });
  ran(r, 10);
  assert.ok(r.slots[SLOT], "the slot stays");
  assert.equal(stateOf(r, "plan/approve").state, "running");
  assert.equal(stateOf(r, "land/landed/finish").state, "done");
  assert.match(stateOf(r, "land/landed/finish").note, /stays open: its Runbook still holds plan/);
});
