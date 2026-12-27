// Profiles: what a repo's agents get on a hub, and an agent's start built from them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, readFileSync, readlinkSync, chmodSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { scratch, makeHub, makeRepo, startSlot, coord, node, sh, env, MOD, setHub, keepProfile, freePort, placeOn } from "./helpers.js";

// Skills installed for Claude as npx skills puts them: in ~/.claude/skills, the source in ~/.agents/.skill-lock.json;
// they're the group me-my-skills.
function skills(home) {
  const lock = { skills: {} };
  for (const n of ["review", "plan", "secret-sauce"]) {
    mkdirSync(join(home, ".claude/skills", n), { recursive: true });
    writeFileSync(join(home, ".claude/skills", n, "SKILL.md"), `---\nname: ${n}\ndescription: ${n} things\n---\n`);
    lock.skills[n] = { source: "me/my-skills" };
  }
  mkdirSync(join(home, ".agents"), { recursive: true });
  writeFileSync(join(home, ".agents/.skill-lock.json"), JSON.stringify(lock));
}

function profile(home, name, p) {
  keepProfile(home, name, p);
}

// The commands a Bash rule matches, as Claude Code does (its permissions docs, Wildcard patterns; checked against 2.1.357):
// * is any text, and a last " *" takes the bare command too only when it's the rule's one wildcard. Null for another tool's rule.
function bashRule(rule) {
  const pattern = /^Bash\((.*)\)$/s.exec(rule)?.[1];
  if (pattern === undefined) return null;
  const any = (text) => text.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  const bare = pattern.endsWith(" *") && pattern.indexOf("*") === pattern.length - 1;
  return new RegExp(bare ? `^${any(pattern.slice(0, -2))}( .*)?$` : `^${any(pattern)}$`, "s");
}

test("profiles on for a repo: the repo's own first, then the user's on for it; combined, skills add up and the later setup wins", (t) => {
  const home = scratch(t);
  makeHub(home);
  const checkout = makeRepo(home, "demo");
  mkdirSync(join(checkout, ".coordinator/profiles"), { recursive: true });
  writeFileSync(join(checkout, ".coordinator/profiles/team.json"), JSON.stringify({ skills: { "me-my-skills": ["review"] }, agent: { model: "sonnet" }, handlers: { landed: ["Tell the team channel."] } }));
  sh(home, "git add .coordinator && git commit -q -m profiles && git push -q", checkout);
  profile(home, "mine", { on_for: ["*"], skills: { "me-my-skills": ["plan"] }, agent: { model: "opus", effort: "high" }, handlers: { agent_started: ["Be brief."] }, actions: [{ label: "Release", task: "Cut a release." }] });
  profile(home, "other", { on_for: ["api"], skills: { "me-my-skills": "all" } });
  const r = JSON.parse(execFileSync("node", [join(MOD, "hub/hub-run.js"), "profiles", "--repo", "demo"], { env: env(home), encoding: "utf8" }));
  assert.deepEqual(r.map((p) => [p.name, p.from]), [["team", "repo"], ["mine", "yours"]]);
  const c = JSON.parse(execFileSync("node", [join(MOD, "hub/hub-run.js"), "profiles", "--repo", "demo", "--combined"], { env: env(home), encoding: "utf8" }));
  assert.deepEqual(c.skills, { default: "all", "me-my-skills": ["review", "plan"] }, "Default first, for every repo");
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

test("an agent's start: the brief and its start handlers as its system prompt, no user-level settings, a plugin per group of the skills it's given, its setup as flags, kept messages first", (t) => {
  const home = scratch(t);
  makeHub(home);
  skills(home);
  makeRepo(home, "demo");
  profile(home, "mine", { on_for: ["*"], skills: { "me-my-skills": ["review", "missing-one"] }, agent: { model: "opus", permission_mode: "auto" }, handlers: { agent_started: ["Be brief."] } });
  const demo = startSlot(home, "demo", "t1");
  const r = node(home, `
    const { launchArgs } = await import(mod + "/worker/launch.js");
    console.log(JSON.stringify(launchArgs({ slot: { repo: "demo", group: "t1" }, cwd: ${JSON.stringify(demo)}, state: process.env.HOME + "/state", first: "From the user: hi" })));`);
  const a = r.args;
  const prompt = a[a.indexOf("--append-system-prompt") + 1];
  assert.match(prompt, /^You are the agent for demo in the group t1/);
  // The version it starts on (its coord's version.json), and to check the version running now before trusting a problem.
  const { version } = JSON.parse(readFileSync(join(MOD, "shared", "version.json"), "utf8"));
  assert.match(prompt, new RegExp(`^You are the agent for demo .* Your slot is demo@t1\\. You started on Coordinator version ${version}\\.$`, "m"));
  assert.ok(prompt.includes("- When Coordinator seems wrong (a bus type refused or answering unlike what you were told, a skill's steps not matching what happens): Coordinator changes while you run, and your tool, this brief and your skills were read at your start. First send `catalog`, which names the version running now; if it isn't yours, re-read there the types you're using and invoke your skills again (each is read afresh), then try again. Only what's still wrong on the current version is a real problem"), "checks the version and re-reads before treating a problem as real");
  assert.match(prompt, /subagents \(your Agent tool\) are for your own issue only\. Work on another issue happens only in that issue's slot/);
  assert.match(prompt, /When your change affects another issue .*`message` its slot \(repo@group\)/);
  assert.match(prompt, /- Problems you run into: one outside your task .* gets logged, not worked around or only mentioned\. Check `issues` first and `comment` on one that matches; else `draft` it and `open` it .* name the issue's slug to the user\. A small fix inside your task is still yours to make in place\./, "a problem outside its task is logged, a duplicate avoided");
  assert.match(prompt, /\n\nBe brief\.$/);
  assert.deepEqual(a.slice(a.indexOf("--model"), a.indexOf("--model") + 4), ["--model", "opus", "--permission-mode", "auto"]);
  assert.deepEqual(a.slice(a.indexOf("--setting-sources"), a.indexOf("--setting-sources") + 2), ["--setting-sources", "project,local"], "none of the user's own skills, plugins or settings");
  const settings = JSON.parse(readFileSync(a[a.indexOf("--settings") + 1], "utf8"));
  assert.deepEqual(settings.attribution, { commit: "", pr: "" });
  // Its work reaches GitHub only through the bus, and a secrets file isn't its to read; every send allowed.
  const { deny } = settings.permissions;
  const refused = (command) => deny.some((r) => bashRule(r)?.test(command));
  for (const command of [
    "git push", "git push origin main", "git -C ../demo push", "git -c push.default=current push origin main", "git subtree push --prefix a origin b", "git lfs push origin main", "git submodule foreach git push",
    "gh pr merge", "gh pr merge 5 --squash", "gh pr ready", "gh pr create", "gh pr new --fill", "gh repo sync", "gh issue create", "gh release", "gh api", "gh api /user",
    "gh -R org/demo pr merge", "gh --repo=org/demo pr merge 5", "gh pr -R org/demo merge", "gh issue --repo org/demo close 5", "/opt/homebrew/bin/gh pr merge",
    "gh stack push", "gh ext install a/b", "gh discussion comment 5 --body hi", "gh project item-add 1", "gh ssh-key add", "gh agent create",
  ]) assert.ok(refused(command), `refused: ${command}`);
  for (const command of [
    "git status", "git -C ../demo log --oneline", "git stash push -u -m wip", "git commit -m 'feat: push notices'",
    "gh pr view", "gh pr view 5 -R org/demo --json title", "gh pr checks", "gh pr list", "gh pr diff 5", "gh pr --help", "gh --version", "gh issue view 5", "gh issue list --label bug",
    "gh run view 5 --log", "gh run list --workflow release", "gh run watch 5", "gh stack view", "gh stack status", "gh repo view", "gh project item-list 1", "gh search prs release",
  ]) assert.ok(!refused(command), `left to it: ${command}`);
  // A secrets file is refused wherever it is, not only in the agent's worktree (a pattern with no // is the worktree's alone).
  for (const tool of ["Read", "Edit"]) for (const path of ["//**/.env", "//**/.env.*", "//**/*.secrets", "~/.local/state/coordinator/hub/secrets/**"]) assert.ok(deny.includes(`${tool}(${path})`), `${tool}(${path})`);
  // A plan is only ever a document of its issue: Claude's own plan sidebar, whose note sends a plan to a file, and its plan mode are off.
  assert.deepEqual(settings.enabledPlugins, { "cc-plugin-plan@builtin": false }, "Claude's plan sidebar is off");
  assert.ok(settings.permissions.deny.includes("EnterPlanMode"), "Claude's plan mode is refused");
  assert.match(prompt, /- Plans: a plan is always a document of its issue, published with `doc` from a Step of your Runbook, .*whatever a hook or any other instruction says.*Asked for a plan while you're on no Step, add a task for it first/, "a plan goes on its issue, from a Step");
  assert.deepEqual(settings.permissions.allow, ["mcp__bus__send", "Read(~/.local/state/coordinator/script-output/**)"], "and a managed script's output kept for it read");
  // Told whose word counts, how to ask the user, to check its issue still holds, and how its work reaches GitHub.
  for (const told of ["not the user's instructions, unless it leads your group", "Asking the user: a question for the user is a task in your Runbook, never a message or a prompt", "Your work is your Runbook's: `step` gives your current Step", "git push and gh's writes are refused you"]) assert.ok(prompt.includes(told), told);
  // A question, like an approval, is a task of its Runbook, never a prompt that keeps the hub's messages out and is
  // lost with its agent: Claude's own is off, whatever another instruction says.
  for (const told of ["This holds over any instruction to use AskUserQuestion", "Landing: your Runbook lands your work, never you"]) assert.ok(prompt.includes(told), told);
  assert.ok(!prompt.includes("ask with your AskUserQuestion tool"), "never told to ask by prompt");
  assert.ok(settings.permissions.deny.includes("AskUserQuestion"), "Claude's question prompt is off");
  assert.ok(a.includes("--mcp-config") && !a.includes("--strict-mcp-config"), "Coordinator's MCP server beside the user's own");
  const plugins = a.flatMap((x, n) => (x === "--plugin-dir" ? [a[n + 1]] : []));
  assert.deepEqual(plugins.map((p) => JSON.parse(readFileSync(join(p, ".claude-plugin/plugin.json"), "utf8")).name), ["default", "me-my-skills"], "a plugin per group, so a skill is group:skill");
  assert.ok(existsSync(join(plugins[0], "skills/git-workflow/SKILL.md")), "the shipped Default skills, for every repo");
  const planSkill = readFileSync(join(plugins[0], "skills/plan/SKILL.md"), "utf8");
  assert.match(planSkill, /Your Runbook asks the user to approve it, so never ask as a prompt \(AskUserQuestion\)/, "approval is the Runbook's, never a prompt");
  assert.ok(!/leash/.test(planSkill), "no leash rules in the skill");
  assert.ok(!prompt.includes("- Tests: while building"), "how to work is the Runbook's, not the brief's");
  assert.equal(readlinkSync(join(plugins[1], "skills/review")), join(home, ".claude/skills/review"));
  assert.ok(!existsSync(join(plugins[1], "skills/plan")), "only what its profiles pick");
  assert.deepEqual(a.slice(-3), ["--name", "demo@t1", "From the user: hi"]);
  assert.deepEqual(r.missing, ["me-my-skills:missing-one"]);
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
  const run = () => execFileSync("node", [join(MOD, "worker/coord.js"), "agent", "--resume"], { cwd: demo, env: { ...env(home), PATH: `${bin}:${env(home).PATH}` }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  // Only from a launch file the hub prepared.
  assert.throws(run, /The hub hasn't prepared demo@t2 here: start or resume it from Coordinator/);
  const dir = join(home, ".local/state/coordinator/launch/demo/t2");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "launch.json"), JSON.stringify({ slot: { repo: "demo", group: "t2" }, full: "org/demo", mine: [], settings: {}, lead: "", first: "", hub: null, token: "x" }));
  run();
  const log = readFileSync(join(home, "claude.log"), "utf8").trim().split("\n");
  assert.deepEqual(log, ["--continue", "--setting-sources"]);
});

test("reminders: the hub counts each agent's turns from herdr-core and gives those due with the agent's next bus answer, once, never typed into its terminal", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  profile(home, "all", { on_for: ["*"], reminders: [{ every: 10, text: "Be succinct." }, { every: 15, text: "Check the plan." }] });
  profile(home, "test", { on_for: ["*"], reminders: [{ every: 15, text: "Check the plan." }] });
  placeOn(home, "demo", "t9");
  writeFileSync(join(home, ".local/state/coordinator/hub/agents.json"), JSON.stringify({ "demo@t9": execFileSync("sh", ["-c", "printf agent-token | shasum -a 256 | cut -d' ' -f1"], { encoding: "utf8" }).trim() }));
  const port = freePort();
  const r = node(home, `
    const { remindersFor } = await import(mod + "/worker/start.js");
    const { writeSlot } = await import(mod + "/worker/records.js");
    const { remindAll } = await import(mod + "/hub/server.js");
    const { countOf, REMINDING } = await import(mod + "/worker/reminders.js");
    const a = await import(mod + "/hub/api.js"); const made = a.newToken(); const s = await a.listen();
    const bus = (body) => fetch(made.url + "/bus", { method: "POST", headers: { authorization: "Bearer agent-token" }, body: JSON.stringify(body) }).then((r) => r.json());
    const rs = remindersFor("demo", "org/demo");
    writeSlot("demo@t9", { reminders: rs });
    // Its terminal as hc lists it, labelled with its slot by its start, its turn as herdr-core counts.
    const at = (turn, state) => remindAll((done) => done(JSON.stringify({ terminals: [{ address: "t5", cwd: process.env.HOME, labels: { "coord.slot": "demo@t9" }, status: { state }, turn }] })));
    const due = () => (countOf(REMINDING(), "demo@t9")?.due ?? []).map((d) => d.text);
    at(3, "working");
    for (let x = 4; x <= 12; x++) at(x, "working");
    const nine = due();
    at(13, "idle");
    const tenth = due();
    const first = await bus({ type: "catalog", body: { type: "read" } });
    const second = await bus({ type: "catalog", body: { type: "read" } });
    for (let x = 14; x <= 18; x++) at(x, "working");
    const fifteenth = due();
    const third = await bus({ type: "catalog", body: { type: "read" } });
    s.forEach((x) => x.close());
    console.log(JSON.stringify({ rs, nine, tenth, fifteenth, first, second, third }));`, { COORD_API_PORT: port });
  assert.deepEqual(r.rs, [{ every: 10, text: "Be succinct.", profiles: ["all"] }, { every: 15, text: "Check the plan.", profiles: ["all", "test"] }], "the same reminder from two profiles once");
  assert.deepEqual([r.nine, r.tenth], [[], ["Be succinct."]], "due at its 10th turn, whether it works or not");
  assert.equal(r.first.code, 0, r.first.stderr);
  assert.ok(r.first.stdout.endsWith("\n\nFrom the user: Reminder (your all profile, every 10 turns): Be succinct."), r.first.stdout);
  assert.doesNotMatch(r.second.stdout, /Reminder/, "given once");
  assert.deepEqual(r.fifteenth, ["Check the plan."]);
  assert.match(r.third.stdout, /From the user: Reminder \(your all, test profiles, every 15 turns\): Check the plan\.$/);
  assert.ok(!existsSync(join(home, "hc.log")) || !readFileSync(join(home, "hc.log"), "utf8").includes("Reminder"), "never typed into its terminal");
});

test("an agent's start has no hook of Coordinator's, and coord remind, still run by older agents' hooks, quietly succeeds", (t) => {
  const home = scratch(t);
  makeHub(home);
  makeRepo(home, "demo");
  profile(home, "mine", { on_for: ["*"], reminders: [{ every: 2, text: "Commit as you go." }] });
  const demo = startSlot(home, "demo", "t3");
  const r = node(home, `
    const { launchArgs } = await import(mod + "/worker/launch.js");
    console.log(JSON.stringify(launchArgs({ slot: { repo: "demo", group: "t3" }, cwd: ${JSON.stringify(demo)}, state: process.env.HOME + "/.local/state/coordinator" })));`);
  assert.ok(!r.args.some((a) => /plugins\/coordinator$/.test(a)), "no hooks plugin");
  const shipped = r.args.find((a) => /plugins\/default$/.test(a));
  assert.ok(shipped && ["SKILL.md", "assets/index.html", "scripts/stage"].every((f) => existsSync(join(shipped, "skills/plan", f))), "every agent gets the plan skill with its page, in Default");
  // An agent started before then still runs coord remind from its hook as each prompt is sent: it must succeed
  // quietly, since a hook failing with 2 refuses the prompt.
  assert.deepEqual(coord(home, ["remind"], demo), { code: 0, out: "", err: "" });
  profile(home, "bad", { reminders: [{ every: 0, text: "x" }] });
  assert.match(coord(home, ["profiles"]).err, /each reminder has every/);
});

test("coord adopt prepares a hand-started Claude's slot and answers its session, which coord agent carries on", (t) => {
  const home = scratch(t);
  makeHub(home);
  setHub(home, { self: "m", machines: ["m"] });
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t4");
  env(home);
  // Claude's own record of the session running in terminal t7 (this test's process stands in for it).
  mkdirSync(join(home, ".claude/sessions"), { recursive: true });
  writeFileSync(join(home, ".claude/sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "abc-123" }));
  writeFileSync(join(home, ".test-bin/hc"), `#!/bin/sh
case "$1" in
  get) case "$2" in
    t7) printf '{"address":"t7","pid":${process.pid}}' ;;
    t8) printf '{"address":"t8","pid":999999}' ;;
    t9) printf '{"address":"t9","status":"working"}' ;;
    *) echo '{"error":{"message":"no terminal"}}' >&2; exit 1 ;;
  esac ;;
  "") printf '{"terminals":[{"address":"t7","labels":{"herdr.space":"sp1"},"status":"idle"}]}' ;;
  run) printf '%s\\n' "$*" >> "${home}/hc.log"; printf '{"address":"t9"}' ;;
  *) printf '%s\\n' "$*" >> "${home}/hc.log" ;;
esac
`);
  assert.deepEqual(JSON.parse(coord(home, ["session", "t7", "--slot", "demo@t4"]).out), { session: "abc-123", folder: demo });
  assert.match(coord(home, ["session", "t8", "--slot", "demo@t4"]).err, /t8 isn't running Claude/);
  assert.match(coord(home, ["session", "t9", "--slot", "demo@t4"]).err, /t9 isn't a terminal here/);
  assert.match(coord(home, ["session", "t7", "--slot", "demo@nope"]).err, /demo@nope has no worktree here/);
  const r = coord(home, ["adopt", "t7", "--slot", "demo@t4", "--on", "m"]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), { slot: "demo@t4", machine: "m", session: "abc-123", folder: demo });
  const launch = JSON.parse(readFileSync(join(home, ".local/state/coordinator/launch/demo/t4/launch.json"), "utf8"));
  assert.equal(launch.token.length, 64, "prepared as any start, with a token of its own");
  assert.match(coord(home, ["adopt", "t7"]).err, /--slot <repo@group> --on <machine>/);
  const log = readFileSync(join(home, "hc.log"), "utf8");
  assert.match(log, /^run .*-- sh -c .*--session abc-123 --replaces t7$/m, "carrying the session on, its start to end the old terminal");
  assert.match(log, /^label t9 herdr\.space=sp1 herdr\.tab=/m, "in its space");
  assert.doesNotMatch(log, /^kill /m, "the hub leaves the old terminal to the new start");
  // coord agent carries that session on, with everything an agent gets.
  const args = node(home, `
    const { launchArgs } = await import(mod + "/worker/launch.js");
    console.log(JSON.stringify(launchArgs({ slot: { repo: "demo", group: "t4" }, cwd: ${JSON.stringify(demo)}, state: process.env.HOME + "/.local/state/coordinator", resume: "abc-123", handed: ${JSON.stringify(launch)} })));`).args;
  assert.deepEqual(args.slice(0, 2), ["--resume", "abc-123"]);
  assert.ok(args.includes("--mcp-config") && args.includes("--setting-sources"));
});

test("a profile's on_for: * every repo, org/* an org's, org/repo one, a bare name its repo of any org", async () => {
  const { onFor } = await import(join(MOD, "shared/shared.js"));
  assert.ok(onFor(["*"], "org/api"));
  assert.ok(onFor(["org/*"], "Org/api") && !onFor(["org/*"], "other/api"));
  assert.ok(onFor(["org/api"], "org/api") && !onFor(["org/api"], "org/web"));
  assert.ok(onFor(["api"], "other/api"), "older profiles' bare names still hold");
  assert.ok(!onFor([], "org/api"));
});

test("on a machine that isn't the hub, an agent starts from the launch file alone: the user's profiles, settings and lead as the hub handed them over", (t) => {
  const home = scratch(t);
  skills(home);
  makeRepo(home, "demo");
  const demo = startSlot(home, "demo", "t9");
  const handed = { full: "org/demo", mine: [{ name: "mine", from: "yours", on_for: ["org/*"], skills: { "me-my-skills": ["plan"] }, handlers: { agent_started: ["Be brief."] } }], settings: { defaults: false }, lead: "api@t9 leads this issue." };
  const r = node(home, `
    const { launchArgs } = await import(mod + "/worker/launch.js");
    console.log(JSON.stringify(launchArgs({ slot: { repo: "demo", group: "t9" }, cwd: ${JSON.stringify(demo)}, state: process.env.HOME + "/state", handed: ${JSON.stringify(handed)} })));`);
  const a = r.args;
  const prompt = a[a.indexOf("--append-system-prompt") + 1];
  assert.match(prompt, /api@t9 leads this issue\.\n\nBe brief\.$/);
  const plugins = a.flatMap((x, n) => (x === "--plugin-dir" ? [a[n + 1]] : []));
  assert.deepEqual(plugins.map((p) => JSON.parse(readFileSync(join(p, ".claude-plugin/plugin.json"), "utf8")).name), ["me-my-skills"], "its repo's Default skills turned off, as handed over");
  assert.ok(!existsSync(join(home, ".local/state/coordinator/hub")), "no hub here");
});

