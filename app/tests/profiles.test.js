// Profiles: what a repo's agents get on a hub, and an agent's start built from them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, readFileSync, readlinkSync, chmodSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, coord, node, sh, env, MOD } from "./helpers.js";

function skills(home) {
  for (const n of ["review", "plan", "secret-sauce"]) {
    mkdirSync(join(home, "my-skills", n), { recursive: true });
    writeFileSync(join(home, "my-skills", n, "SKILL.md"), `---\nname: ${n}\n---\n`);
  }
  return join(home, "my-skills");
}

function profile(home, name, p) {
  mkdirSync(join(home, ".local/state/coordinator/hub/profiles"), { recursive: true });
  writeFileSync(join(home, ".local/state/coordinator/hub/profiles", `${name}.json`), JSON.stringify(p));
}

test("profiles on for a repo: the repo's own first, then the user's on for it; combined, skills add up and the later setup wins", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  mkdirSync(join(checkout, ".coordinator/profiles"), { recursive: true });
  writeFileSync(join(checkout, ".coordinator/profiles/team.json"), JSON.stringify({ skills: { "~/my-skills": ["review"] }, agent: { model: "sonnet" }, handlers: { landed: ["Tell the team channel."] } }));
  sh(home, "git add .coordinator && git commit -q -m profiles && git push -q", checkout);
  profile(home, "mine", { on_for: ["*"], skills: { "~/my-skills": ["plan"] }, agent: { model: "opus", effort: "high" }, handlers: { agent_started: ["Be brief."] }, actions: [{ label: "Release", task: "Cut a release." }] });
  profile(home, "other", { on_for: ["api"], skills: { "~/my-skills": "all" } });
  const r = JSON.parse(execFileSync("node", [join(MOD, "coord.js"), "profiles", "--repo", "demo"], { env: env(home), encoding: "utf8" }));
  assert.deepEqual(r.map((p) => [p.name, p.from]), [["team", "repo"], ["mine", "yours"]]);
  const c = JSON.parse(execFileSync("node", [join(MOD, "coord.js"), "profiles", "--repo", "demo", "--combined"], { env: env(home), encoding: "utf8" }));
  assert.deepEqual(c.skills, { "~/my-skills": ["review", "plan"] });
  assert.deepEqual(c.agent, { model: "opus", effort: "high" });
  assert.deepEqual(c.handlers, { landed: ["Tell the team channel."], agent_started: ["Be brief."] });
  assert.deepEqual(c.actions, [{ label: "Release", task: "Cut a release.", profile: "mine" }]);
});

test("a profile that's wrong is refused, saying what's wrong", (t) => {
  const home = scratch(t);
  makeHub(home);
  profile(home, "bad", { handlers: { someday: ["x"] } });
  const r = coord(home, ["profiles"]);
  assert.match(r.err, /Your profile bad: there's no event someday/);
});

test("an agent's start: the brief and its start handlers as its system prompt, its skills as a plugin, its setup as flags, kept messages first", (t) => {
  const home = scratch(t);
  makeHub(home);
  skills(home);
  makeRepo(home, "demo");
  profile(home, "mine", { on_for: ["*"], skills: { "~/my-skills": ["review", "missing-one"] }, agent: { model: "opus", permission_mode: "auto" }, handlers: { agent_started: ["Be brief."] } });
  const demo = startSlot(home, "demo", "t1");
  const r = node(home, `
    const { launchArgs } = await import(mod + "/launch.js");
    console.log(JSON.stringify(launchArgs({ slot: { repo: "demo", track: "t1" }, cwd: ${JSON.stringify(demo)}, state: process.env.HOME + "/state", first: "From the user: hi" })));`);
  const a = r.args;
  const prompt = a[a.indexOf("--append-system-prompt") + 1];
  assert.match(prompt, /^You are the agent for demo on track t1/);
  assert.match(prompt, /\n\nBe brief\.$/);
  assert.deepEqual(a.slice(a.indexOf("--model"), a.indexOf("--model") + 4), ["--model", "opus", "--permission-mode", "auto"]);
  const plugin = a[a.indexOf("--plugin-dir") + 1];
  assert.equal(readlinkSync(join(plugin, "skills/review")), join(home, "my-skills/review"));
  assert.ok(existsSync(join(plugin, ".claude-plugin/plugin.json")));
  assert.deepEqual(a.slice(-3), ["--name", "demo@t1", "From the user: hi"]);
  assert.deepEqual(r.missing, ["~/my-skills:missing-one"]);
});

test("coord agent runs Claude in the slot's terminal; a resume with nothing to continue starts afresh", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t2");
  const bin = join(home, "claude-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "claude"), `#!/bin/sh\necho "$1" >> "${home}/claude.log"\ncase "$1" in --continue) exit 1 ;; esac\nexit 0\n`);
  chmodSync(join(bin, "claude"), 0o755);
  execFileSync("node", [join(MOD, "coord.js"), "agent", "--resume"], { cwd: demo, env: { ...env(home), PATH: `${bin}:${env(home).PATH}` }, encoding: "utf8" });
  const log = readFileSync(join(home, "claude.log"), "utf8").trim().split("\n");
  assert.deepEqual(log, ["--continue", "--append-system-prompt"]);
});

test("reminders: the agent's plugin runs coord remind as each turn starts, which gives each reminder every so many turns", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  profile(home, "mine", { on_for: ["*"], reminders: [{ every: 2, text: "Commit as you go." }, { every: 3, text: "Check the plan." }] });
  const demo = startSlot(home, "demo", "t3");
  const r = node(home, `
    const { launchArgs } = await import(mod + "/launch.js");
    console.log(JSON.stringify(launchArgs({ slot: { repo: "demo", track: "t3" }, cwd: ${JSON.stringify(demo)}, state: process.env.HOME + "/.local/state/coordinator" })));`);
  const plugin = r.args[r.args.indexOf("--plugin-dir") + 1];
  const hook = JSON.parse(readFileSync(join(plugin, "hooks/hooks.json"), "utf8")).hooks.UserPromptSubmit[0].hooks[0].command;
  assert.match(hook, /coord\.js" remind$/);
  const turns = [1, 2, 3, 4, 5, 6].map(() => coord(home, ["remind"], demo).out.trim());
  assert.deepEqual(turns, ["", "Commit as you go.", "Check the plan.", "Commit as you go.", "", "Commit as you go.\n\nCheck the plan."]);
  profile(home, "bad", { reminders: [{ every: 0, text: "x" }] });
  assert.match(coord(home, ["profiles"]).err, /each reminder has every/);
});

test("coord adopt tells a Claude started in a slot outside Coordinator what an agent here is told, and marks it", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  profile(home, "mine", { on_for: ["*"], handlers: { agent_started: ["Be brief."] } });
  const demo = startSlot(home, "demo", "t4");
  env(home);
  writeFileSync(join(home, ".test-bin/hc"), `#!/bin/sh
case "$1" in
  ls) printf '{"terminals":[{"address":"t7","cwd":"${demo}","status":"idle"}]}' ;;
  *) printf '%s\\n' "$*" >> "${home}/hc.log" ;;
esac
`);
  const r = coord(home, ["adopt", "t7"]);
  assert.equal(r.code, 0, r.err);
  const log = readFileSync(join(home, "hc.log"), "utf8");
  assert.match(log, /^send t7 Coordinator is taking you on as this slot's agent\. You are the agent for demo on track t4/);
  assert.match(log, /Be brief\./);
  assert.match(log, /\.local\/share\/coordinator\/bin\/coord/);
  assert.match(log, /label t7 coord\.briefed=1/);
  assert.match(coord(home, ["adopt", "t9"]).err, /t9 isn't a terminal in a slot's worktree/);
});

test("a profile's on_for: * every repo, org/* an org's, org/repo one, a bare name its repo of any org", async () => {
  const { onFor } = await import(join(MOD, "shared.js"));
  assert.ok(onFor(["*"], "org/api"));
  assert.ok(onFor(["org/*"], "Org/api") && !onFor(["org/*"], "other/api"));
  assert.ok(onFor(["org/api"], "org/api") && !onFor(["org/api"], "org/web"));
  assert.ok(onFor(["api"], "other/api"), "older profiles' bare names still hold");
  assert.ok(!onFor([], "org/api"));
});
