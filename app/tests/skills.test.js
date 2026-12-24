// Skills: the hub's list of installs, made for Claude on the hub and every machine under it, and read back as the
// groups profiles pick from. npx and claude are stand-ins (helpers.js) that install into the machine's home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coord, json, node, hubHome, setHub, env, runningIn, MOD } from "./helpers.js";

const KEYS = "ssh-ed25519 AAAAC3Nzabc root@box\n";
// The machines switched on for agents, the hub's own computer (hub) among them, as Settings writes them.
const switchOn = (home, machines) => setHub(home, { self: "hub", machines });
const view = (home) => json(home, ["skills"]);
// Waits for what runs in the background there (the sync skills add starts) to end.
const quiet = async (home) => { while (runningIn(home).length) await new Promise((r) => setTimeout(r, 20)); };

test("an install is an npx skills source or plugin@org/marketplace-repo; anything else is refused", (t) => {
  const home = hubHome(t);
  const r = node(home, `const s = await import(mod + "/worker/skills.js"); console.log(JSON.stringify(["me/my-skills", "widgetco@Widgetco/widgetco-skills", "rm -rf /", ""].map(s.parse)));`);
  assert.deepEqual(r[0], { kind: "npx", source: "me/my-skills" });
  assert.deepEqual(r[1], { kind: "plugin", source: "widgetco@Widgetco/widgetco-skills", plugin: "widgetco", marketplace: "Widgetco/widgetco-skills" });
  assert.deepEqual(r.slice(2), [null, null]);
  assert.equal(coord(home, ["skills", "add", "a b"]).code, 2);
});

test("every machine has the shipped Default and Extra skills, unpacked from coord's bundle", (t) => {
  const home = hubHome(t);
  const v = view(home);
  assert.deepEqual(v.shipped.map((g) => g.title), ["Default", "Extra"]);
  assert.ok(v.shipped[0].skills.includes("git-workflow"));
  assert.ok(v.shipped[0].skills.includes("plan"), "planning, given to every agent (plans.test.js)");
  assert.ok(existsSync(join(home, ".local/state/coordinator/skills-shipped/default/git-workflow/SKILL.md")));
});

// What a strict YAML reader rejects in a value of a skill's front matter, or null: Claude Code is lenient, but other
// agents skip a skill whose front matter they can't read.
function yamlProblem(value) {
  if (value.startsWith('"')) try { return JSON.parse(value) && null; } catch { return "a double-quoted value that isn't one string"; }
  if (value.startsWith("'")) return /^'(?:[^']|'')*'$/.test(value) ? null : "a single-quoted value that isn't one string";
  if (/^[-?:,[\]{}#&*!|>%@`]/.test(value)) return "starts with a YAML indicator";
  return value.includes(": ") || value.includes(" #") || value.endsWith(":") ? "holds ': ' or ' #' unquoted" : null;
}

test("every shipped skill has front matter a strict YAML reader takes, named for its folder", () => {
  for (const bad of ["Owns it: the entry point", "- a list", "x #comment", '"unclosed', "'it's'"]) assert.ok(yamlProblem(bad), bad);
  for (const good of ['"Owns it: the entry point"', "plain words, fine", "'it''s'"]) assert.equal(yamlProblem(good), null, good);
  const seen = [];
  for (const kind of ["default", "extra"]) {
    const dir = join(MOD, "../../../skills", kind, "skills");
    for (const name of readdirSync(dir)) {
      const front = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(join(dir, name, "SKILL.md"), "utf8"));
      assert.ok(front, `${name}: no front matter`);
      const top = {};
      for (const line of front[1].split("\n")) {
        const m = /^( *)([A-Za-z_][\w-]*):(?: (.*))?$/.exec(line);
        assert.ok(m, `${name}: not a "key: value" line: ${line}`);
        if (m[3]) assert.equal(yamlProblem(m[3]), null, `${name}: ${m[2]}`);
        if (!m[1]) top[m[2]] = m[3] ?? "";
      }
      assert.equal(top.name, name);
      assert.ok(top.description, `${name}: no description`);
      seen.push(name);
    }
  }
  assert.equal(new Set(seen).size, seen.length, "no name shipped twice");
});

test("the shipped github skill tells an agent to read other repos from git and do GitHub work on the bus, never gh", (t) => {
  const home = hubHome(t);
  view(home);
  const skill = readFileSync(join(home, ".local/state/coordinator/skills-shipped/default/github/SKILL.md"), "utf8");
  const ours = skill.slice(skill.indexOf("## Agents Coordinator started"), skill.indexOf("## Everywhere else"));
  assert.ok(ours.length > 0 && skill.indexOf("## Agents Coordinator started") < skill.indexOf("## The rule"), "its Coordinator section comes before the gh rules");
  assert.match(ours, /<development>\/repos\/<org>\/<repo>/, "the machine's checkouts");
  assert.match(ours, /git clone -q --depth 1 https:\/\/github\.com\/<org>\/<repo>\.git <scratchpad>/, "a read-only clone of its own");
  assert.match(ours, /commit nothing there/);
  for (const type of ["push", "step", "pr", "changes", "github", "open", "secret"]) assert.match(ours, new RegExp(`\`${type}\``), type);
  for (const other of ["gh-stack", "setup-matt-pocock-skills", "triage", "to-tickets", "wizard", "starts work from a GitHub issue"]) assert.ok(ours.includes(other), other);
  assert.doesNotMatch(ours, /gh repo clone <|gh api repos/, "never tells it to read through gh");
});

test("an install is made on the hub and on every machine under it, each machine's state kept; its skills become a group", async (t) => {
  const home = hubHome(t);
  coord(home, ["machine", "add", "box", "u@box"], home, KEYS);
  switchOn(home, ["hub", "box"]);
  assert.equal(json(home, ["skills", "add", "me/my-skills"]).added, true);
  assert.equal(json(home, ["skills", "add", "tools@acme/market"]).added, true);
  coord(home, ["skills", "sync"]);
  const v = view(home);
  const npx = v.installs.find((i) => i.source === "me/my-skills");
  assert.deepEqual(Object.keys(npx.machines), ["hub", "box"], "exactly the machines switched on");
  assert.deepEqual(npx.machines.hub.state, "ok", "the hub's own computer, directly");
  assert.deepEqual(npx.machines.box.state, "ok", "through coord on the machine");
  assert.equal(npx.group, "me-my-skills");
  assert.equal(npx.skills, 1);
  assert.ok(existsSync(join(home, "m/box/.claude/skills/my-skills-skill/SKILL.md")), "installed for Claude there");
  const plugin = v.installs.find((i) => i.kind === "plugin");
  assert.equal(plugin.group, "tools");
  assert.deepEqual(v.groups.map((g) => g.name), ["default", "extra", "me-my-skills", "tools"]);
  assert.match(readFileSync(join(home, ".installs.log"), "utf8"), /npx -y skills add me\/my-skills -g -a claude-code -s \* -y/);
  assert.match(readFileSync(join(home, ".installs.log"), "utf8"), /claude plugin install tools@market --scope user/);
});

test("a machine that can't install says why, and a machine switched on later gets every install at the next sync", async (t) => {
  const home = hubHome(t);
  switchOn(home, ["hub"]);
  writeFileSync(join(home, ".refuse-installs"), "");
  json(home, ["skills", "add", "me/my-skills"]);
  coord(home, ["skills", "sync"]);
  const failed = Object.values(view(home).installs[0].machines)[0];
  assert.deepEqual([failed.state, failed.error], ["failed", "npm error could not reach the registry"]);
  await quiet(home); // or it could install on late before it's read as missing
  coord(home, ["machine", "add", "late", "u@late"], home, KEYS);
  switchOn(home, ["hub", "late"]);
  assert.equal(view(home).installs[0].machines.late.state, "missing");
  coord(home, ["skills", "sync"]);
  assert.equal(view(home).installs[0].machines.late.state, "ok");
});

// How many times an install was tried on this machine.
const tries = (home) => readFileSync(join(home, ".installs.log"), "utf8").split("\n").filter((l) => l.includes("skills add")).length;

test("the sync an added install starts, running after another already tried it, leaves its failure as it is", async (t) => {
  const home = hubHome(t);
  switchOn(home, ["hub"]);
  writeFileSync(join(home, ".refuse-installs"), "");
  // The lock is held as it starts, so it can't run first, then it's stopped until the other has ended.
  const lock = join(home, ".local/state/coordinator/hub/skills-sync.lock");
  mkdirSync(lock);
  json(home, ["skills", "add", "me/my-skills"]);
  const background = runningIn(home);
  assert.equal(background.length, 1, "the sync skills add started");
  process.kill(background[0], "SIGSTOP");
  rmSync(lock, { recursive: true });
  coord(home, ["skills", "sync"]);
  const failed = view(home).installs[0].machines.hub;
  assert.equal(failed.state, "failed");
  process.kill(background[0], "SIGCONT");
  await quiet(home);
  assert.equal(tries(home), 1, "not tried again");
  assert.deepEqual(view(home).installs[0].machines.hub, failed);
  rmSync(join(home, ".refuse-installs"));
  coord(home, ["skills", "sync"]);
  assert.equal(view(home).installs[0].machines.hub.state, "ok", "a sync asked for since tries it again");
});

test("a sync asked for while an install is being tried tries it again when that fails", async (t) => {
  const home = hubHome(t);
  switchOn(home, ["hub"]);
  writeFileSync(join(home, ".hold-installs"), "");
  json(home, ["skills", "add", "me/my-skills"]);
  const log = join(home, ".installs.log");
  while (!existsSync(log)) await new Promise((r) => setTimeout(r, 20));
  const sync = spawn(process.execPath, [join(MOD, "hub/hub-run.js"), "skills", "sync"], { cwd: home, env: env(home), stdio: "ignore" });
  const exited = new Promise((resolve) => sync.on("exit", resolve));
  await new Promise((r) => setTimeout(r, 500));
  writeFileSync(join(home, ".refuse-installs"), "");
  rmSync(join(home, ".hold-installs"));
  assert.equal(await exited, 0);
  assert.equal(tries(home), 2);
  assert.equal(view(home).installs[0].machines.hub.state, "failed");
});

test("removing an install takes it off the list and uninstalls it everywhere", async (t) => {
  const home = hubHome(t);
  switchOn(home, ["hub"]);
  json(home, ["skills", "add", "me/my-skills"]);
  coord(home, ["skills", "sync"]);
  assert.equal(json(home, ["skills", "rm", "me/my-skills"]).removed, true);
  assert.deepEqual(view(home).installs, []);
  coord(home, ["skills", "uninstall-everywhere", JSON.stringify({ kind: "npx", source: "me/my-skills" })]);
  assert.ok(!existsSync(join(home, ".claude/skills/my-skills-skill")));
});

test("why an install failed is read from what it printed, stdout included, without its colors and spinners", (t) => {
  const home = hubHome(t);
  const out = "◒  Cloning repository…\u001b[1G\u001b[J■  Failed to clone repository\n│\n│  [SKILLS_GIT_AUTH_FAILED] Authentication failed for https://github.com/org/private.git.\n│\n└  Installation failed\n\u001b[1G\u001b[J■  Canceled";
  const r = node(home, `const s = await import(mod + "/worker/skills.js"); console.log(JSON.stringify([s.reason(${JSON.stringify(out)}), s.reason("plain\\nlast words\\n")]));`);
  assert.deepEqual(r, ["[SKILLS_GIT_AUTH_FAILED] Authentication failed for https://github.com/org/private.git.", "last words"]);
});

test("a skills sync whose hub is removed under it ends with an error at once, never spinning on the log's lock", async (t) => {
  const home = hubHome(t);
  switchOn(home, ["hub"]);
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "skills.set", installs: [{ kind: "npx", source: "me/my-skills" }] }); console.log("{}");`);
  writeFileSync(join(home, ".hold-installs"), "");
  const sync = spawn(process.execPath, [join(MOD, "hub/hub-run.js"), "skills", "sync"], { cwd: home, env: env(home), stdio: ["ignore", "ignore", "pipe"] });
  t.after(() => sync.kill("SIGKILL"));
  let err = "";
  sync.stderr.on("data", (d) => (err += d));
  const exited = new Promise((resolve) => sync.on("exit", resolve));
  const log = join(home, ".installs.log");
  for (let i = 0; i < 200 && !(existsSync(log) && readFileSync(log, "utf8").includes("skills add")); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(readFileSync(log, "utf8"), /skills add me\/my-skills/, "held mid-install");
  // Its hold file goes first, so the held install can wake and finish into the home as it's removed: removed again
  // until it's gone (rmSync's maxRetries only retries the last rmdir, never what was written after its listing).
  for (;;) {
    try {
      rmSync(home, { recursive: true, force: true });
      break;
    } catch (e) {
      if (e.code !== "ENOTEMPTY") throw e;
    }
  }
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r("still running"), 5000))]);
  assert.notEqual(code, "still running", "ended within 5 seconds");
  assert.notEqual(code, 0);
  assert.match(err, /Can't take the lock .*\.lock: ENOENT/);
});

test("a skills sync that waited for another runs itself once that ends, so an install added as the other finished is made", async (t) => {
  const home = hubHome(t);
  switchOn(home, ["hub"]);
  node(home, `const { hubLog } = await import(mod + "/worker/hub-log.js"); hubLog().append({ type: "skills.set", installs: [{ kind: "npx", source: "me/my-skills" }] }); console.log("{}");`);
  // Another sync's lock, held as one that has just found nothing left holds it before letting go.
  const lock = join(home, ".local/state/coordinator/hub/skills-sync.lock");
  mkdirSync(lock);
  const sync = spawn(process.execPath, [join(MOD, "hub/hub-run.js"), "skills", "sync"], { cwd: home, env: env(home), stdio: ["ignore", "ignore", "pipe"] });
  t.after(() => sync.kill("SIGKILL"));
  let err = "";
  sync.stderr.on("data", (d) => (err += d));
  const exited = new Promise((resolve) => sync.on("exit", resolve));
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(!existsSync(join(home, ".installs.log")), "nothing installed while the other holds the lock");
  rmSync(lock, { recursive: true });
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r("still running"), 30000).unref())]);
  assert.equal(code, 0, err);
  assert.equal(view(home).installs[0].machines.hub.state, "ok");
});
