// Runbook and Templates (shared/feature-runbook.js, shared/feature-templates.js, hub/feature-runbook.js): Templates kept
// in the hub's State from Coordinator's code as it starts, a slot's Runbook made from one, and its Work Steps handed to
// its agent one at a time, on a real hub through its API as the user's mod and the agent's bus ask.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hubCalls, SLOT } from "./feature-helpers.js";
import { SHIPPED } from "../mods/coordinator/shared/runbook-templates.js";

const SHIP = `{ const { shipFeatures } = await import(mod + "/hub/server.js"); shipFeatures((await import(mod + "/worker/hub-log.js")).hubLog()); }`;
const user = (change) => ["user", ["feature", "runbook", SLOT, "--change", JSON.stringify(change), "--json"]];
const step = (body = {}) => ["bus", "step", body];
const out = (r) => r.stdout.trim();
const toAgent = (sent) => sent.filter((m) => m.to === SLOT).map((m) => m.message);

test("Coordinator's Templates are kept in State as the hub starts, once, so a Runbook resolves from State alone", (t) => {
  const twice = hubCalls(t, [["user", ["feature", "templates", "hub", "--change", "{}", "--json"]]], { setup: `${SHIP} ${SHIP}` });
  assert.deepEqual(JSON.parse(twice.results[0].stdout).shipped, SHIPPED);
  assert.equal(twice.seq, hubCalls(t, [], { setup: SHIP }).seq, "the second start writes nothing");
});

test("a Runbook started by the user hands its agent the first Step; closing each answers with the next, and nothing ahead is shown", (t) => {
  const r = hubCalls(t, [user({ use: "change" }), step(), step({ close: true, note: "It holds." }), step({ close: true })], { setup: SHIP });
  const [started, current, second, third] = r.results;
  assert.equal(started.code, 0, started.stderr);
  const told = toAgent(r.sent);
  assert.equal(told.length, 1, "told once, as it started");
  assert.match(told[0], /^Your current Step, read:\nRead your issue/);
  assert.match(out(current), /^Your current Step, read:/);
  assert.doesNotMatch(out(current), /Write the test/, "only the current Step");
  assert.match(out(second), /^Your current Step, test:\nWrite the test/);
  assert.match(out(third), /^Your current Step, build:/);
  assert.equal(toAgent(r.sent).length, 1, "its own closes are answered, never messaged");
  const { states } = r.plugins.runbook;
  assert.deepEqual([states.read.state, states.read.note, states.read.by], ["done", "It holds.", SLOT]);
  assert.equal(states.build.state, "running");
});

test("the agent adds a Step of its own where it's allowed, and is refused what its Template keeps from it", (t) => {
  const r = hubCalls(t, [
    user({ use: "change" }), step({ change: { add: { kind: "work", text: "Write the migration." }, after: "read" } }), step({ change: { remove: "land" } }), ["as", SLOT, ["feature", "runbook", SLOT, "--change", JSON.stringify({ use: "change" })]], step({ close: true }),
  ], { setup: SHIP });
  const [, added, removed, replaced, closed] = r.results;
  assert.match(out(added), /^Your current Step, read:/);
  assert.deepEqual([removed.code, removed.stderr.trim()], [2, "An agent can't remove land here."]);
  assert.deepEqual([replaced.code, replaced.stderr.trim()], [2, "demo@t1's Runbook isn't done, so only the user can replace it."]);
  assert.match(out(closed), /^Your current Step, s1:\nWrite the migration\./, "its own Step comes next");
});

test("the user's edit to the Step its agent is on is told to it; a held Runbook hands nothing until the user releases it", (t) => {
  const r = hubCalls(t, [
    user({ use: "change" }), user({ edit: "read", step: { text: "Read the issue and its comments." } }),
    user({ hold: true }), step({ close: true }), user({ release: true }),
  ], { setup: SHIP });
  const told = toAgent(r.sent);
  assert.match(told[1], /^The user changed your current Step\.\nYour current Step, read:\nRead the issue and its comments\./);
  assert.match(out(r.results[3]), /waits for the user to approve it: end your turn/);
  assert.equal(told.length, 3);
  assert.match(told[2], /^Your current Step, test:/, "released: the next Step is sent");
});

test("a slot with no Runbook says so, and refuses any change but starting one", (t) => {
  const r = hubCalls(t, [step(), step({ close: true }), user({ use: "nope" })], { setup: SHIP });
  assert.equal(out(r.results[0]), "Your slot isn't on a Runbook.");
  assert.deepEqual([r.results[1].code, r.results[1].stderr.trim()], [2, "demo@t1 isn't on a Runbook."]);
  assert.deepEqual([r.results[2].code, r.results[2].stderr.trim()], [2, "There's no Template nope."]);
});
