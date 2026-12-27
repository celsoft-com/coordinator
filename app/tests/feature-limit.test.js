// Usage limits (shared/feature-limit.js, hub/feature-limit.js): agents Claude's usage limit stopped are brought back by
// the hub's server through herdr-core, one tried at a time until one gets through, then the rest, leads first. Run on a
// real hub's log with the server's own pieces, its agents' terminals in the stand-in herdr-core and a stand-in Claude
// there that refuses each turn while the limit lasts, as the real one (2.1.358) was seen to against a stand-in API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hubHome, node, putTerminal, MOD } from "./helpers.js";
import { UNTIL } from "./until.js";

const { resetsAt, waitKey } = await import(join(MOD, "hub/feature-limit.js"));
const { limited, whoOf } = await import(join(MOD, "shared/feature-limit.js"));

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
  const { agentKeeper, agentWatchers, deliver } = await import(mod + "/hub/server.js");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  const { readFileSync, writeFileSync } = await import("node:fs");
  const file = process.env.HOME + "/.fake-hc.json";
  const listed = () => readFileSync(file, "utf8");
  const MENU = ${MENU.toString().replace("${RULE}", RULE)};
  let now = ${START}, refusing = null, menu = false, pending = 0;
  const minutes = () => Math.round((now - ${START}) / 6000) / 10;
  const typed = [], keys = [], told = [];
  const set = (slot, status, more = {}) => { const k = JSON.parse(listed()); Object.assign(k.terminals.find((t) => t.address === "t-" + slot), { status, status_ms: now, ...more }); writeFileSync(file, JSON.stringify(k)); };
  const stop = (slot) => (menu ? set(slot, { state: "blocked", msg: "dialog open" }, { screen: MENU(menu) }) : set(slot, { state: "error", msg: refusing }));
  const send = (address, text, failed, { only, sent } = {}) => { pending++; deliver(address, text, () => { pending--; failed(); }, { only, sent: () => {
    pending--;
    const slot = address.slice(2);
    typed.push([minutes(), slot, text]);
    refusing ? stop(slot) : set(slot, { state: "working" });
    sent?.();
  } }); };
  const log = hubLog();
  let keeper;
  const restart = () => { const watch = agentWatchers(undefined, send, () => now, (m) => told.push(m)); keeper = agentKeeper(log, (done) => done(listed()), [() => watch(log)]); };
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
