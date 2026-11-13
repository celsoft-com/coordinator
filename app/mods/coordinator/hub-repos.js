// Repos' settings on each hub, as the mod reads and sets them: how each lands there (coord repo).

import { coordJson } from "./install.js";

// { land, pre_land, post_land, during_land, during_every, from: { setting: "yours" | "repo" | "default" } }.
export const repoSettingsOf = (machine, repo) => coordJson(machine, ["repo", repo]);

const FLAG = { defaults: "--defaults", land: "--land", pre_land: "--pre-land", post_land: "--post-land", during_land: "--during-land", during_every: "--during-every" };

// A repo's latest Change Summaries on a hub, newest first: [{ n, at, slot, commit, title, summary, link }].
export const changesOf = (machine, repo) => coordJson(machine, ["changes", repo, "--json"]);

// GitHub by org on a hub: { accounts: [login], orgs: { org: { login, name, email, ssh, from: "repos" | "yours" } } }.
export const githubOf = (machine) => coordJson(machine, ["github"]);

// The user's own choice of account, name and email for an org's repos on a hub.
export const setGithubOrg = (machine, org, { login, name, email }) =>
  coordJson(machine, ["github", "set", org, ...(login ? ["--login", login] : []), ...(name ? ["--name", name] : []), ...(email ? ["--email", email] : [])]);

// Sets one of the user's own settings for a repo on a hub; null clears it (back to the repo's, or the default).
export const setRepoSetting = (machine, repo, setting, value) =>
  coordJson(machine, ["repo", "set", repo, ...(value === null || value === "" ? ["--clear", setting] : [FLAG[setting], typeof value === "boolean" ? (value ? "on" : "off") : String(value)])]);

// The hub's list of repos it works with: ["org/repo"].
export const reposOf = async (machine) => (await coordJson(machine, ["repos"])).repos;

// org/repo (or its GitHub URL) added to the hub's list: { repo, added }.
export const addRepo = (machine, text) => coordJson(machine, ["repos", "add", text]);

// A repo taken off the hub's list.
export const removeRepo = (machine, repo) => coordJson(machine, ["repos", "rm", repo]);
