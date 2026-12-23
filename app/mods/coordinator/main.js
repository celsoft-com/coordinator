// Coordinator's mod: one view per place Herdr shows it, chosen by its props: the sidebar panel (the default),
// the Slot and Repos views in the side panel, their buttons after the tab bar, and its dialogs.

import { View } from "gpui-kit";
import { theme, props, shared, nextCommand } from "herdr";
import { handle } from "./commands.js";
import { syncer } from "./sync.js";
import { settings } from "./store.js";
import { timed } from "./timing.js";
import { PanelView } from "./panel-view.js";
import { PanelButtons } from "./layout.js";
import { IssueDialog } from "./issue-dialog.js";
import { SlotView } from "./slot-view.js";
import { ReposView } from "./repos-view.js";
import { MachinesView } from "./machines-view.js";
import { SettingsDialog } from "./settings-dialog.js";
import { CheckDialog } from "./check-view.js";
import { RepoDialog, AddRepoDialog } from "./repo-dialog.js";
import { StartDialog } from "./start-dialog.js";
import { GroupDialog } from "./group-dialog.js";
import { NoticesDialog } from "./notices-dialog.js";
import { MoveGroupDialog } from "./move-group-dialog.js";
import { SlotOpeningDialog } from "./slot-opening.js";
import { reportError, marked, interrupted } from "./errors.js";
import { featureDialogs } from "./features.js";
import { forgetDrafts } from "./drafts.js";

const SYNC_MS = 2000;
const DIALOGS = { settings: SettingsDialog, issue: IssueDialog, check: CheckDialog, repo: RepoDialog, "repo-add": AddRepoDialog, start: StartDialog, group: GroupDialog, notices: NoticesDialog, "move-group": MoveGroupDialog, "slot-opening": SlotOpeningDialog, ...featureDialogs() };
const VIEWS = { slot: SlotView, repos: ReposView, machines: MachinesView, "issues-button": PanelButtons };

// The cx a copy is made with: what it spawns as it's made starts a moment later, from a timer of its own. Herdr runs the
// promise jobs a copy's init leaves under whichever copy runs next, and what they ask Herdr for is then that one's: under
// a popup closing as this one opens, it's never answered (a timer's own jobs are run under the copy that set it).
const making = (cx) => ({ ...cx, spawn: (fn) => cx.timer.after(0, (cx) => cx.spawn(fn)) });

export default class Coordinator extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.copyProps = p;
    const Shown = DIALOGS[p.dialog] ?? VIEWS[p.view] ?? PanelView;
    this.what = p.dialog ? `${p.dialog} dialog` : p.view ? `${p.view} view` : "panel";
    try {
      this.shown = marked(`${this.what}: open`, () => new Shown(this, making(cx)));
    } catch (e) {
      reportError(`${this.what}: open`, e);
      throw e;
    }
    // Mod sync runs from the buttons, there whenever Coordinator's layout is, so updates keep coming even if the
    // sidebar panel is lost.
    if (Shown === PanelButtons) {
      cx.timer.every(SYNC_MS, () => {
        interrupted();
        timed("Mod sync's first check", () => syncer.tick(settings().sync));
      });
      // The mod's own commands (coordinator.<command>), heard here, where Coordinator always is.
      cx.spawn(async (cx) => {
        for (;;) handle(await nextCommand(), cx);
      });
    }
  }

  // Its overlay or block gone, or the app quitting: what Mod sync kept of its fields goes with it (drafts.js).
  close() {
    forgetDrafts(this.copyProps);
  }

  render(cx) {
    try {
      return marked(`${this.what}: draw`, () => this.shown.render(theme(), cx));
    } catch (e) {
      reportError(`${this.what}: draw`, e);
      throw e;
    }
  }
}
