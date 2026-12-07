// The Feature Layer (CLAUDE.md, Features as plugins): a Feature added by writing only its own files and a line in each
// list of Features, into a copy of the mod, runs end to end: its data kept on a real hub by the one command, held to the
// schema, changed by who it lets, on the bus as its own type, and drawn in the Slot view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { textOf, find } from "gpui-kit";
import { MOD, scratch } from "./helpers.js";
import { hubCalls, slotView, SLOT } from "./feature-helpers.js";

// A sample Feature: one note on a slot, its own agent's or the user's, told to the agent when the user changes it.
const DATA = `export default {
  name: "note",
  fields: ["text", "at"],
  empty: () => ({ text: "", at: null }),
  change: (_data, { text, color }, { at, refuse }) => {
    if (!text?.trim()) refuse("A note needs its text.");
    return { text: text.trim(), at, ...(color ? { color } : {}) };
  },
  writers: "own",
  tell: (_change, _before, after) => "Your note is now: " + after.text,
  bus: { type: "note", about: "Your slot's note.", short: "set your slot's note", body: { text: { type: "string", description: "the note" } }, required: ["text"] },
};
`;
const UI = `import { panelSection, note } from "./ui.js";
import { button } from "./ui-controls.js";
import { changeFeature } from "./hub-features.js";
class NoteSection {
  render(t, { name, data }) {
    return [panelSection(t, "Note", button(t, "note-clear", "Done", () => changeFeature("note", name, { text: "done" }))), note(t, data?.text || "No note.")];
  }
}
export default { name: "note", slotSection: NoteSection };
`;

// This checkout's mod copied, the sample Feature added to it by its files and its lines in the two lists alone.
function withSample(t) {
  const mod = join(scratch(t), "mods/coordinator");
  cpSync(MOD, mod, { recursive: true });
  writeFileSync(join(mod, "shared/feature-note.js"), DATA);
  writeFileSync(join(mod, "feature-note.js"), UI);
  const list = (file, from, to) => {
    const was = readFileSync(join(mod, file), "utf8");
    assert.ok(was.includes(from), `${file} lists its Features as ${from}`);
    writeFileSync(join(mod, file), was.replace(from, to));
  };
  list("shared/features.js", "export const FEATURES = [", 'import note from "./feature-note.js";\nexport const FEATURES = [note, ');
  list("features.js", "export const FEATURES = [", 'import note from "./feature-note.js";\nexport const FEATURES = [note, ');
  return mod;
}

test("a Feature added by its own files alone keeps its data on the hub: the user's mod and its slot's agent change it by its rules, the schema holds what it writes, and another slot's agent can't", (t) => {
  const mod = withSample(t);
  const r = hubCalls(t, [
    ["user", ["feature", "note", SLOT, "--change", JSON.stringify({ text: " Ship it " }), "--json"]],
    ["bus", "note", { text: "Shipping" }],
    ["user", ["feature", "note", SLOT, "--change", JSON.stringify({ text: " " })]],
    ["user", ["feature", "note", SLOT, "--change", JSON.stringify({ text: "x", color: "red" })]],
    ["as", "web@t1", ["feature", "note", SLOT, "--change", JSON.stringify({ text: "mine now" })]],
    ["user", ["feature", "nothing", SLOT, "--change", "{}"]],
    ["user", ["feature", "note", "nobody@t9", "--change", JSON.stringify({ text: "x" })]],
    ["user", ["catalog", "note"]],
  ], { mod });
  const [user, agent, empty, undeclared, other, unknown, noSlot, catalog] = r.results;
  assert.equal(user.code, 0, user.stderr);
  assert.equal(JSON.parse(user.stdout).text, "Ship it", "changed by its own rule");
  assert.equal(agent.code, 0, agent.stderr);
  assert.equal(JSON.parse(agent.stdout).text, "Shipping", "its slot's agent changes it through its bus type");
  assert.deepEqual([empty.code, empty.stderr.trim()], [2, "A note needs its text."], "its own refusal");
  assert.equal(undeclared.code, 2);
  assert.match(undeclared.stderr, /slots\.demo@t1\.plugins\.note\.color, which its schema \(schema\.js\) doesn't declare/, "a field it didn't declare is refused");
  assert.deepEqual([other.code, other.stderr.trim()], [2, "An agent can change a slot's note only for its own slot."]);
  assert.deepEqual([unknown.code, unknown.stderr.trim()], [2, "There's no Feature nothing."]);
  assert.equal(noSlot.code, 2, "a slot the hub doesn't have is refused");
  assert.match(catalog.stdout, /note/, "its bus type is in the catalog");
  assert.equal(r.plugins.note.text, "Shipping", "kept in the hub's State, nothing refused written");
  assert.deepEqual(r.sent, [{ from: { name: "coordinator" }, to: SLOT, message: "Your note is now: Ship it" }], "the user's change is told to its agent; its agent's own isn't");
});

test("a Feature added by its own files alone draws its section of the Slot view from its data, and its button changes it through the one command", async () => {
  const mod = withSample({});
  const { view, cx, calls, theme } = await slotView({ note: { text: "Ship it", at: "t" } }, { mod });
  assert.ok(textOf(view.render(theme)).includes("Ship it"), "its data drawn");
  find(view.render(theme), "note-clear").handlers.on_click(null, cx);
  await cx.settle();
  assert.deepEqual(calls.at(-1), ["feature", "note", SLOT, "--change", JSON.stringify({ text: "done" }), "--json"]);
});

test("this checkout's Features are each in both lists, under the same name", async () => {
  const data = (await import(join(MOD, "shared/features.js"))).FEATURES;
  const ui = (await import(join(MOD, "features.js"))).FEATURES;
  for (const f of data) assert.ok(/^[a-z]+(-[a-z]+)*$/.test(f.name), `${f.name}: lowercase words joined by dashes`);
  for (const f of ui.filter((f) => f.slotSection)) assert.ok(data.some((d) => d.name === f.name), `${f.name}: a section of the Slot view draws its data side's data`);
});
