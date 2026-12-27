// Usage limits (shared/feature-limit.js, hub/feature-limit.js): agents Claude's usage limit stopped are brought back by
// the hub's server through herdr-core, one tried at a time until one gets through, then the rest, leads first. Run on a
// real hub's log with the server's own pieces, its agents' terminals in the stand-in herdr-core and a stand-in Claude
// there that refuses each turn while the limit lasts, as the real one (2.1.358) was seen to against a stand-in API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hubHome, node, putTerminal, agentTerminals, MOD } from "./helpers.js";
import { workHub, hubRun, SERVER_THROTTLE } from "./work-helpers.js";
import { UNTIL } from "./until.js";

const { resetsAt, waitKey } = await import(join(MOD, "hub/feature-limit.js"));
const { limited, whoOf, limitedOn } = await import(join(MOD, "shared/feature-limit.js"));
const { claudeAccount } = await import(join(MOD, "worker/throttle.js"));

const RULE = "▔".repeat(80);
const MENU = (when) => `❯ say hi
  ⎿  You've hit your weekly limit · resets ${when} (America/Los_Angeles)
${RULE}
  What do you want to do?

  ❯ 1. Stop and wait for limit to reset
    2. Wait here, then continue automatically at ${when}
    3. Upgrade your plan

  enter to confirm · esc to cancel
`;

test("when a limit resets, as Claude says it: a time, a weekday, a date, a year; nothing it doesn't say, or that can't be", () => {
  const at = Date.parse("2026-12-27T17:32:11Z"); // 9:32am in Los Angeles, a Sunday
  const iso = (said) => { const t = resetsAt(`You've hit your 5-hour limit · resets ${said}`, at); return t && new Date(t).toISOString().slice(0, 16); };
  const LA = "(America/Los_Angeles)";
  assert.equal(iso(`9:47am ${LA}`), "2026-12-27T17:47");
  assert.equal(iso(`12pm ${LA}`), "2026-12-27T20:00");
  assert.equal(iso(`5:34am ${LA}`), "2026-12-28T13:34", "a time already past is tomorrow's");
  assert.equal(iso(`9:32am ${LA}`), "2026-12-27T17:32", "the minute it's said in is now, not tomorrow");
  assert.equal(iso(`Mon 12:00am ${LA}`), "2026-12-28T08:00");
  assert.equal(iso(`Dec 30 at 8:52pm ${LA}`), "2026-12-31T04:52");
  assert.equal(iso(`Jan 2, 2027 at 12am ${LA}`), "2027-01-02T08:00");
  assert.equal(iso(`Jan 2 at 12am ${LA}`), "2027-01-02T08:00", "over the year's end");
  assert.equal(iso(`Mar 2 at 12am ${LA}`), null, "too far to be a reset");
  assert.equal(iso("9:47am (Nowhere/Else)"), null);
  assert.equal(resetsAt("You've hit your monthly spend limit", at), null);
});

test("an agent stopped by a limit, as against one that failed another way or finished", () => {
  for (const said of ["You've hit your 5-hour limit · resets 9:47am (America/Los_Angeles)", "You've hit your Opus limit · resets 3:45pm", "You're out of usage credits", "Credit balance is too low"]) {
    assert.ok(limited({ status: "error", said }), said);
    assert.equal(whoOf("demo@a", { status: "error", machine: "m", said }), "m", "its account's");
  }
  for (const a of [{ status: "error", said: "Context limit reached · /compact or /clear to continue" }, { status: "error", said: "API Error: 401 Please run /login" }, { status: "done", said: "You've hit your 5-hour limit" }, { status: "error" }, undefined]) assert.ok(!limited(a), JSON.stringify(a));
  assert.equal(whoOf("demo@a", { status: "error", machine: "m", said: "API Error: 529 Overloaded" }), "demo@a", "not surely a limit: its own alone");
});

test("Claude Code's limit menu is answered only with waiting; no other screen is answered at all", () => {
  assert.equal(waitKey(MENU("Dec 30 at 8:52pm")), "2", "waits, and goes on by itself");
  assert.equal(waitKey(MENU("x").replace(/.*2\. Wait.*\n/, "").replace("3. Upgrade", "2. Upgrade")), "1", "the one that only waits");
  assert.equal(waitKey(MENU("x").replace("1. Stop and wait for limit to reset", "1. Upgrade your plan").replace(/.*2\. Wait.*\n/, "")), null, "nothing that waits: left to the user");
  assert.equal(waitKey(`${MENU("x")}\n  Do you want to proceed?\n  ❯ 1. Yes\n    2. No\n\n  enter to confirm · esc to cancel`), null, "another prompt below the same words");
  assert.equal(waitKey(`${MENU("x")}\n❯ \n  auto mode on`), null, "the words only printed, not asked");
  assert.equal(waitKey(""), null);
});

// A hub with slots demo@a, demo@b, demo@lead (the lead of the group they work in) and demo@done, their agents running.
function hub(t) {
  const home = hubHome(t);
  node(home, `const log = (await import(mod + "/worker/hub-log.js")).hubLog();
    log.append({ type: "repos.set", repos: ["org/demo"] });
    const { placeSlot } = await import(mod + "/hub/work.js"); const groups = await import(mod + "/worker/groups.js");
    const g = groups.create({ name: "team" }).id;
    for (const b of ["a", "b", "lead", "done"]) placeSlot("demo", g, b);
    groups.setLead(g, "demo@lead"); console.log("{}");`);
  for (const b of ["a", "b", "lead", "done"]) putTerminal(home, { address: `t-${b}`, labels: { "coord.slot": `demo@${b}` }, status: { state: "working" }, status_ms: 0, turn: 1 });
  return home;
}

// The server's own pieces on that hub, at the test's clock (minutes from START), its stand-in Claude (`refusing`: the
// line it refuses with, or null) taking each turn typed into a stopped or resting agent. `tick(minutes)` reads the
// agents once; `through(from, to)` every 30 seconds between; `restart()` a new server. `log` is what was typed, when.
const START = Date.parse("2026-12-27T17:32:00Z");
const PIECES = `
  const { agentKeeper, agentWatchers, deliver, inSlots } = await import(mod + "/hub/server.js");
  const { messages } = await import(mod + "/hub/messages.js");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  const { readFileSync, writeFileSync } = await import("node:fs");
  const file = process.env.HOME + "/.fake-hc.json";
  const listed = () => readFileSync(file, "utf8");
  const MENU = ${MENU.toString().replace("${RULE}", RULE)};
  let now = ${START}, refusing = null, menu = false, pending = 0;
  const minutes = () => Math.round((now - ${START}) / 6000) / 10;
  const typed = [], keys = [], told = [], texts = [];
  let deaf = null;
  const set = (slot, status, more = {}) => { const k = JSON.parse(listed()); Object.assign(k.terminals.find((t) => t.address === "t-" + slot), { status, status_ms: now, ...more }); writeFileSync(file, JSON.stringify(k)); };
  const stop = (slot) => (menu ? set(slot, { state: "blocked", msg: "dialog open" }, { screen: MENU(menu) }) : set(slot, { state: "error", msg: refusing }));
  const send = (address, text, failed, { only, sent } = {}) => { pending++; deliver(address, text, () => { pending--; failed(); }, { only, sent: () => {
    pending--;
    const slot = address.slice(2);
    typed.push([minutes(), slot, text]);
    texts.push([slot, text]);
    slot === deaf ? null : refusing ? stop(slot) : set(slot, { state: "working" });
    sent?.();
  } }); };
  const log = hubLog();
  // What the hub's server sends messages with, at the test's clock.
  const mail = messages({ log, agents: () => inSlots(JSON.parse(listed()).terminals), hc: () => {}, deliver: send, clock: () => now });
  const say = (slot, message, more = {}) => mail.send({ from: { name: "coordinator" }, to: "demo@" + slot, message, ...more }).state;
  let keeper;
  const restart = () => { const watch = agentWatchers(undefined, send, () => now, (m) => told.push(m)); keeper = agentKeeper(log, (done) => done(listed()), [() => mail.release(), () => watch(log)]); };
  restart();
  const rest = (ms) => new Promise((d) => setTimeout(d, ms));
  const tick = async (at) => { now = Math.round(${START} + at * 60_000); keeper.read(); while (pending) await rest(5); };
  const through = async (from, to) => { for (let s = Math.round(from * 60); s <= Math.round(to * 60); s += 30) await tick(s / 60); };
  const limits = () => log.state().hubPlugins?.hub?.plugins?.limit?.limits ?? {};
  const tries = () => typed.splice(0).map(([at, slot]) => [at, slot]);
`;
const run = (home, code) => {
  const out = node(home, `${PIECES}\n${code}`);
  const errors = join(home, ".local/state/coordinator/errors.log");
  assert.equal(existsSync(errors) ? readFileSync(errors, "utf8") : "", "", "nothing went wrong in the server");
  return out;
};

test("a limit whose reset isn't known: one agent tried at a time, backing off from 5 minutes to 30, over a hub restart too; once one gets through the rest carry on, the lead first, each once, and an agent that had finished gets nothing", (t) => {
  const r = run(hub(t), `
    refusing = "You've hit your usage limit";
    await tick(0);
    stop("a"); stop("b"); stop("lead"); set("done", { state: "done" });
    await through(0.2, 50);
    const first = tries();
    restart();
    await through(50.2, 140);
    const after = tries();
    refusing = null;
    await through(140.2, 175);
    const lifted = tries();
    for (const s of ["a", "b", "lead"]) set(s, { state: "done" });
    await through(175.2, 240);
    console.log(JSON.stringify({ first, after, lifted, later: tries(), told, limits: limits(), text: null }));`);
  const at = (list) => list.map(([m]) => Math.floor(m));
  assert.deepEqual(at(r.first), [5, 15, 35], "5, then 10, then 20 minutes apart");
  assert.equal(r.first[0][1], "lead", "the lead tried first");
  assert.deepEqual(new Set(r.first.map(([, s]) => s)), new Set(["a", "b", "lead"]), "each time another agent");
  assert.deepEqual(at(r.after), [65, 95, 125], "30 at most, the restarted hub going on where it was");
  assert.equal(r.lifted.length, 3, "each once");
  assert.equal(Math.floor(r.lifted[0][0]), 155, "tried once more, which got through");
  const rest = r.lifted.slice(1);
  assert.ok(rest[0][0] - r.lifted[0][0] >= 1, "the rest only once it had gone on for a minute");
  assert.ok(rest[1][0] - rest[0][0] >= 0.25, "spaced out");
  if (r.lifted[0][1] !== "lead") assert.equal(rest[0][1], "lead", "the lead first");
  assert.deepEqual(r.later, [], "nothing more once it's over");
  assert.deepEqual(r.limits, {});
  assert.equal(r.told.length, 1, "the user told once");
  assert.match(r.told[0], /usage limit stopped work on .*You've hit your usage limit\. The hub tries an agent again in 5 minutes/);
});

test("a limit that says when it resets: nothing tried until just after, whatever the wait; agents Claude Code brought back itself are left alone, and the rest carry on", (t) => {
  const r = run(hub(t), `
    refusing = "You've hit your 5-hour limit · resets 12pm (America/Los_Angeles)";
    await tick(0);
    stop("a"); stop("b"); stop("lead"); set("done", { state: "idle" });
    await through(0.2, 148.5);
    const waiting = tries();
    refusing = null;
    set("a", { state: "working" });
    await through(148.7, 153);
    console.log(JSON.stringify({ waiting, lifted: tries(), told, next: limits() }));`);
  assert.deepEqual(r.waiting, [], "nothing typed for two and a half hours");
  assert.deepEqual(r.lifted.map(([, s]) => s), ["lead", "b"], "the one going again isn't told; the lead first");
  assert.match(r.told[0], /resets 12pm \(America\/Los_Angeles\)\. The hub tries an agent again just after it resets/);
});

test("one brought back that the limit stops again puts it back: the rest wait, and are tried again", (t) => {
  const r = run(hub(t), `
    refusing = "You've hit your usage limit";
    await tick(0);
    stop("a"); stop("b"); stop("lead");
    await through(0.2, 4);
    refusing = null;
    await through(4.2, 5.7);
    refusing = "You've hit your usage limit";
    await through(5.8, 9);
    const back = tries();
    const now_ = limits();
    refusing = null;
    await through(9.2, 40);
    console.log(JSON.stringify({ back, limits: now_, then: tries(), told: told.length }));`);
  assert.deepEqual(r.back.map(([, s]) => s).length, 2, "one through, one stopped again, and no third");
  assert.ok(!Object.values(r.limits)[0].lifted);
  assert.deepEqual(new Set(r.then.map(([, s]) => s)).size, 2, "both still stopped brought back");
  assert.equal(r.then.length, 2, "each once");
  assert.equal(r.told, 1);
});

test("Claude Code's limit menu, which holds the prompt: waiting picked once, and the agent brought back as any other; another prompt is left to the user", (t) => {
  const r = run(hub(t), `
    refusing = "You've hit your weekly limit · resets Dec 30 at 8:52pm (America/Los_Angeles)";
    menu = "Dec 30 at 8:52pm";
    await tick(0);
    stop("a");
    set("b", { state: "blocked", msg: "dialog open" }, { screen: "Do you want to proceed?\\n❯ 1. Yes\\n  2. No\\n\\nenter to confirm · esc to cancel" });
    const pressed = () => Object.fromEntries(JSON.parse(listed()).terminals.map((x) => [x.address, x.keys ?? []]));
    await tick(0.2);
    const { until } = await import(${JSON.stringify(UNTIL)});
    await until(() => pressed()["t-a"].length, "the menu answered");
    menu = false;
    stop("a");
    await through(0.4, 3);
    await rest(300);
    const keys_ = pressed();
    refusing = null;
    // Dec 30 at 8:52pm in Los Angeles is 5000 minutes on.
    await through(4998, 5002);
    const before = tries();
    await through(5003, 5004);
    console.log(JSON.stringify({ keys: keys_, before, typed: tries(), told: told.length }));`);
  assert.deepEqual(r.keys["t-a"], ["2"], "waiting, once");
  assert.deepEqual(r.keys["t-b"], [], "never another prompt's answer");
  assert.deepEqual([r.before, r.typed.map(([, s]) => s)], [[], ["a"]], "tried just after the weekly reset, never before");
  assert.equal(r.told, 1);
});

test("an agent stopped by something not surely a limit is tried the same way on its own, holding up no other; the user told once it keeps failing", (t) => {
  const r = run(hub(t), `
    refusing = "API Error: 529 Overloaded";
    await tick(0);
    stop("a");
    await through(0.2, 20);
    const twice = [tries(), told.length];
    await through(20.2, 100);
    refusing = null;
    await through(100.2, 130);
    console.log(JSON.stringify({ twice, after: tries(), told, limits: limits() }));`);
  assert.deepEqual([r.twice[0].map(([m]) => Math.floor(m)), r.twice[1]], [[5, 15], 0], "tried, nothing said yet");
  assert.deepEqual(r.after.map(([m]) => Math.floor(m)), [35, 65, 95, 125]);
  assert.equal(r.told.length, 1);
  assert.match(r.told[0], /^Claude has refused demo@a 3 times: API Error: 529 Overloaded\./);
  assert.deepEqual(r.limits, {});
});

test("a menu about a limit the hub doesn't know gets no key: the user is told once, naming the slot, its screen read again less and less often, and the agent brought back once it's gone", (t) => {
  const r = run(hub(t), `
    refusing = "You've hit your weekly limit";
    await tick(0);
    set("a", { state: "blocked", msg: "dialog open" }, { screen: "  \u23bf  You've hit your weekly limit\\n  Pick one\\n  \u276f 1. Buy more usage\\n    2. Leave" });
    const reads = () => readFileSync(process.env.HOME + "/hc.log", "utf8").split("\\n").filter((l) => l.startsWith('["read"')).length;
    const slow = async (from, to) => { for (let m = from; m <= to; m++) { await tick(m); await rest(120); } };
    await slow(0.1, 60);
    const looks = reads();
    set("a", { state: "error", msg: refusing }, { screen: "" });
    refusing = null;
    await through(60.5, 70);
    console.log(JSON.stringify({ looks, keys: JSON.parse(listed()).terminals[0].keys ?? [], told, typed: tries() }));`);
  assert.deepEqual(r.keys, []);
  assert.match(r.told[0], /^demo@a is stopped at a question of Claude Code's about a usage limit/);
  assert.equal(r.told.filter((m) => m.startsWith("demo@a")).length, 1, "told once");
  assert.ok(r.looks >= 3 && r.looks <= 6, `read ${r.looks} times in an hour`);
  assert.deepEqual(r.typed.map(([, s]) => s), ["a"]);
});

test("while a limit lasts nothing sent to its agents is typed, stopped or not: each message and Step is held in order, over a hub restart, and reaches its agent once it carries on", (t) => {
  const r = run(hub(t), `
    refusing = "You've hit your usage limit";
    await tick(0);
    stop("a"); stop("lead"); set("done", { state: "done" });
    const first = say("a", "before the hub has seen it");
    await tick(0.2);
    const states = [first, say("a", "one"), say("a", "two", { step: "change/build" }), say("done", "news")];
    await through(0.4, 4);
    restart();
    await through(4.2, 14);
    const during = texts.splice(0).map(([s, m]) => [s, m.slice(0, 31)]);
    refusing = null;
    await through(14.2, 25);
    console.log(JSON.stringify({ states, during, after: texts.map(([s, m]) => [s, m.startsWith("From coordinator: Claude refused") ? "carry on" : m]), left: log.state().messages.map((m) => m.state) }));`);
  assert.deepEqual(r.states, ["held", "held", "held", "held"]);
  assert.deepEqual(r.during, [["lead", "From coordinator: Claude refuse"]], "the one try alone");
  const to = (slot) => r.after.filter(([s]) => s === slot).map(([, m]) => m);
  assert.deepEqual(to("a"), ["carry on", "From coordinator: before the hub has seen it", "From coordinator: one", "From coordinator: two"], "carries on first, then each in order, once");
  assert.deepEqual(to("done"), ["From coordinator: news"], "one that had finished gets what was sent to it, and nothing else");
  assert.deepEqual(new Set(r.left), new Set(["delivered"]));
});

test("an agent whose Wake-up is on, or due its handoff, is left alone while the limit lasts, and counts afresh after", (t) => {
  const r = run(hub(t), `
    const { changeFeature } = await import(mod + "/worker/records.js");
    changeFeature("demo@done", "wake", { every: 5, note: "look again" }, null);
    changeFeature("demo@b", "runbook", { add: { kind: "work", text: "x" } }, null);
    refusing = "You've hit your 5-hour limit \u00b7 resets 12pm (America/Los_Angeles)";
    await tick(0);
    stop("a"); set("done", { state: "done" }); set("b", { state: "idle" }); set("lead", { state: "working" });
    await through(0.2, 148);
    const during = tries();
    refusing = null;
    await through(148.2, 160);
    const after = texts.map(([s, m]) => s + ": " + m).filter((m) => !m.startsWith("a"));
    console.log(JSON.stringify({ during, after }));`);
  assert.deepEqual(r.during, [], "nothing typed for two and a half hours");
  assert.equal(r.after.length, 1, JSON.stringify(r.after));
  assert.match(r.after[0], /^done: .*look again/s);
});

test("one that doesn't take up its work once the limit is over: tried less and less often, the user told of it once, the rest brought back", (t) => {
  const r = run(hub(t), `
    refusing = "You've hit your usage limit";
    await tick(0);
    stop("a"); stop("b"); stop("lead");
    await tick(0.2);
    refusing = null; deaf = "b";
    await through(0.5, 120);
    console.log(JSON.stringify({ typed: tries(), told }));`);
  const to = (slot) => r.typed.filter(([, s]) => s === slot).length;
  assert.deepEqual([to("a"), to("lead")], [1, 1]);
  assert.ok(to("b") >= 4 && to("b") <= 8, `tried ${to("b")} times in two hours`);
  assert.equal(r.told.length, 2);
  assert.match(r.told[1], /demo@b/);
});

const LIMIT = { since: 0, said: "You've hit your weekly limit", tries: 1, next: 1000, lifted: undefined };
const stateWith = (limits, stats = {}) => ({ stats, hubPlugins: { hub: { plugins: { limit: { limits } } } } });

test("a limit holds for every machine signed in to its Claude account, never another's; one model's limit holds nothing, and no hold outlasts its next try", () => {
  const stats = { m1: { claude: "acc" }, m2: { claude: "acc" }, m3: { claude: "other" } };
  const said = "You've hit your weekly limit";
  assert.equal(whoOf("demo@a", { status: "error", machine: "m1", said }, { stats }), "acc");
  assert.equal(whoOf("demo@a", { status: "error", machine: "m9", said }, { stats }), "m9", "an account not read: its machine alone");
  const on = (limit, now = 0) => ["m1", "m2", "m3", "m9"].filter((m) => limitedOn(stateWith({ acc: { ...LIMIT, ...limit } }, stats), m, now));
  assert.deepEqual(on({}), ["m1", "m2"]);
  assert.deepEqual(on({ lifted: true }), [], "over: the rest being brought back");
  assert.deepEqual(on({ said: "You've hit your Opus limit \u00b7 resets 3:45pm" }), [], "agents on another model go on");
  assert.deepEqual(on({}, 1000 + 60 * 60_000), [], "nobody left to try: what's held is let go, and is the try");
  assert.deepEqual(limitedOn({}, "m1", 0), false);
});

test("a machine's Claude account is read as a mark that says nothing of whose it is", () => {
  const home = mkdtempSync(join(tmpdir(), "claude-"));
  assert.equal(claudeAccount(home), null, "nobody signed in");
  const write = (o) => writeFileSync(join(home, ".claude.json"), JSON.stringify(o));
  write({ oauthAccount: { accountUuid: "u1", organizationUuid: "o1", emailAddress: "someone@example.com" } });
  const a = claudeAccount(home);
  assert.match(a, /^[0-9a-f]{12}$/);
  write({ oauthAccount: { accountUuid: "u1", organizationUuid: "o2" } });
  assert.notEqual(claudeAccount(home), a, "another organization's limits are its own");
  write({});
  assert.equal(claudeAccount(home), null);
});

test("a start asked for while the limit lasts is held as the throttle holds one, kept over a restart, and runs by the hub once it's over; a message to it says why it waits", (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t3", "Held", "--repos", "demo");
  const r = node(home, `${SERVER_THROTTLE}
    const limit = (limit) => log.append({ type: "plugin.changed", feature: "limit", hub: "hub", change: { who: "m", limit }, by: null });
    const { limitedOn } = await import(mod + "/shared/feature-limit.js");
    throttle.d.limited = (m) => limitedOn(log.state(), m);
    limit({ since: 0, said: "You've hit your weekly limit", tries: 0, next: Date.now() + 1e9 });
    const start = () => runHere(["issue", "start", "t3", "--on", "m", "--json"], { methods });
    const held = [await start(), await start()];
    const kept = away();
    throttle.all = new Throttles(log.state().throttle, throttle.d).all;
    clear(1e12);
    const during = [ready().length, runs.length, work.wakeFor("demo@t3")];
    limit(null);
    clear(1e12 + 200_000);
    const out = await Promise.all(runs);
    console.log(JSON.stringify({ held, kept, during, out, ready: ready(), away: away(), told }));`);
  assert.match(JSON.parse(r.held[0].stdout).said, /^demo@t3: held: Claude's usage limit holds on m/);
  assert.deepEqual(r.kept.map((x) => [x.slot, x.why]), [["demo@t3", "held"]], "once, however often it's asked");
  assert.deepEqual(r.during.slice(0, 2), [0, 0]);
  assert.match(r.during[2].why, /usage limit/);
  assert.equal(r.out.length, 1);
  assert.equal(r.out[0].code, 0, r.out[0].stderr);
  assert.equal(agentTerminals(home)[0]?.labels["coord.slot"], "demo@t3");
  assert.deepEqual([r.ready, r.away], [[], []]);
});
