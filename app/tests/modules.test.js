// Every mod module loads: imports name what their modules export.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { MOD } from "./helpers.js";

// Run by Node on hubs, never loaded by the mod (they import node: modules the app doesn't have).
const NODE_ONLY = ["coord.js", "server.js", "land.js", "issues.js", "records.js", "refusal.js", "lock.js", "hc.js", "messages.js", "docs.js", "repo-settings.js", "scripts.js", "throttle.js", "changes.js", "profiles.js", "launch.js"];

for (const f of readdirSync(MOD).filter((f) => f.endsWith(".js") && !NODE_ONLY.includes(f)))
  test(`${f} loads`, async () => {
    assert.ok(await import(join(MOD, f)));
  });

test("mod-sync loads", async () => {
  assert.ok(await import(join(MOD, "../mod-sync/main.js")));
});
