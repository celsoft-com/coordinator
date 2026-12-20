// A dialog closes the overlay it was opened in by the id it read as its copy was made: a copy replaced while it waited
// (Mod sync's reload) reads no overlay from props() once its task settles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MOD } from "./helpers.js";

test("no mod file closes an overlay by reading props() as it closes", () => {
  const late = readdirSync(MOD).filter((f) => f.endsWith(".js") && /closeOverlay\(\s*props\(\)/.test(readFileSync(join(MOD, f), "utf8")));
  assert.deepEqual(late, []);
});
