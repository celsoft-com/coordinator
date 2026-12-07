// The Features' UI sides (CLAUDE.md, Features as plugins): each a `feature-*.js` module exporting what it adds,
// which the core draws without knowing any Feature; a Feature with data has its data side too, listed in
// shared/features.js. A new Feature is a module listed here; nothing else changes.
// What a Feature may add, so far:
// - `slotButtons(t, { name, repo, group, space })`: icon buttons in the Slot view's row of buttons (`space` its space in
//   this app's Herdr, or null).
// - `slotSection`: a class made once per Slot view (`new slotSection(host, cx)`, so it keeps its own fields and what's
//   being dragged), whose `render(t, { name, repo, group, data })` gives the elements of its section of the Slot view,
//   `data` its Feature's data on the slot (null with none yet); `host` is what the view does for it: `tell(cx, slot,
//   message)` its agent as the user, `fail(e)` shown in the view, and `sending()` while a message goes. Its sections
//   are drawn before the view's own (Plans, Landing), or after them when its class says `static at = "end"`.
// - `dialogs`: { name: Class } opened with openOverlay's `props.dialog`.

import close from "./feature-close.js";
import repoIssues from "./feature-repo-issues.js";
import issue from "./feature-issue.js";
import feedback from "./feature-feedback.js";
import tasks from "./feature-tasks.js";
import properties from "./feature-properties.js";

export const FEATURES = [close, repoIssues, issue, feedback, tasks, properties];

export const featureDialogs = () => Object.assign({}, ...FEATURES.map((f) => f.dialogs ?? {}));
export const slotButtons = (t, slot) => FEATURES.flatMap((f) => f.slotButtons?.(t, slot) ?? []);
// Each Feature's section of a Slot view, made for that view: { name, section, at } (`at` "start" or "end").
export const slotSections = (host, cx) => FEATURES.filter((f) => f.slotSection).map((f) => ({ name: f.name, section: new f.slotSection(host, cx), at: f.slotSection.at ?? "start" }));
