// The Features' UI sides (CLAUDE.md, Features as plugins): each a `feature-*.js` module exporting what it adds,
// which the core draws without knowing any Feature; a Feature with data has its data side too, listed in
// shared/features.js. A new Feature is a module listed here; nothing else changes.
// What a Feature may add, so far:
// - `slotButtons(t, { name, repo, group })`: icon buttons in the Slot view's row of buttons.
// - `slotSection`: a class made once per Slot view (`new slotSection(cx)`, so it keeps its own fields and what's being
//   dragged), whose `render(t, { name, repo, group, data })` gives the elements of its section of the Slot view, `data`
//   its Feature's data on the slot (null with none yet).
// - `dialogs`: { name: Class } opened with openOverlay's `props.dialog`.

import repoIssues from "./feature-repo-issues.js";
import issue from "./feature-issue.js";
import feedback from "./feature-feedback.js";

export const FEATURES = [repoIssues, issue, feedback];

export const featureDialogs = () => Object.assign({}, ...FEATURES.map((f) => f.dialogs ?? {}));
export const slotButtons = (t, slot) => FEATURES.flatMap((f) => f.slotButtons?.(t, slot) ?? []);
// Each Feature's section of a Slot view, made for that view: { name, section }.
export const slotSections = (cx) => FEATURES.filter((f) => f.slotSection).map((f) => ({ name: f.name, section: new f.slotSection(cx) }));
