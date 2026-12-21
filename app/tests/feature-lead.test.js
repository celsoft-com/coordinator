// Lead (feature-lead.js): Make lead and Stop leading, from a slot's Slot view and the popup its row opens on a right
// click, running the hub's `group lead`, which makes it its group's lead and tells it so.
import { test } from "node:test";
import assert from "node:assert/strict";
import { find, textOf } from "gpui-kit";
import { scratch, makeHub, coord, node, placeOn } from "./helpers.js";
import { slotView, SLOT } from "./feature-helpers.js";

const GROUPS = { default: { name: "Default" }, t1: { name: "t1", loose: true }, team: { name: "Team" } };
const inTeam = (lead = null) => ({ state: { groups: { ...GROUPS, team: { ...GROUPS.team, lead } } }, record: { group: "team" } });
const asked = (calls) => calls.filter((c) => c.includes("lead")).map((c) => c.slice(0, c.indexOf("lead") + 3));

test("Make lead, from the Slot view or the row's right click, makes the slot its group's lead, and the hub tells it so", async (t) => {
  const v = await slotView({}, inTeam());
  const button = find(v.view.render(v.theme), "slot-lead");
  assert.equal(button.tooltip, "Make lead of Team");
  button.handlers.on_click(null, v.cx);
  await v.cx.settle();
  const args = v.calls.find((c) => c.includes("lead"));
  assert.deepEqual(asked(v.calls), [["group", "lead", "team", SLOT]]);

  // The right click's popup has it too, above the groups to move it into, and closes as it runs it.
  v.calls.length = 0;
  const menu = v.popup({ dialog: "move-group", slot: SLOT });
  const row = find(menu.render(v.cx), "menu-lead");
  assert.ok(row && find(menu.render(v.cx), "mg-list"), "Make lead beside Move to group");
  row.handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.equal(v.fake.closed.length, 1);
  assert.deepEqual(asked(v.calls), [["group", "lead", "team", SLOT]]);

  // What the mod asked, run on a real hub: the slot leads Team and is told so with the lead's brief, from the user.
  const home = scratch(t);
  makeHub(home);
  coord(home, ["repos", "add", "org/demo"]);
  placeOn(home, "demo", "t1", "team");
  const r = node(home, `
    const { runHere } = await import(mod + "/worker/coord.js");
    const { hubLog } = await import(mod + "/worker/hub-log.js");
    const sent = [];
    const methods = { send: (m) => (sent.push({ from: m.from?.name ?? m.from?.slot, to: m.to, message: m.message }), { state: "delivered" }) };
    const x = await runHere(${JSON.stringify(args)}, { methods });
    console.log(JSON.stringify({ code: x.code, err: x.stderr, lead: hubLog().state().groups.team.lead, sent }));`);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.lead, SLOT);
  assert.deepEqual(r.sent.map((m) => m.to), [SLOT, SLOT]);
  assert.match(r.sent[0].message, /^You lead the group team: its other slots follow you/);
  assert.match(r.sent[1].message, /^Your current Step, lead\/tasks:\nYou lead team\./, "its lead Runbook put next, its first Step handed over");
});

test("Stop leading, on a slot that leads, clears its group's lead", async () => {
  const v = await slotView({}, inTeam(SLOT));
  const button = find(v.view.render(v.theme), "slot-lead");
  assert.equal(button.tooltip, "Stop leading Team");
  button.handlers.on_click(null, v.cx);
  await v.cx.settle();
  assert.deepEqual(asked(v.calls), [["group", "lead", "team", "none"]]);
  const menu = v.popup({ dialog: "move-group", slot: SLOT });
  assert.match(textOf(find(menu.render(v.cx), "menu-lead")), /Stop leading/);
});

test("neither a loose slot of the default group nor the Error Watcher's slot offers Make lead", async () => {
  const loose = await slotView({}, { state: { groups: GROUPS } });
  assert.ok(!find(loose.view.render(loose.theme), "slot-lead"));
  assert.ok(!find(loose.popup({ dialog: "move-group", slot: SLOT }).render(loose.cx), "menu-lead"));
  const watcher = await slotView({}, { state: { ...inTeam().state, errorWatch: { slot: SLOT } }, record: { group: "team" } });
  assert.ok(!find(watcher.view.render(watcher.theme), "slot-lead"));
  assert.ok(!find(watcher.popup({ dialog: "move-group", slot: SLOT }).render(watcher.cx), "menu-lead"));
});
