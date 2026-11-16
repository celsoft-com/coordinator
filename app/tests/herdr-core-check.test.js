// app-check holds the installed herdr-core to the version herdr-core-check last passed on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scratch } from "./helpers.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const checked = JSON.parse(readFileSync(join(HERE, "herdr-core-checked.json"), "utf8")).hc;

// herdr-core.js --stale, run with only a stand-in hc that says it's `version` (none at all when null).
function stale(t, version) {
  const home = scratch(t);
  const bin = join(home, "bin");
  mkdirSync(bin);
  if (version) {
    writeFileSync(join(bin, "hc"), `#!/bin/sh\n[ "$1" = --version ] && echo "hc ${version}" && exit 0\nexit 1\n`);
    chmodSync(join(bin, "hc"), 0o755);
  }
  const r = spawnSync(process.execPath, [join(HERE, "herdr-core.js"), "--stale"], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home } });
  return { code: r.status, said: (r.stdout + r.stderr).trim() };
}

test("app-check passes while herdr-core is the version last checked", (t) => {
  assert.deepEqual(stale(t, checked), { code: 0, said: `herdr-core ${checked}: checked` });
});

test("app-check fails once herdr-core updates, naming the check to run", (t) => {
  assert.deepEqual(stale(t, "99.0.0"), { code: 1, said: `herdr-core is 99.0.0, checked against ${checked}: run mise run herdr-core-check` });
});

test("app-check fails where herdr-core isn't installed, saying so", (t) => {
  const r = stale(t, null);
  assert.equal(r.code, 1);
  assert.match(r.said, /^herdr-core isn't installed here/);
});
