// GitHub by org: learned from an org's repos, set by the user, written where a repo lacks it; gh acts as its account.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, coord, json, sh, node, env } from "./helpers.js";

function gh(home) {
  env(home);
  writeFileSync(join(home, ".test-bin/gh"), `#!/bin/sh
case "$1 $2" in
  "auth status") printf '  ✓ Logged in to github.com account alice (x)\\n  ✓ Logged in to github.com account alice-work (x)\\n' ;;
  "auth token") shift 2; while [ "$1" ]; do [ "$1" = --user ] && { echo "token-$2"; exit 0; }; shift; done ;;
esac
`);
  chmodSync(join(home, ".test-bin/gh"), 0o755);
}

test("GitHub by org: learned from its repos, the user's choice over it, written only where a repo lacks it; gh gets that account's token", (t) => {
  const home = scratch(t);
  makeHub(home);
  gh(home);
  const demo = makeRepo(home, "demo");
  const other = makeRepo(home, "other");
  sh(home, "git config --local github.user alice-work && git config --local user.email a@work.example && git config --local user.name 'Alice W'", demo);
  sh(home, "git config --local user.email mine@example.com", other);
  let r = json(home, ["github"]);
  assert.deepEqual(r.accounts, ["alice", "alice-work"]);
  assert.deepEqual(r.orgs.org, { login: "alice-work", name: "Alice W", email: "a@work.example", from: "repos" });
  assert.match(coord(home, ["github", "apply", "other"]).out, /Set github\.user, user\.name/);
  assert.equal(sh(home, "git config --local user.email", other).trim(), "mine@example.com", "never over what's there");
  assert.equal(sh(home, "git config --local github.user", other).trim(), "alice-work");
  coord(home, ["github", "set", "org", "--login", "alice", "--email", "alice@example.com"]);
  r = json(home, ["github"]);
  assert.equal(r.orgs.org.login, "alice");
  assert.equal(r.orgs.org.from, "yours");
  const e = node(home, `const { ghEnv } = await import(mod + "/accounts.js"); console.log(JSON.stringify({ token: ghEnv(${JSON.stringify(demo)}).GH_TOKEN }));`);
  assert.equal(e.token, "token-alice-work");
  coord(home, ["github", "set", "org", "--forget"]);
  assert.equal(json(home, ["github"]).orgs.org.from, "repos");
});
