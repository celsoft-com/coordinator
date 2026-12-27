// Repos' settings on the hub, as the mod reads and sets them: how each lands (coord repo).

import { coordJson } from "./install.js";

const FLAG = { defaults: "--defaults", land: "--land", draft_prs: "--draft-prs", catch_up: "--catch-up", pre_land: "--pre-land", post_land: "--post-land", during_land: "--during-land", during_every: "--during-every" };

// The user's own choice of account, name and email for an org's repos on a hub.
export const setGithubOrg = (org, { login, name, email }) =>
  coordJson(["github", "set", org, ...(login ? ["--login", login] : []), ...(name ? ["--name", name] : []), ...(email ? ["--email", email] : [])]);

// Sets one of the user's own settings for a repo on a hub; null clears it (back to the repo's, or the default).
export const setRepoSetting = (repo, setting, value) =>
  coordJson(["repo", "set", repo, ...(value === null || value === "" ? ["--clear", setting] : [FLAG[setting], typeof value === "boolean" ? (value ? "on" : "off") : String(value)])]);

// The hub's list of repos it works with: ["org/repo"].
export const reposOf = async () => (await coordJson(["repos"])).repos;

// org/repo (or its GitHub URL) added to the hub's list once GitHub has it: { repo, added }. Refused with code 5 when
// GitHub doesn't have it; `create` (private or public, the user's pick) makes it there first.
export const MISSING_REPO = 5;
export const addRepo = (text, { create = null } = {}) => coordJson(["repos", "add", text, ...(create ? ["--create", create] : [])]);

// A repo taken off the hub's list.
export const removeRepo = (repo) => coordJson(["repos", "rm", repo]);
