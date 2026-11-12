// Coordinator's mod: one view per place Herdr shows it, chosen by its props: the sidebar panel (the default),
// the Slot and Issues views in the side panel, their buttons after the tab bar, and its dialogs.

import { View } from "gpui-kit";
import { theme, props, shared } from "herdr";
import { PanelView } from "./panel-view.js";
import { PanelButtons } from "./layout.js";
import { IssueDialog } from "./issue-dialog.js";
import { IssuesView } from "./issues-view.js";
import { SlotView } from "./slot-view.js";
import { RemoveDialog } from "./remove-dialog.js";
import { SettingsDialog } from "./settings-dialog.js";
import { CheckDialog } from "./check-view.js";

const DIALOGS = { settings: SettingsDialog, issue: IssueDialog, check: CheckDialog, remove: RemoveDialog };
const VIEWS = { issues: IssuesView, slot: SlotView, "issues-button": PanelButtons };

export default class Coordinator extends View {
  init(_props, cx) {
    const p = props() ?? {};
    const Shown = DIALOGS[p.dialog] ?? VIEWS[p.view] ?? PanelView;
    this.shown = new Shown(this, cx);
  }

  render(cx) {
    return this.shown.render(theme(), cx);
  }
}
