// Repo Runbooks, its hub side (hub/features.js; the data is shared/feature-repo-runbooks.js): an agent that changes its
// repo's Runbook knows of it, so it isn't told as every other slot using that Runbook is (runbook-changes.js). Run by
// Node on the hub, never loaded by the mod.

import { knownTo } from "./runbook-changes.js";

export default {
  name: "repo-runbooks",
  changed: (repo, _change, before, _after, { state, by }) => {
    if (!by) return;
    const record = state.repoPlugins?.[repo] ?? {};
    knownTo(by, { ...state, repoPlugins: { ...state.repoPlugins, [repo]: { ...record, plugins: { ...record.plugins, "repo-runbooks": before } } } }, state);
  },
};
