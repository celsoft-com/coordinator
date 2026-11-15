// A slot's agent tab runs agentArgv in herdr-core's bare terminal, whose PATH may hold node but not claude: the
// agent's start finds claude on the PATH the user's login shell gives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { scratch, MOD } from "./helpers.js";

const { agentArgv, COORD_HOME } = await import(join(MOD, "shared", "shared.js"));

const script = (path, text) => {
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
};

test("an agent's tab finds claude on the login shell's PATH, though node is on the terminal's own", (t) => {
  const home = scratch(t);
  const bin = join(home, COORD_HOME, "bin");
  const theirs = join(home, "login-bin");
  const terminal = join(home, "terminal-bin");
  for (const d of [bin, theirs, terminal]) mkdirSync(d, { recursive: true });
  script(join(bin, "coord"), 'echo "args:$*"; command -v node; command -v claude || echo "no claude"');
  script(join(terminal, "node"), "exit 0");
  script(join(theirs, "claude"), "exit 0");
  const shell = join(home, "login-shell");
  script(shell, `PATH="${theirs}:/usr/bin:/bin"; eval "$2"`);
  const [cmd, ...args] = agentArgv(true);
  const r = spawnSync(cmd, args, { encoding: "utf8", env: { HOME: home, SHELL: shell, PATH: `${terminal}:/usr/bin:/bin` } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split("\n"), ["args:agent --resume", join(terminal, "node"), join(theirs, "claude")]);
});
