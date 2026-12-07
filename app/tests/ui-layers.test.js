// The UI is layered: ui-scale.js (measures) under ui-controls.js (controls and surfaces, drawn from the measures)
// under ui.js (pieces laid out from controls) under the views. Each layer uses only those below it, and only
// ui-controls.js styles anything, so one kind of thing looks the same everywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MOD } from "./helpers.js";

const LAYERS = ["ui-scale.js", "ui-controls.js", "ui.js"];
const STYLE = /\.(text_size|text_color|line_height|font_medium|font_semibold|font_family|bg|rounded|border_color|border_1|border_b|border_t|border_r|hover|opacity|cursor_pointer)\(|\bsvg\(/g;
const views = readdirSync(MOD).filter((f) => /(-view|-dialog)\.js$|^feature-.*\.js$|^(profile-form|main|layout)\.js$/.test(f));
const imports = (file) => [...readFileSync(join(MOD, file), "utf8").matchAll(/from "\.\/([^"]+)"/g)].map((m) => m[1]);

test("each UI layer imports only the layers below it", () => {
  LAYERS.forEach((file, n) => {
    const above = LAYERS.slice(n + 1);
    assert.deepEqual(imports(file).filter((f) => above.includes(f) || f === file), [], `${file} uses a layer above it`);
    assert.ok(!imports(file).some((f) => views.includes(f)), `${file} uses a view`);
  });
  assert.deepEqual(imports("ui-scale.js"), [], "the measures depend on nothing");
});

test("only ui-controls.js styles: the pieces and the views lay out what it draws, never styling their own", () => {
  const styled = [];
  for (const file of ["ui.js", ...views]) {
    const lines = readFileSync(join(MOD, file), "utf8").split("\n");
    lines.forEach((l, i) => { if (l.match(STYLE)) styled.push(`${file}:${i + 1}: ${l.trim().slice(0, 120)}`); });
  }
  assert.deepEqual(styled, []);
});

test("sizes come from the measures: no control is given a size of its own", () => {
  const sized = [];
  for (const file of ["ui.js", ...views]) {
    readFileSync(join(MOD, file), "utf8").split("\n").forEach((l, i) => { if (/\b(text_size|font_size)\b|size: 1\d/.test(l) && !/EditorState/.test(l)) sized.push(`${file}:${i + 1}`); });
  }
  assert.deepEqual(sized, []);
});
