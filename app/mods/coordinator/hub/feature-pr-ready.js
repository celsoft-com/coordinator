// Draft landing PRs, its hub side (hub/features.js): a slot's landing PR that's a draft, whoever made it one, puts its
// Wait for the user's Mark ready in the slot's Runbook (shared/feature-pr-ready.js, landing-tasks.js).

import { watcher } from "./landing-tasks.js";
import { KIND } from "../shared/feature-pr-ready.js";

const waitsOf = (l) => (l.draft ? [{ text: "The PR is a draft. Reviewers aren't asked until it's marked ready.", with: { for: KIND, url: l.url } }] : []);

export default { name: "pr-ready", watchAgents: () => watcher(waitsOf) };
