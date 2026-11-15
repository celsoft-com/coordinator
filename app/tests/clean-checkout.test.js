// mise run app-test fails a run that leaves the checkout changed: the task itself, run in a scratch checkout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scratch } from "./helpers.js";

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
const run = (root) => {
  const { NODE_TEST_CONTEXT, ...rest } = process.env;
  return spawnSync("bash", [TASK], { cwd: root, env: { ...rest, MISE_PROJECT_ROOT: root }, encoding: "utf8" });
};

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
