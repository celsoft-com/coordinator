// Each step of a slot's machine (worker/steps.js) as the hub runs it there: `coord step <name>`, its JSON in and out, on
// a machine that isn't the hub, against real git with a real origin, its refusals among them. gh alone is a stand-in.
// rescue is held whole in checkout-rescue.test.js, scriptRun in feature-scripts.test.js, script in secrets.test.js, the
// pushes' private names in private-names.test.js, and refusedTokens and putToken in locked-out.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { scratch, makeRepo, startSlot, sh, env, MOD } from "./helpers.js";

const DEV = "~/Development";

// A machine with the repo demo cloned, and `step(name, input)` run there: its answer, or { refused, code }.
function machine(t, land = "push") {
  const home = scratch(t);
  const checkout = makeRepo(home, "demo", land);
  const bin = join(home, "gh-bin");
  const run = (cwd) => (script) => sh(home, script, cwd).trim();
  const step = (name, input = {}) => {
    const e = env(home);
    const r = spawnSync("node", [join(MOD, "worker/coord.js"), "step", name], { cwd: home, env: { ...e, PATH: `${bin}:${e.PATH}` }, input: JSON.stringify(input), encoding: "utf8" });
    return r.status === 0 ? JSON.parse(r.stdout) : { refused: r.stderr.trim(), code: r.status };
  };
  // Origin out of reach, until the function this gives puts it back.
  const cutOff = () => {
    const url = run(checkout)("git remote get-url origin");
    run(checkout)(`git remote set-url origin "${home}/gone.git"`);
    return () => run(checkout)(`git remote set-url origin "${url}"`);
  };
  // gh answering as `script` (a sh case on its whole arguments) says, each call kept in gh.log.
  const gh = (script) => {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "gh"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${home}/gh.log"\ncase "$*" in ${script} *) echo "gh: no answer" >&2; exit 1 ;; esac\n`);
    chmodSync(join(bin, "gh"), 0o755);
  };
  const ghLog = () => (existsSync(join(home, "gh.log")) ? readFileSync(join(home, "gh.log"), "utf8") : "");
  // Someone else's commit on origin's `branch`, writing `file`: its id.
  const theirs = (file, text = "theirs\n", branch = "main") => {
    const other = join(home, "other");
    if (!existsSync(other)) sh(home, `git clone -q "${home}/remotes/demo.git" "${other}"`);
    sh(home, `git fetch -q && git checkout -q -B ${branch} $(git rev-parse -q --verify origin/${branch} || echo origin/main)`, other);
    writeFileSync(join(other, file), text);
    return sh(home, `git add -A && git commit -q -m 'Their ${file}' && git push -q origin ${branch} && git rev-parse HEAD`, other).trim();
  };
  const origin = (ref) => sh(home, `git --git-dir="${home}/remotes/demo.git" rev-parse -q --verify ${ref} || true`).trim();
  return { home, checkout, step, cutOff, gh, ghLog, theirs, origin, inCheckout: run(checkout), at: run };
}

// A slot demo@w1 on that machine, with a commit of its own adding mine.txt.
function slotOn(m, commit = true) {
  const cwd = startSlot(m.home, "demo", "w1");
  const run = m.at(cwd);
  if (commit) run("echo mine > mine.txt && git add mine.txt && git commit -q -m 'Add mine'");
  return { cwd, run, name: "demo@w1" };
}

test("check says how a slot lands and whether it's behind, and work, check and head refuse what can't land, saying why", (t) => {
  const m = machine(t);
  const { cwd, run, name } = slotOn(m, false);
  assert.match(m.step("check", { name, mine: {} }).refused, /Nothing to land: no commits ahead of origin\/main/);
  run("echo mine > mine.txt");
  for (const s of ["check", "work", "head"]) assert.match(m.step(s, { name, mine: {} }).refused, /There are uncommitted changes/, s);
  run("git add mine.txt && git commit -q -m 'Add mine'");
  const head = run("git rev-parse HEAD");
  assert.deepEqual(m.step("head", { name }), { commit: head });
  assert.deepEqual(m.step("check", { name, mine: {}, expect: head }), { method: "push", base: "main", behind: false });
  assert.match(m.step("check", { name, mine: {}, expect: "1".repeat(40) }).refused, /demo@w1's branch has moved since it asked to land \(it asked at 1111111, it's at/);
  m.theirs("theirs.txt");
  assert.equal(m.step("check", { name, mine: {} }).behind, true, "origin is fetched, so what landed since counts");
  run("git checkout -q --detach");
  assert.match(m.step("check", { name, mine: {} }).refused, /on no branch \(a detached HEAD\)/);
  run("git checkout -q --ignore-other-worktrees main");
  assert.match(m.step("check", { name, mine: {} }).refused, /is on main, the default branch/);
  for (const s of ["check", "work", "head"]) assert.match(m.step(s, { name: "demo@none", mine: {} }).refused, /demo@none has no worktree here/, s);
  assert.ok(existsSync(cwd));
});

test("work pushes a slot's commits onto the default branch, and pushes nothing while it's behind or its Before landing script fails", (t) => {
  const m = machine(t);
  const { run, name } = slotOn(m);
  // The script as the main checkout has it, which is the one run.
  m.inCheckout("mkdir scripts && printf '#!/bin/sh\\necho checked by the script\\nexit 1\\n' > scripts/pre.sh && chmod +x scripts/pre.sh && git add scripts && git commit -q -m 'Add the script' && git push -q origin main");
  const before = m.origin("main");
  const behind = m.step("work", { name, mine: {} });
  assert.equal(behind.code, 6, "the code the Landing Queue keeps the Turn for");
  assert.match(behind.refused, /origin\/main has moved on: rebase onto it/);
  run("git rebase -q origin/main");
  const failed = m.step("work", { name, mine: { pre_land: "scripts/pre.sh" } });
  assert.match(failed.refused, /Before landing \(scripts\/pre\.sh\) failed, so nothing was pushed:\n[\s\S]*checked by the script/);
  assert.equal(m.origin("main"), before, "nothing pushed by either");
  const done = m.step("work", { name, mine: {} });
  const head = run("git rev-parse HEAD");
  assert.deepEqual([done.method, done.base, done.branch, done.title, done.oid], ["push", "main", "w1", "Add mine", head]);
  assert.equal(m.origin("main"), head);
  assert.equal(m.origin("w1"), "", "its own branch isn't left on origin");
});

test("work in a PR repo pushes the branch, behind or not, and opens its PR, or keeps the open one; gh's refusal is said", (t) => {
  const m = machine(t, "pr");
  const { run, name } = slotOn(m);
  const main = m.theirs("theirs.txt");
  m.gh("");
  assert.match(m.step("work", { name, mine: {} }).refused, /gh pr failed: gh: no answer/);
  m.gh(`"pr create"*) echo https://github.com/org/demo/pull/5 ;;`);
  const opened = m.step("work", { name, mine: {}, title: "Mine", summary: "Adds mine.", built: "a file" });
  assert.deepEqual([opened.method, opened.branch, opened.url], ["pr", "w1", "https://github.com/org/demo/pull/5"]);
  assert.match(m.ghLog(), /pr create --base main --head w1 --title Mine --body Adds mine\.\n\n\*\*Built:\*\* a file/);
  assert.deepEqual([m.origin("w1"), m.origin("main")], [run("git rev-parse HEAD"), main], "only its branch pushed");
  m.gh(`"pr view w1"*) echo https://github.com/org/demo/pull/4 ;;`);
  run("git commit -q --amend -m 'Add mine, reworded'");
  assert.equal(m.step("work", { name, mine: {} }).url, "https://github.com/org/demo/pull/4", "the open one kept");
  assert.equal(m.origin("w1"), run("git rev-parse HEAD"), "a rewritten branch goes over its own last push");
});

test("fastForward brings the main checkout up, or leaves it as it was, saying why", (t) => {
  const m = machine(t);
  const input = { checkout: m.checkout, base: "main" };
  const first = m.theirs("theirs.txt");
  m.inCheckout("echo note > untracked.txt");
  assert.equal(m.step("fastForward", input), null, "untracked files don't stop it");
  assert.equal(m.inCheckout("git rev-parse HEAD"), first);
  m.theirs("new.txt");
  m.inCheckout("git checkout -q -b side");
  assert.equal(m.step("fastForward", input), "it's on side, not main");
  m.inCheckout("git checkout -q --detach");
  assert.equal(m.step("fastForward", input), "it's on no branch, not main");
  m.inCheckout("git checkout -q main && echo x > new.txt");
  assert.match(m.step("fastForward", input), /^git won't fast-forward it to origin\/main: .*new\.txt/);
  m.inCheckout("rm new.txt && for i in 1 2 3 4 5 6 7; do echo $i > f$i.txt; done && git add f*.txt");
  assert.equal(m.step("fastForward", input), "it has uncommitted changes (f1.txt, f2.txt, f3.txt, f4.txt, f5.txt, and 2 more)");
  m.inCheckout("git commit -q -m 'Mine alone'");
  assert.match(m.step("fastForward", input), /^git won't fast-forward it to origin\/main: /, "diverged");
  assert.equal(m.inCheckout("git log -1 --format=%s"), "Mine alone", "and left as it was");
});

test("fastForward and rescue say origin can't be fetched, never that a checkout they can't compare is current or clear", (t) => {
  const m = machine(t);
  const input = { checkout: m.checkout, base: "main" };
  const was = m.inCheckout("git rev-parse HEAD");
  const landed = m.theirs("theirs.txt");
  m.inCheckout("echo mine > theirs.txt");
  const back = m.cutOff();
  assert.match(m.step("fastForward", input), /^origin can't be fetched: .*gone\.git/);
  assert.match(m.step("rescue", { ...input, branch: "rescued", quiet: 0 }).refused ?? "", /origin can't be fetched: .*gone\.git/);
  assert.deepEqual([m.inCheckout("git rev-parse HEAD"), m.inCheckout("cat theirs.txt"), m.inCheckout("git branch --list rescued")], [was, "mine", ""], "left as it was");
  back();
  assert.deepEqual(m.step("rescue", { ...input, branch: "rescued", quiet: 0 }).moved, ["theirs.txt"]);
  assert.equal(m.step("fastForward", input), null);
  assert.equal(m.inCheckout("git rev-parse HEAD"), landed);
});

test("rescue has nothing to move from a clean checkout, one with only files of its own, or one on another branch", (t) => {
  const m = machine(t);
  const input = { checkout: m.checkout, base: "main", branch: "rescued", quiet: 0 };
  m.theirs("theirs.txt");
  assert.deepEqual(m.step("rescue", input), { none: true });
  m.inCheckout("echo note > untracked.txt");
  assert.deepEqual(m.step("rescue", input), { none: true }, "an untracked file nothing overwrites is left alone");
  m.inCheckout("echo x > theirs.txt");
  assert.deepEqual(m.step("rescue", { ...input, quiet: 600000 }), { recent: true });
  m.inCheckout("git checkout -q -b side");
  assert.deepEqual(m.step("rescue", input), { none: true });
  assert.equal(m.inCheckout("git branch --list rescued"), "", "no branch made");
  assert.equal(m.inCheckout("cat theirs.txt untracked.txt"), "x\nnote");
});

test("worktree makes a slot's worktree on its branch: a new one, origin's, or the one here brought up to origin's", (t) => {
  const m = machine(t);
  const make = (branch, more = {}) => m.step("worktree", { repo: "org/demo", group: branch, branch, development: DEV, ...more });
  const headOf = (folder) => m.at(folder)("git rev-parse HEAD");
  assert.deepEqual(make("a", { repo: "org/other" }), { missing: true });
  const main = m.theirs("theirs.txt");
  const made = make("a");
  assert.deepEqual(made, { folder: join(m.home, ".herdr/worktrees/demo/a") });
  assert.deepEqual([headOf(made.folder), m.at(made.folder)("git branch --show-current")], [main, "a"], "from origin's default branch as it is now");
  m.at(made.folder)("echo kept > kept.txt");
  assert.deepEqual(make("a"), made, "there already: as it is");
  assert.ok(existsSync(join(made.folder, "kept.txt")));
  const pushed = m.theirs("b.txt", "b\n", "b");
  assert.equal(headOf(make("b").folder), pushed, "origin's branch");
  m.inCheckout("git branch c origin/main");
  const ahead = m.theirs("c.txt", "c\n", "c");
  assert.equal(headOf(make("c").folder), ahead, "one here behind origin's is brought up to it");
});

test("worktree uses a branch here that diverged from origin's as it is, but refuses it for a slot moved here", (t) => {
  const m = machine(t);
  m.inCheckout("git checkout -q -b d && git commit -q --allow-empty -m 'Only here' && git checkout -q main");
  const mine = m.inCheckout("git rev-parse d");
  m.theirs("d.txt", "d\n", "d");
  const input = { repo: "org/demo", group: "d", branch: "d", development: DEV };
  const refused = m.step("worktree", { ...input, follow: true });
  assert.equal(refused.code, 3);
  assert.match(refused.refused, /d here has diverged from origin's d: reconcile them here first/);
  assert.ok(!existsSync(join(m.home, ".herdr/worktrees/demo/d")), "nothing made");
  assert.equal(m.at(m.step("worktree", input).folder)("git rev-parse HEAD"), mine);
});

test("worktree with origin out of reach refuses a branch that isn't here, and one a move follows, saying why; one here still gets its worktree", (t) => {
  const m = machine(t);
  const ask = (branch, more = {}) => m.step("worktree", { repo: "org/demo", group: branch, branch, development: DEV, ...more });
  const folder = (branch) => join(m.home, ".herdr/worktrees/demo", branch);
  m.inCheckout("git branch here");
  const pushed = m.theirs("b.txt", "b\n", "b");
  const back = m.cutOff();
  for (const [branch, more] of [["b", {}], ["b", { check: true }], ["here", { follow: true }], ["here", { follow: true, check: true }]]) {
    const r = ask(branch, more);
    assert.equal(r.code, 3, JSON.stringify([branch, more, r]));
    assert.match(r.refused, new RegExp(`Can't tell whether origin has .*${branch}.*: origin can't be fetched: .*gone\\.git`));
    assert.ok(!existsSync(folder(branch)), "nothing made");
  }
  assert.equal(m.inCheckout("git branch --list b"), "", "no branch made");
  assert.deepEqual(ask("here"), { folder: folder("here") });
  back();
  assert.equal(m.at(ask("b").folder)("git rev-parse HEAD"), pushed, "made once origin answers");
});

test("worktree isn't refused because another fetch in the same clone finished first, as slots started at once make them", (t) => {
  const m = machine(t);
  const pushed = m.theirs("b.txt", "b\n", "b");
  m.theirs("theirs.txt");
  // Origin's side of the first fetch lets another fetch run whole once it has answered, before the first moves its refs.
  const raced = join(m.home, "raced");
  const uploadPack = join(m.home, "upload-pack");
  writeFileSync(uploadPack, `#!/bin/sh\ngit-upload-pack "$@"\n[ -e "${raced}" ] && exit 0\ntouch "${raced}"\nenv -u GIT_DIR git -C "${m.checkout}" fetch -q origin </dev/null >/dev/null 2>&1\n`, { mode: 0o755 });
  m.inCheckout(`git config remote.origin.uploadpack "${uploadPack}"`);
  const made = m.step("worktree", { repo: "org/demo", group: "b", branch: "b", development: DEV });
  assert.ok(existsSync(raced), "another fetch ran meanwhile");
  assert.equal(made.refused, undefined);
  assert.equal(m.at(made.folder)("git rev-parse HEAD"), pushed);
});

test("worktree asked only to check makes and moves nothing: it says where one would be, or refuses a branch diverged or checked out here", (t) => {
  const m = machine(t);
  const check = (branch) => m.step("worktree", { repo: "org/demo", group: `on-${branch}`, branch, development: DEV, follow: true, check: true });
  const folder = (branch) => join(m.home, `.herdr/worktrees/demo/on-${branch}`);
  assert.deepEqual(check("new"), { folder: folder("new") });
  assert.equal(m.inCheckout("git branch --list new"), "", "no branch made");
  m.inCheckout("git branch behind && git branch apart && git checkout -q apart && git commit -q --allow-empty -m 'Only here' && git checkout -q main");
  const was = m.inCheckout("git rev-parse behind");
  for (const b of ["behind", "apart"]) m.theirs(`${b}.txt`, "x\n", b);
  assert.deepEqual(check("behind"), { folder: folder("behind") });
  assert.equal(m.inCheckout("git rev-parse behind"), was, "one behind origin's left where it is");
  const apart = check("apart");
  assert.equal(apart.code, 3);
  assert.match(apart.refused, /apart here has diverged from origin's apart/);
  m.inCheckout("git checkout -q behind");
  const taken = check("behind");
  assert.equal(taken.code, 3);
  assert.ok(taken.refused.includes(`behind is checked out here in ${m.checkout}: switch that to another branch first`), taken.refused);
  for (const b of ["new", "behind", "apart"]) assert.ok(!existsSync(folder(b)), b);
});

test("slotState says what removing a slot's worktree would lose, as its work goes from uncommitted to landed", (t) => {
  const m = machine(t);
  const { cwd, run, name } = slotOn(m, false);
  const state = () => {
    const { dirty, unpushed, unlanded, remote } = m.step("slotState", { name });
    return { dirty, unpushed, unlanded, remote };
  };
  assert.deepEqual(m.step("slotState", { name: "demo@none" }), { gone: true });
  assert.deepEqual(m.step("slotState", { name }), { path: cwd, dirty: 0, unpushed: 0, unlanded: 0, branch: "w1", main: m.checkout, remote: null });
  run("echo mine > mine.txt");
  assert.deepEqual(state(), { dirty: 1, unpushed: 0, unlanded: 0, remote: null });
  run("git add mine.txt && git commit -q -m 'Add mine'");
  assert.deepEqual(state(), { dirty: 0, unpushed: 1, unlanded: 1, remote: null });
  m.step("push", { name });
  assert.deepEqual(state(), { dirty: 0, unpushed: 0, unlanded: 1, remote: { branch: "origin/w1", commit: run("git rev-parse --short HEAD") } });
  run("git push -q origin HEAD:main");
  assert.deepEqual(state(), { dirty: 0, unpushed: 0, unlanded: 0, remote: null });
});

test("removeWorktree refuses one with uncommitted files unless forced, and takes its branch only when named", (t) => {
  const m = machine(t);
  const { cwd, run } = slotOn(m);
  run("echo x > loose.txt");
  const input = { main: m.checkout, path: cwd };
  assert.match(m.step("removeWorktree", { ...input, branch: "w1" }).refused, /git worktree failed: [\s\S]*(modified or untracked files|use --force)/);
  assert.ok(existsSync(join(cwd, "loose.txt")), "left as it was");
  assert.deepEqual(m.step("removeWorktree", { ...input, force: true }), { removed: cwd });
  assert.ok(!existsSync(cwd));
  assert.equal(m.inCheckout("git branch --list --format='%(refname:short)' w1"), "w1", "the branch kept");
  m.inCheckout(`git worktree add -q "${cwd}" w1`);
  assert.deepEqual(m.step("removeWorktree", { ...input, branch: "w1" }), { removed: cwd });
  assert.equal(m.inCheckout("git branch --list w1"), "");
});

test("worktrees lists each repo's linked worktrees, never a main checkout; worktreeState and whatIs say what one is", (t) => {
  const m = machine(t);
  assert.deepEqual(m.step("worktrees", { development: "~/Nowhere" }), []);
  mkdirSync(join(m.home, "Development/repos/org/not-a-repo"));
  const { cwd, run } = slotOn(m);
  const loose = join(m.home, "loose");
  m.inCheckout(`git worktree add -q --detach "${loose}"`);
  const listed = m.step("worktrees", { development: DEV }).sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(listed, [{ repo: "org/demo", path: cwd, branch: "w1" }, { repo: "org/demo", path: loose, branch: null }]);
  run("mkdir sub && echo x > sub/x.txt");
  assert.deepEqual(m.step("worktreeState", { path: "~/.herdr/worktrees/demo/w1/sub" }), { path: cwd, dirty: 1, unpushed: 1, main: m.checkout });
  assert.deepEqual(m.step("worktreeState", { path: "~/none" }), { gone: true });
  assert.deepEqual(m.step("whatIs", { folder: join(cwd, "sub") }), { repo: "org/demo", path: cwd, branch: "w1", main: false });
  assert.deepEqual(m.step("whatIs", { folder: loose }), { repo: "org/demo", path: loose, branch: null, main: false });
  assert.deepEqual(m.step("whatIs", { folder: "~/Development/repos/org/demo" }), { repo: "org/demo", path: m.checkout, branch: "main", main: true });
  assert.equal(m.step("whatIs", { folder: "~" }), null, "not in a repo");
  assert.equal(m.step("whatIs", { folder: "~/none" }), null, "not there");
});

test("moveWorktree moves a worktree to where a slot's is, its uncommitted work with it, never over one there", (t) => {
  const m = machine(t);
  const loose = join(m.home, "loose");
  m.inCheckout(`git worktree add -q -b loose "${loose}"`);
  writeFileSync(join(loose, "wip.txt"), "wip\n");
  const folder = join(m.home, ".herdr/worktrees/demo/taken");
  assert.deepEqual(m.step("moveWorktree", { path: "~/loose", repo: "demo", group: "taken" }), { folder });
  assert.ok(!existsSync(loose));
  assert.equal(readFileSync(join(folder, "wip.txt"), "utf8"), "wip\n");
  assert.equal(m.at(folder)("git branch --show-current"), "loose");
  assert.deepEqual(m.step("moveWorktree", { path: folder, repo: "demo", group: "taken" }), { folder }, "there already");
  m.inCheckout(`git worktree add -q -b again "${loose}"`);
  const refused = m.step("moveWorktree", { path: loose, repo: "demo", group: "taken" });
  assert.equal(refused.code, 3);
  assert.match(refused.refused, /worktrees\/demo\/taken is there already/);
  assert.ok(existsSync(loose));
});

test("push sends a slot's own branch alone; a work PR opens on it once, and neither ever goes from the default branch", (t) => {
  const m = machine(t);
  const { run, name } = slotOn(m);
  const main = m.origin("main");
  assert.deepEqual(m.step("push", { name }), { branch: "w1", commit: run("git rev-parse --short HEAD") });
  assert.deepEqual([m.origin("w1"), m.origin("main")], [run("git rev-parse HEAD"), main]);
  assert.match(m.step("workPr", { name, title: " " }).refused, /A work PR needs a title/);
  m.gh(`"pr create"*) echo https://github.com/org/demo/pull/7 ;;`);
  assert.deepEqual(m.step("workPr", { name, title: "Preview", body: "Look." }), { url: "https://github.com/org/demo/pull/7", head: "w1", base: "main", draft: false, kept: false });
  assert.match(m.ghLog(), /pr create --base main --head w1 --title Preview --body Look\.$/m, "ready for review unless asked");
  assert.equal(m.step("workPr", { name, title: "Early", body: "Look.", draft: true }).draft, true);
  assert.match(m.ghLog(), /pr create --base main --head w1 --title Early --body Look\. --draft$/m);
  const asked = m.ghLog().match(/pr create/g).length;
  for (const isDraft of [true, false]) {
    m.gh(`"pr view w1"*) echo '{"url":"https://github.com/org/demo/pull/7","state":"OPEN","isDraft":${isDraft}}' ;;`);
    assert.deepEqual(m.step("workPr", { name, title: "Preview", draft: !isDraft }), { url: "https://github.com/org/demo/pull/7", head: "w1", base: "main", draft: isDraft, kept: true }, "the open one kept, said as it is");
  }
  assert.equal(m.ghLog().match(/pr create/g).length, asked);
  assert.doesNotMatch(m.ghLog(), /pr (ready|edit)/);
  m.gh(`"pr view w1"*) echo '{"url":"https://github.com/org/demo/pull/7","state":"MERGED","isDraft":false}' ;; "pr create"*) echo https://github.com/org/demo/pull/8 ;;`);
  assert.equal(m.step("workPr", { name, title: "Again" }).url, "https://github.com/org/demo/pull/8", "a merged one isn't kept");
  run("git checkout -q --ignore-other-worktrees main");
  for (const [s, says] of [["push", /push sends the slot's own branch, never main/], ["workPr", /A work PR's head is never main/]]) {
    const r = m.step(s, { name, title: "Preview" });
    assert.equal(r.code, 4, s);
    assert.match(r.refused, says);
  }
  assert.equal(m.origin("main"), main);
});

test("in a PR repo set to merge, work, push and workPr push plainly: a branch rewritten since its last push is refused and origin's stays; otherwise it goes over it", (t) => {
  const m = machine(t, "pr");
  const { run, name } = slotOn(m);
  m.gh(`"pr create"*) echo https://github.com/org/demo/pull/5 ;;`);
  const steps = [["work", { title: "Mine" }], ["push", {}], ["workPr", { title: "Preview" }]];
  const merge = { catch_up: "merge" };
  for (const [s, input] of steps) {
    run(`git commit -q --allow-empty -m 'For ${s}'`);
    assert.equal(m.step(s, { name, ...input, mine: merge }).refused, undefined, s);
    const pushed = m.origin("w1");
    assert.equal(pushed, run("git rev-parse HEAD"), s);
    run("git commit -q --amend --allow-empty -m rewritten");
    assert.match(m.step(s, { name, ...input, mine: merge }).refused, /never forced.*merge origin\/w1/is, s);
    assert.equal(m.origin("w1"), pushed, `${s} leaves origin's as it was`);
    for (const mine of [{}, { catch_up: "rebase" }]) {
      run("git commit -q --amend --allow-empty -m 'rewritten again'");
      assert.equal(m.step(s, { name, ...input, mine }).refused, undefined, s);
      assert.equal(m.origin("w1"), run("git rev-parse HEAD"), `${s} goes over its own last push`);
    }
  }
  // Someone else's commit there, which the branch hasn't: refused before anything is pushed.
  const theirs = m.theirs("theirs.txt", "theirs\n", "w1");
  run("git commit -q --allow-empty -m more");
  assert.match(m.step("push", { name, mine: merge }).refused, /never forced/);
  assert.equal(m.origin("w1"), theirs);
});

test("a repo that lands by push keeps its pushes as they were, set to merge or not", (t) => {
  const m = machine(t);
  const { run, name } = slotOn(m);
  const mine = { catch_up: "merge" };
  assert.equal(m.step("push", { name, mine }).refused, undefined);
  run("git commit -q --amend -m rewritten");
  assert.equal(m.step("push", { name, mine }).refused, undefined);
  assert.equal(m.origin("w1"), run("git rev-parse HEAD"));
  m.theirs("theirs.txt");
  assert.match(m.step("work", { name, mine }).refused, /rebase onto it/);
});

test("work opens a landing PR as a draft only in a repo set to it, and keeps an open one as it is", (t) => {
  const m = machine(t, "pr");
  const { name } = slotOn(m);
  m.gh(`"pr create"*) echo https://github.com/org/demo/pull/5 ;;`);
  for (const mine of [{ draft_prs: true }, { draft_prs: false }, {}]) assert.equal(m.step("work", { name, title: "Mine", summary: "Adds mine.", mine }).url, "https://github.com/org/demo/pull/5");
  assert.equal(m.step("work", { name, mine: { draft_prs: true } }).method, "pr", "its description from its commits, a draft too");
  assert.deepEqual(m.ghLog().split("\n").filter((l) => l.startsWith("pr create")).map((l) => l.endsWith("--draft")), [true, false, false, true]);
  m.gh(`"pr view w1"*) echo https://github.com/org/demo/pull/4 ;;`);
  assert.equal(m.step("work", { name, mine: { draft_prs: true } }).url, "https://github.com/org/demo/pull/4");
  assert.doesNotMatch(m.ghLog(), /pr ready/);
});

test("pr, runs, updatePr, readyPr and closePr ask gh, and say when it can't answer", (t) => {
  const m = machine(t, "pr");
  const url = "https://github.com/org/demo/pull/5";
  const at = { url, checkout: m.checkout };
  const runs = { commit: "a".repeat(40), base: "main", checkout: m.checkout };
  m.gh("");
  assert.deepEqual([m.step("pr", at), m.step("runs", runs)], [null, null]);
  for (const s of ["updatePr", "readyPr", "closePr"]) assert.match(m.step(s, { ...at, comment: "Replaced." }).refused, /gh pr failed: gh: no answer/, s);
  m.gh(`"pr view"*mergeable) echo '{"mergeable":"CONFLICTING"}' ;;`);
  assert.deepEqual(m.step("updatePr", at), { conflict: true });
  m.gh(`"pr view"*) echo '{"state":"OPEN","title":"Mine"}' ;;
    "api --paginate repos/org/demo/pulls/5/comments"*) printf '{"id":1,"body":"Why?"}\\n{"id":2,"body":"Because."}\\n' ;;
    "run list --commit ${runs.commit} --branch main"*) echo '[{"databaseId":9,"conclusion":"failure"}]' ;;
    "pr update-branch ${url}"|"pr ready ${url}"|"pr close ${url} --comment Replaced.") ;;`);
  assert.deepEqual(m.step("pr", at), { state: "OPEN", title: "Mine", inline: [{ id: 1, body: "Why?" }, { id: 2, body: "Because." }] });
  assert.deepEqual(m.step("runs", runs), [{ databaseId: 9, conclusion: "failure" }]);
  assert.deepEqual(m.step("updatePr", at), { updated: true });
  assert.deepEqual(m.step("readyPr", at), { ready: url });
  assert.deepEqual(m.step("closePr", { ...at, comment: "Replaced." }), { closed: url });
  m.gh(`"pr view"*) echo '{"state":"OPEN","title":"Mine"}' ;;`);
  assert.equal(m.step("pr", at).inline, null, "its line comments not to be had: said as null, never as none");
  m.gh(`"pr view"*) echo '{"state":"MERGED","title":"Mine"}' ;;`);
  assert.deepEqual(m.step("pr", at), { state: "MERGED", title: "Mine" }, "a merged one's comments aren't asked for");
});

test("readTree and scriptRead read a slot's files for the hub; writeTree keeps a document's, whole, in its own folder", (t) => {
  const m = machine(t);
  const { cwd, name } = slotOn(m);
  const b64 = (s) => Buffer.from(s).toString("base64");
  mkdirSync(join(cwd, "page/img"), { recursive: true });
  writeFileSync(join(cwd, "page/index.html"), "<p>hi</p>");
  writeFileSync(join(cwd, "page/img/a.bin"), Buffer.from([0, 255, 1]));
  writeFileSync(join(cwd, "page/.hidden"), "x");
  assert.deepEqual(m.step("readTree", { name, path: "mine.txt" }), { kind: "file", name: "mine.txt", files: [{ rel: "mine.txt", b64: b64("mine\n") }] });
  const tree = m.step("readTree", { name, path: "page" });
  assert.deepEqual([tree.kind, tree.name], ["folder", "page"]);
  const files = tree.files.sort((a, b) => a.rel.localeCompare(b.rel));
  assert.deepEqual(files, [{ rel: "img/a.bin", b64: Buffer.from([0, 255, 1]).toString("base64") }, { rel: "index.html", b64: b64("<p>hi</p>") }], "hidden files left out");
  assert.match(m.step("readTree", { name, path: "none" }).refused, /There's nothing at none on this machine/);
  writeFileSync(join(cwd, "big.bin"), Buffer.alloc(20 * 1024 * 1024 + 1));
  assert.match(m.step("readTree", { name, path: "big.bin" }).refused, /big\.bin is over 20 MB/);

  assert.equal(m.step("scriptRead", { name, path: "mine.txt" }).content, "mine\n");
  assert.match(m.step("scriptRead", { name, path: "../../../../secret" }).refused, /isn't a file's path in the repo/);
  assert.match(m.step("scriptRead", { name, path: "none.sh" }).refused, /There's no none\.sh in the repo/);
  assert.match(m.step("scriptRead", { name: "demo@none", path: "mine.txt" }).refused, /demo@none has no worktree here/);

  const { folder } = m.step("writeTree", { rel: "demo/issue/plan/v1", files });
  assert.ok(folder.endsWith("/coordinator/docs/demo/issue/plan/v1"), folder);
  assert.deepEqual([...readFileSync(join(folder, "img/a.bin"))], [0, 255, 1]);
  m.step("writeTree", { rel: "demo/issue/plan/v1", files: [{ rel: "index.html", b64: b64("again") }] });
  assert.equal(readFileSync(join(folder, "index.html"), "utf8"), "again");
  assert.ok(!existsSync(join(folder, "img")), "written whole each time");
  assert.match(m.step("writeTree", { rel: "../escaped", files }).refused, /isn't a document's folder/);
  assert.match(m.step("writeTree", { rel: "demo/issue/plan/v1", files: [{ rel: "../../escaped", b64: "" }] }).refused, /isn't in the document/);
  assert.equal(readFileSync(join(folder, "index.html"), "utf8"), "again", "a refused one leaves what was there");
});

test("unauthorize takes out the hub's key line alone; trust marks the worktrees folder, keeping the rest of Claude's settings", (t) => {
  const m = machine(t);
  const keys = join(m.home, ".ssh/authorized_keys");
  assert.deepEqual(m.step("unauthorize", { key: "ssh-ed25519 HUB hub" }), { removed: false }, "no keys file");
  mkdirSync(dirname(keys), { recursive: true });
  writeFileSync(keys, "ssh-ed25519 MINE me\nssh-ed25519 HUB hub\nssh-ed25519 HUB2 other\n");
  assert.deepEqual(m.step("unauthorize", { key: "ssh-ed25519 HUB hub\n" }), { removed: true });
  assert.equal(readFileSync(keys, "utf8"), "ssh-ed25519 MINE me\nssh-ed25519 HUB2 other\n");
  assert.deepEqual(m.step("unauthorize", { key: "ssh-ed25519 HUB hub" }), { removed: false });

  const claude = join(m.home, ".claude.json");
  const { trusted } = m.step("trust");
  assert.equal(trusted, join(m.home, ".herdr/worktrees"));
  writeFileSync(claude, JSON.stringify({ theme: "dark", projects: { "/x": { a: 1 }, [trusted]: { b: 2 } } }));
  m.step("trust");
  assert.deepEqual(JSON.parse(readFileSync(claude, "utf8")), { theme: "dark", projects: { "/x": { a: 1 }, [trusted]: { b: 2, hasTrustDialogAccepted: true } } });
});

test("launchUrl gives every launch file here the hub's new address, private as before; errors gives this machine's log since a time", (t) => {
  const m = machine(t);
  const state = join(m.home, ".local/state/coordinator");
  assert.deepEqual(m.step("launchUrl", { url: "https://new" }), { rewritten: 0 }, "no launch files");
  const launches = { a: { hub: { url: "https://old", token: "t" }, first: "Go." }, b: { hub: { url: "https://new" } }, c: { first: "No hub." } };
  for (const [slot, launch] of Object.entries(launches)) {
    mkdirSync(join(state, "launch/demo", slot), { recursive: true });
    writeFileSync(join(state, "launch/demo", slot, "launch.json"), JSON.stringify(launch), { mode: 0o600 });
  }
  assert.deepEqual(m.step("launchUrl", { url: "https://new" }), { rewritten: 1 });
  const file = join(state, "launch/demo/a/launch.json");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { hub: { url: "https://new", token: "t" }, first: "Go." });
  assert.equal(statSync(file).mode & 0o777, 0o600);

  assert.deepEqual(m.step("errors"), []);
  const line = (at) => JSON.stringify({ at, message: at });
  writeFileSync(join(state, "errors.log.1"), `${line("2026-01-01")}\n`);
  writeFileSync(join(state, "errors.log"), `not json\n${line("2026-01-02")}\n${line("2026-01-03")}\n`);
  assert.deepEqual(m.step("errors").map((l) => l.at), ["2026-01-01", "2026-01-02", "2026-01-03"]);
  assert.deepEqual(m.step("errors", { since: "2026-01-02" }).map((l) => l.at), ["2026-01-03"]);
});

test("settings gives what applies to a repo there, the user's own over the default branch's file, and null when it can't be read", (t) => {
  const m = machine(t);
  const at = { repo: "demo", checkout: m.checkout, base: "main" };
  assert.equal(m.step("settings", { ...at, mine: {} }).land, "push");
  assert.equal(m.step("settings", { ...at, mine: { land: "pr" } }).land, "pr");
  m.theirs(".coordinator/settings.json", "{ not json");
  m.inCheckout("git fetch -q");
  assert.equal(m.step("settings", { ...at, mine: {} }), null);
});
