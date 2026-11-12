// Slot records: stage, landing, properties and badges kept per slot on its machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scratch, node } from "./helpers.js";

test("properties and badges are set by name, replaced in place, and cleared without a value", (t) => {
  const home = scratch(t);
  const r = node(home, `
    const r = await import(mod + "/records.js");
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
  const r = node(home, `const r = await import(mod + "/records.js"); console.log(JSON.stringify(r.readSlot("demo@t9")));`);
  assert.deepEqual([r.stage, r.landing, r.properties, r.badges], [null, null, [], []]);
});
