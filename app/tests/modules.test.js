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

test("a scratch home made without its test is removed when the run ends, so runs leave nothing in the temp folder", async () => {
  const { execFileSync } = await import("node:child_process");
  const { existsSync } = await import("node:fs");
  const helpers = new URL("./helpers.js", import.meta.url).href;
  const home = execFileSync(process.execPath, ["--import", new URL("./fakes/register.js", import.meta.url).pathname, "--input-type=module", "-e", `const { scratch } = await import(${JSON.stringify(helpers)}); console.log(scratch());`], { encoding: "utf8" }).trim();
  assert.ok(home.includes("coord-test-"), home);
  assert.equal(existsSync(home), false);
});
