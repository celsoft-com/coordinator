// Slot records: stage, landing, properties and badges kept per slot on its machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scratch, node, MOD } from "./helpers.js";

test("properties and badges are set by name, replaced in place, and cleared without a value", (t) => {
  const home = scratch(t);
  const r = node(home, `
    const r = await import(mod + "/worker/records.js");
    const log = (await import(mod + "/worker/hub-log.js")).hubLog();
    log.append({ type: "repos.set", repos: ["org/demo"] });
    log.append({ type: "group.saved", name: "t1", group: { repos: ["demo"], lead: null, created: "t", follower_requests: [] } });
    r.setProperty("demo@t1", { name: "Preview", value: "x.example.com", link: "https://x.example.com" });
    r.setProperty("demo@t1", { name: "Version", value: "0.1" });
    r.setProperty("demo@t1", { name: "Preview", value: "y.example.com" });
    r.setBadge("demo@t1", { name: "release", label: "Publishing", tone: "info" });
    r.setBadge("demo@t1", { name: "review", label: "Needs review", tone: "danger" });
    r.setBadge("demo@t1", { name: "review" });
    r.setProperty("demo@t1", { name: "Version" });
    console.log(JSON.stringify(r.readSlot("demo@t1")));`);
  assert.deepEqual(r.properties.map((p) => [p.name, p.value, p.link ?? null]), [["Preview", "y.example.com", null]]);
  assert.deepEqual(r.badges.map((b) => [b.label, b.tone]), [["Publishing", "info"]]);
});

test("a slot with no record reads empty", (t) => {
  const home = scratch(t);
  const r = node(home, `const r = await import(mod + "/worker/records.js"); console.log(JSON.stringify(r.readSlot("demo@t9")));`);
  assert.deepEqual([r.stage, r.landing, r.properties, r.badges], [null, null, [], []]);
});

test("a slot shows its landing's stage when that's newer than its agent's own, else the agent's", async () => {
  const { keptStage } = await import(MOD + "/worker/records.js");
  assert.deepEqual(keptStage({}), { name: "", text: "" });
  assert.deepEqual(keptStage({ stage: { name: "building", text: "x", at: "2" } }), { name: "building", text: "x" });
  assert.deepEqual(keptStage({ stage: { name: "building", text: "x", at: "1" }, landing: { state: "pr", at: "2" } }), { name: "pr", text: "" });
  assert.deepEqual(keptStage({ stage: { name: "fixing_review", text: "y", at: "3" }, landing: { state: "pr", at: "2" } }), { name: "fixing_review", text: "y" });
  assert.deepEqual(keptStage({ landing: { state: "closed", at: "2" } }), { name: "", text: "" });
});

// A hub whose list has org/demo and whose group t1 holds it, so demo@t1 is a slot State can name.
