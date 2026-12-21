// Views draw from the mod's copy of the hub's State and Herdr's own live state, never a request of their own: what
// a view may take from the modules that reach the hub is an action, or one of a few named reads of what isn't
// State. A new way of reaching the hub has to be named here as one or the other before any view can use it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MOD } from "./helpers.js";

// Changing something on the hub (its answer comes back as State's Events).
const ACTIONS = new Set([
  "draftIssue", "createIssue", "editIssue", "closeIssue", "reopenIssue", "updatePr", "setLeash", "setLead", "answerFollower", "openDoc", "pairBrowser", "pairingCode",
  "addLink", "removeLink", "addComment", "editComment", "removeComment", "blockOn", "unblockOn", "moveIssue", "bringUnder", "sendToSlot", "markSeen", "saveProfile", "deleteProfile",
  "runAction", "setGithubOrg", "setRepoSetting", "addRepo", "removeRepo", "setSecrets", "addSkills", "removeSkills", "admit",
  "startSignIn", "signOut", "writeHubSettings", "switchHub", "shutDownHub", "takeOn", "deleteWorktree", "removeMachine", "removeRepo",
  "readWorktrees", "recheck", "trustWorktrees", "changeFeature", "featureAction",
]);
// Reads of what isn't the hub's State, each for a reason.
const READS = {
  secretsOf: "a repo's secret names, read from the hub's secrets store, which State never holds",
  skillsOf: "the shipped groups and each machine's installs, on the machines",
  busTypes: "the bus types an Action Step can run, with their bodies: the hub's code, not State",
  readStats: "each machine's memory, swap, disk and load, as the hub's throttle last read them",
  whatsTied: "what removing a machine or repo would leave or remove, read by the hub on the machines",
  whatIs: "what a space's folder is, read by the hub with git on its machine",
  worktreeState: "what deleting a worktree would lose, read by the hub on its machine",
  probeMachines: "which machines run a hub, before one is chosen",
  serverLabels: "Herdr's live labels on the hub's terminal",
  changeStamps: "Herdr's live labels on the hub's terminal",
};
// Plain helpers that reach nothing.
const PURE = new Set(["checksOf", "githubOf", "openShell", "lacks", "newForUser", "lastSeenTimes", "EVENTS", "TEMPLATE", "THROTTLE_NOTE", "STATUS", "DEVICE", "githubStatus", "missingSays", "takeOnRefusal", "MISSING_REPO", "looseWorktrees", "hasWork", "worktreeLines", "statRows", "levelBadge", "statsOf", "hubState", "hubStatus", "follow", "followHub", "prepare"]);
// The modules that reach the hub; and what no view may take from anywhere: the hub's API or a machine's shell.
const REACHING = ["bootstrap.js", "check.js", "hub-issues.js", "hub-machines.js", "hub-messages.js", "hub-profiles.js", "hub-repos.js", "hub-secrets.js", "hub-skills.js", "hub-features.js", "hub-throttle.js", "hub-state.js", "github.js", "hub.js", "worktrees.js", "removal.js", "machine-stats.js"];
const NEVER = new Set(["coord", "coordJson", "hubGet", "sh"]);

const views = readdirSync(MOD).filter((f) => /-(view|dialog)\.js$|^feature-.*\.js$/.test(f) || ["profile-form.js", "main.js"].includes(f));

test("a view never asks the hub: it takes only actions and the named reads of what isn't State", () => {
  for (const f of views) {
    const src = readFileSync(join(MOD, f), "utf8");
    for (const [, names, from] of src.matchAll(/import \{([^}]*)\} from "\.\/([^"]+)";/g)) {
      for (const name of names.split(",").map((n) => n.trim().split(/\s+as\s+/)[0]).filter(Boolean)) {
        assert.ok(!NEVER.has(name), `${f} takes ${name} from ${from}: views never reach the hub's API or a machine's shell themselves`);
        if (REACHING.includes(from)) assert.ok(ACTIONS.has(name) || name in READS || PURE.has(name), `${f} takes ${name} from ${from}, which isn't named here as an action, a read of what isn't State, or plain`);
      }
    }
  }
});

test("everything the modules that reach the hub offer is named here, so a new read can't slip into a view", () => {
  for (const m of REACHING) {
    const src = readFileSync(join(MOD, m), "utf8");
    for (const [, name] of src.matchAll(/^export (?:const|async function|function|class) ([A-Za-z_]+)/gm))
      assert.ok(ACTIONS.has(name) || name in READS || PURE.has(name) || !views.some((v) => readFileSync(join(MOD, v), "utf8").includes(name)), `${m} offers ${name} to views without saying what it is`);
  }
});
