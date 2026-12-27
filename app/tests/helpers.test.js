// The tests' own scratch homes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { scratch, env } from "./helpers.js";
import { until } from "./until.js";

test("a scratch home is removed after its test even while a process it set going detached still writes there, and that process is ended", async (t) => {
  const hooks = [];
  const home = scratch({ after: (f) => hooks.push(f) });
  // As a hub's detached `github give` does: it outlives the test, writing the hub's log under the home.
  const writer = spawn(process.execPath, ["-e", `const fs = require("node:fs"); const dir = process.env.HOME + "/.local/state/coordinator/log";
    for (let i = 0; ; i++) { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(dir + "/" + (i % 50), "x"); } catch {} }`], { env: env(home), detached: true, stdio: "ignore" });
  writer.unref();
  t.after(() => writer.kill("SIGKILL"));
  while (!existsSync(join(home, ".local/state/coordinator/log/1"))) await new Promise((r) => setTimeout(r, 10));
  for (const f of hooks) await f();
  assert.ok(!existsSync(home), "the home is gone");
  assert.equal(await until(() => writer.signalCode, "the writer's end"), "SIGKILL");
});

test("a scratch home made without its test is removed when the run ends, so runs leave nothing in the temp folder", async () => {
  const { execFileSync } = await import("node:child_process");
  const { existsSync } = await import("node:fs");
  const helpers = new URL("./helpers.js", import.meta.url).href;
  const home = execFileSync(process.execPath, ["--import", new URL("./fakes/register.js", import.meta.url).pathname, "--input-type=module", "-e", `const { scratch } = await import(${JSON.stringify(helpers)}); console.log(scratch());`], { encoding: "utf8" }).trim();
  assert.ok(home.includes("coord-test-"), home);
  assert.equal(existsSync(home), false);
});
