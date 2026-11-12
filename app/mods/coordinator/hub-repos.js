// Repos' settings on each hub, as the mod reads and sets them: how each lands there (coord repo).

import { coordJson } from "./install.js";

// { land, pre_land, post_land, during_land, during_every, from: { setting: "yours" | "repo" | "default" } }.
export const repoSettingsOf = (machine, repo) => coordJson(machine, ["repo", repo]);

const FLAG = { land: "--land", pre_land: "--pre-land", post_land: "--post-land", during_land: "--during-land", during_every: "--during-every" };

// A repo's latest Change Summaries on a hub, newest first: [{ n, at, slot, commit, title, summary, link }].
export const changesOf = (machine, repo) => coordJson(machine, ["changes", repo, "--json"]);

// Sets one of the user's own settings for a repo on a hub; null clears it (back to the repo's, or the default).
export const setRepoSetting = (machine, repo, setting, value) =>
  coordJson(machine, ["repo", "set", repo, ...(value === null || value === "" ? ["--clear", setting] : [FLAG[setting], String(value)])]);
