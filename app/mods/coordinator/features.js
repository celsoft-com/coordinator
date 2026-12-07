// The features plugged into the mod (CLAUDE.md, Features as plugins): each a `feature-*.js` module exporting what it
// adds, which the core draws without knowing any feature. A new feature is a module listed here; nothing else changes.
// What a feature may add, so far:
// - `slotButtons(t, { name, repo, group })`: icon buttons in the Slot view's row of buttons.
// - `dialogs`: { name: Class } opened with openOverlay's `props.dialog`.

import repoIssues from "./feature-repo-issues.js";
import issue from "./feature-issue.js";
import feedback from "./feature-feedback.js";

export const FEATURES = [repoIssues, issue, feedback];

export const featureDialogs = () => Object.assign({}, ...FEATURES.map((f) => f.dialogs ?? {}));
export const slotButtons = (t, slot) => FEATURES.flatMap((f) => f.slotButtons?.(t, slot) ?? []);
