// Rest (shared/feature-rest.js, hub/feature-rest.js): an agent that has rested past the hub's rest_after minutes, or
// been woken wake_limit times in a row with nothing new, is asked for its handoff and then shut down, while its prompt
// cache is still warm; its slot's next start is fresh, opening with that handoff and its current Step, which are then
// cleared. On a real hub, its agents' status from the stand-in herdr-core.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { hubHome, node, putTerminal, agentTerminals, MOD, env } from "./helpers.js";
import { resetFake, slots, hubRun, workHub } from "./work-helpers.js";
import { hubCalls } from "./feature-helpers.js";

beforeEach(resetFake);

const SLOT = "demo@t1";
const settings = (home, change) => {
  try {
    return { out: JSON.parse(hubRun(home, "hub", "settings", "--set", JSON.stringify(change))) };
  } catch (e) {
    return { err: String(e.stderr) };
  }
};
// A change to the slot's Rest data as its agent (or as the user, `as` null).
const rest = (home, change, as = SLOT) =>
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "feature", "rest", SLOT, "--change", JSON.stringify(change)], { cwd: home, env: { ...env(home), ...(as ? { COORD_AS_SLOT: as } : {}) }, encoding: "utf8" });
const restOf = (home) => node(home, `console.log(JSON.stringify((await import(mod + "/worker/hub-log.js")).hubLog().state().slots[${JSON.stringify(SLOT)}].plugins?.rest ?? {}));`);

test("rest_after and wake_limit are the hub's settings, whole minutes and counts, 0 turning each off", (t) => {
  const home = hubHome(t);
  const { out } = settings(home, { rest_after: 30, wake_limit: 0 });
  assert.deepEqual([out.rest_after, out.wake_limit], [30, 0]);
  assert.deepEqual([JSON.parse(hubRun(home, "hub", "settings")).rest_after, JSON.parse(hubRun(home, "hub", "settings")).wake_limit], [30, 0], "read back from the hub's State");
  assert.match(settings(home, { rest_after: -1 }).err, /rest_after is whole minutes, 0 or more/);
  assert.match(settings(home, { wake_limit: 2.5 }).err, /wake_limit is a whole number, 0 or more/);
});

test("an agent's handoff sent on its bus is kept on its slot's rest data; one saying nothing is refused", (t) => {
  const r = hubCalls(t, [
    ["bus", "handoff", { text: "  Done: the tests. Next: the build.  " }],
    ["bus", "handoff", { text: " " }],
  ]);
  const [kept, empty] = r.results;
  assert.equal(kept.code, 0, kept.stderr);
  assert.match(kept.stdout, /^Your handoff is kept\./);
  assert.equal(r.plugins.rest.handoff.text, "Done: the tests. Next: the build.");
  assert.deepEqual([empty.code, empty.stderr.trim()], [2, "A handoff says where you stand."]);
});

// A hub whose slot demo@t1 works on demo#t1, its agent the stand-in's terminal t1; `hub` its settings.
function resting(t, hub) {
  const home = hubHome(t);
  node(home, `(await import(mod + "/worker/hub-log.js")).hubLog().append({ type: "repos.set", repos: ["org/demo"] });
    (await import(mod + "/hub/work.js")).placeSlot("demo", "default", "t1"); console.log("{}");`);
  hubRun(home, "issue", "new", "t1", "Work", "--repos", "demo");
  node(home, `(await import(mod + "/worker/issues.js")).workOn(${JSON.stringify(SLOT)}, "demo#t1"); console.log("{}");`);
  settings(home, hub);
  putTerminal(home, { address: "t1", labels: { "coord.slot": SLOT }, status: "idle", turn: 1 });
  return home;
}

// The server's own pieces, as feature-wake.test.js runs them: `keeper` reads the agents' status at `now`, and what it
// starts lands in processes of their own, `until` waiting for what one of them does.
const PIECES = `
  const { agentKeeper, agentWatchers, deliver } = await import(mod + "/hub/server.js");
  const { hubLog } = await import(mod + "/worker/hub-log.js");
  const { readFileSync, writeFileSync } = await import("node:fs");
  const { execFileSync } = await import("node:child_process");
  const file = process.env.HOME + "/.fake-hc.json";
  const listed = () => readFileSync(file, "utf8");
  const term = () => JSON.parse(listed()).terminals.find((x) => x.address === "t1" && x.state !== "finished") ?? null;
  const typed = () => term()?.typed ?? [];
  let now = 0;
  const watch = agentWatchers(undefined, deliver, () => now);
  const log = hubLog();
  const keeper = agentKeeper(log, (done) => done(listed()), [() => watch(log)]);
  const restNow = () => log.state().slots[${JSON.stringify(SLOT)}].plugins?.rest ?? {};
  const until = async (what, ok) => {
    for (const end = Date.now() + 60_000; !ok(); await new Promise((d) => setTimeout(d, 50))) if (Date.now() > end) throw new Error("never " + what);
  };
`;

// Each step [minutes, status, then?], `then` "asked" (its ask is in State before the next step), "handoff" (so, and its
// agent sends one after that read), "ended" (its terminal is ended before the next) or "news" (its Runbook changed).
// Says, per step, what was typed into the agent and whether its terminal is still there.
const run = (home, steps) => node(home, `${PIECES}
  const out = [];
  const as = (args, slot) => execFileSync(process.execPath, [mod + "/hub/hub-run.js", ...args], { encoding: "utf8", env: { ...process.env, ...(slot ? { COORD_AS_SLOT: slot } : {}) } });
  for (const [minutes, status, then] of ${JSON.stringify(steps)}) {
    const k = JSON.parse(listed()); const t = k.terminals.find((x) => x.address === "t1"); if (t) t.status = status; writeFileSync(file, JSON.stringify(k));
    now = minutes * 60_000;
    const before = typed();
    keeper.read();
    // What it does is sent on its own (hc send and kill, never waiting): given a moment to land.
    for (let i = 0; i < 20 && term() && typed().length === before.length; i++) await new Promise((d) => setTimeout(d, 50));
    if (then === "asked" || then === "handoff") await until("asked", () => restNow().asked);
    if (then === "ended") await until("ended", () => !term());
    out.push([term() ? typed().slice(before.length) : "ended"]);
    if (then === "handoff") as(["feature", "rest", ${JSON.stringify(SLOT)}, "--change", JSON.stringify({ text: "Done: the tests. Next: the build." })], ${JSON.stringify(SLOT)});
    if (then === "news") as(["feature", "runbook", ${JSON.stringify(SLOT)}, "--change", JSON.stringify({ hold: true })]);
  }
  console.log(JSON.stringify(out));`);

test("an agent resting past rest_after is asked for its handoff, which is kept; once it rests again it's shut down and its slot marked rested; never while it works or is blocked", (t) => {
  const home = resting(t, { rest_after: 30 });
  const out = run(home, [[0, "idle"], [20, "working"], [25, "blocked"], [50, "blocked"], [51, "idle"], [80, "idle"], [81, "idle", "handoff"], [82, "working"], [83, "idle", "ended"]]);
  const asked = out.map(([x]) => x).filter((x) => x !== "ended" && x.length);
  assert.deepEqual(out.slice(0, 5).map(([x]) => x.length), [0, 0, 0, 0, 0], "counted afresh after working or blocked");
  assert.equal(asked.length, 1, "asked once");
  assert.match(asked[0][0], /^From coordinator: You've rested 30 minutes\. Send handoff with where you stand/);
  assert.equal(out.at(-1)[0], "ended", "shut down once it rests after its handoff");
  const r = restOf(home);
  assert.equal(r.handoff.text, "Done: the tests. Next: the build.");
  assert.ok(r.rested, "its slot marked rested");
});

test("an agent asked for its handoff that gives none is shut down 10 minutes after the ask", (t) => {
  const home = resting(t, { rest_after: 30 });
  const out = run(home, [[0, "idle"], [30, "idle", "asked"], [39, "idle"], [40, "idle", "ended"]]);
  assert.deepEqual(out.map(([x]) => (x === "ended" ? x : x.length)), [0, 1, 0, "ended"]);
  const r = restOf(home);
  assert.ok(r.rested && !r.handoff, "rested with no handoff");
});

test("its slot is marked rested before its agent's terminal is ended, so one starting it as its agent goes finds it rested", (t) => {
  const home = resting(t, { rest_after: 30 });
  // herdr-core told to end a terminal first keeps what State says of the slot's rest at that moment.
  const bin = join(home, ".test-bin");
  renameSync(join(bin, "hc"), join(bin, "hc-real"));
  writeFileSync(join(bin, "hc"), `#!/bin/sh
if [ "$1" = kill ]; then "${process.execPath}" --input-type=module -e 'const { hubLog } = await import("${MOD}/worker/hub-log.js"); console.log(JSON.stringify(hubLog().state().slots["${SLOT}"].plugins?.rest ?? {}));' > "$HOME/at-kill.json"; fi
exec "$(dirname "$0")/hc-real" "$@"
`);
  chmodSync(join(bin, "hc"), 0o755);
  hubRun(home, "feature", "rest", SLOT, "--change", JSON.stringify({ ask: "rested 30 minutes" }));
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "feature", "rest", SLOT, "--action", "shut"], { cwd: home, env: env(home), input: JSON.stringify({ address: "t1" }) });
  assert.ok(JSON.parse(readFileSync(join(home, "at-kill.json"), "utf8")).rested, "rested as its terminal is ended");
});

test("an agent whose ask isn't in State yet isn't shut down until it is, so the ask never lands after rested", (t) => {
  const home = resting(t, { rest_after: 30 });
  const r = node(home, `${PIECES}
    const { askedOf } = await import(mod + "/hub/feature-rest.js");
    const at = (minutes) => { now = minutes * 60_000; keeper.read(); return askedOf(${JSON.stringify(SLOT)}); };
    // The log held, so the ask's own process can't write it while the next reads run.
    const held = log.locked(() => [at(0), at(30), at(40)]);
    await until("asked", () => restNow().asked);
    const then = at(41);
    await until("ended", () => !term());
    console.log(JSON.stringify({ held, then, rest: restNow() }));`);
  assert.deepEqual([r.held, r.then], [[false, true, true], false], "still waiting to shut it down while its ask isn't in State");
  assert.ok(r.rest.asked && r.rest.rested, "asked, then rested");
});

test("Wake-ups in a row with nothing new: at wake_limit the next one asks for the handoff instead; news between them counts afresh", (t) => {
  const home = resting(t, { wake_limit: 2 });
  // Its agent turns its Wake-up on.
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "feature", "wake", SLOT, "--change", JSON.stringify({ every: 10 })], { cwd: home, env: { ...env(home), COORD_AS_SLOT: SLOT } });
  // On a Runbook, so holding it is news that hands nothing out.
  execFileSync("node", [join(MOD, "hub/hub-run.js"), "feature", "runbook", SLOT, "--change", JSON.stringify({ add: { kind: "work", text: "Work." } })], { cwd: home, env: env(home) });
  const out = run(home, [[0, "idle"], [10, "idle"], [20, "idle", "news"], [30, "idle"], [40, "idle"], [50, "idle"]]);
  const kinds = out.map(([x]) => x.map((m) => (m.includes("Wake-up") ? "wake" : m.includes("handoff") ? "ask" : m)).join());
  assert.deepEqual(kinds, ["", "wake", "wake", "wake", "wake", "ask"], "two in a row, news, two more, then the handoff");
});

test("a rested slot starts fresh, opening with its handoff and its current Step, which are cleared; its next start carries its conversation on again", async (t) => {
  const home = workHub(t);
  hubRun(home, "issue", "new", "t1", "Fix login", "--repos", "demo");
  assert.match(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), /^demo@t1: started on m/);
  rest(home, { text: "Done: the tests. Next: the build." });
  rest(home, { rested: true }, null);
  // Its agent shut down: its terminal gone, its space kept.
  const file = join(home, ".fake-hc.json");
  const k = JSON.parse(readFileSync(file, "utf8"));
  k.terminals = [];
  writeFileSync(file, JSON.stringify(k));
  assert.match(await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" }), /^demo@t1: resumed/);
  const fresh = agentTerminals(home).at(-1);
  assert.ok(!fresh.argv.includes("--resume"), "fresh: its old conversation isn't sent again");
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t1/launch.json"), "utf8"));
  assert.match(launch.first, /^Your handoff, from before you rested:\n\nDone: the tests\. Next: the build\.\n\nYour current Step, change\/read:/);
  assert.deepEqual(restOf(home), {}, "cleared once given");
  const k2 = JSON.parse(readFileSync(file, "utf8"));
  k2.terminals = [];
  writeFileSync(file, JSON.stringify(k2));
  await slots.startIssue("~/Development", { slug: "t1", repos: ["demo"] }, { on: "m" });
  assert.equal(agentTerminals(home).at(-1).argv.at(-1), "--resume", "the next start carries its conversation on");
  assert.ok(!JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t1/launch.json"), "utf8")).first.includes("handoff"), "and no handoff again");
});
