// Every mod module loads: imports name what their modules export.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { MOD } from "./helpers.js";

// The mod's own modules, and coord's shared/ that the mod loads too (worker/ and hub/ run only under Node).
for (const f of [...readdirSync(MOD).filter((f) => f.endsWith(".js")), ...readdirSync(join(MOD, "shared")).filter((f) => f.endsWith(".js")).map((f) => `shared/${f}`)])
  test(`${f} loads`, async () => {
    assert.ok(await import(join(MOD, f)));
  });
