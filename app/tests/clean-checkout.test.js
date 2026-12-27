// mise run app-test fails a run that leaves the checkout changed, and refuses a second at once in one checkout: the task
// itself, run in a scratch checkout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scratch } from "./helpers.js";
import { until } from "./until.js";

const TASK = fileURLToPath(new URL("../../mise-tasks/app-test", import.meta.url));

function checkout(t, tests) {
  const root = scratch(t);
  mkdirSync(join(root, "app/tests/fakes"), { recursive: true });
  writeFileSync(join(root, "app/tests/fakes/register.js"), "");
  for (const [name, body] of Object.entries(tests)) writeFileSync(join(root, "app/tests", name), `import { test } from "node:test";\nimport { writeFileSync } from "node:fs";\n${body}\n`);
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("sh", ["-c", "git add -A && git -c user.name=t -c user.email=t@t commit -qm init"], { cwd: root });
  // An edit already in the checkout before the run is the developer's, never the run's.
  writeFileSync(join(root, "mine.txt"), "in progress");
  return root;
}
// Without the runner's own NODE_TEST_CONTEXT, so the task's node --test runs its files rather than reporting to this one.
const as = (root) => {
  const { NODE_TEST_CONTEXT, ...rest } = process.env;
  return { cwd: root, env: { ...rest, MISE_PROJECT_ROOT: root }, encoding: "utf8" };
};
const run = (root, ...files) => spawnSync("bash", [TASK, ...files], as(root));

test("a test run that writes into the checkout fails, naming what it left", (t) => {
  const root = checkout(t, { "leak.test.js": 'test("leaks", () => writeFileSync("app/coordinator-state.json", "{}"));' });
  const r = run(root);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /left the checkout changed/);
  assert.match(r.stderr, /\?\? app\/coordinator-state\.json/);
  assert.doesNotMatch(r.stderr, /mine\.txt/, "what was there before the run isn't the run's");
});

test("a test run that leaves the checkout as it was passes", (t) => {
  const root = checkout(t, { "clean.test.js": 'test("clean", () => {});' });
  const r = run(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stderr, "");
});

test("a second test run at once in one checkout is refused, disturbing nothing; one killed holds up no later run", async (t) => {
  const outside = scratch(t);
  const [began, go] = ["began", "go"].map((n) => join(outside, n));
  const root = checkout(t, {
    "slow.test.js": `import { existsSync } from "node:fs";\ntest("slow", async () => { writeFileSync(${JSON.stringify(began)}, String(process.pid)); while (!existsSync(${JSON.stringify(go)})) await new Promise((r) => setTimeout(r, 20)); });`,
    "clean.test.js": 'test("clean", () => {});',
  });
  const start = () => {
    const p = spawn("bash", [TASK, "app/tests/slow.test.js"], { ...as(root), detached: true, stdio: "ignore" });
    const ended = new Promise((r) => p.on("close", (code) => r(code)));
    t.after(() => {
      try {
        process.kill(-p.pid, "SIGKILL");
      } catch {}
    });
    return { p, ended };
  };
  const first = start();
  await until(() => existsSync(began));
  const second = run(root, "app/tests/clean.test.js");
  assert.equal(second.status, 1, second.stdout + second.stderr);
  assert.match(second.stderr, new RegExp(`Another mise run app-test is running in this checkout \\(process ${first.p.pid}\\)`));
  assert.doesNotMatch(second.stdout, /clean/, "none of its tests run");
  writeFileSync(go, "");
  assert.equal(await first.ended, 0, "the first goes on to its end");
  execFileSync("rm", [go, began]);
  const killed = start();
  await until(() => existsSync(began));
  // The run alone, its tests left running: nothing of it lets go of anything itself.
  process.kill(killed.p.pid, "SIGKILL");
  await until(() => killed.p.signalCode);
  const after = run(root, "app/tests/clean.test.js");
  assert.equal(after.status, 0, after.stdout + after.stderr);
  writeFileSync(go, "");
});
