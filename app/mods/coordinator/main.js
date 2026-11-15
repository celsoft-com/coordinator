// Coordinator's mod: one view per place Herdr shows it, chosen by its props: the sidebar panel (the default),
// the Slot, Issues and Repos views in the side panel, their buttons after the tab bar, and its dialogs.

import { View } from "gpui-kit";
import { theme, props, shared, nextCommand } from "herdr";
import { handle } from "./commands.js";
import { syncer } from "./sync.js";
import { settings } from "./store.js";
import { PanelView } from "./panel-view.js";
import { PanelButtons } from "./layout.js";
import { IssueDialog } from "./issue-dialog.js";
import { IssuesView } from "./issues-view.js";
import { SlotView } from "./slot-view.js";
import { ReposView } from "./repos-view.js";
import { MachinesView } from "./machines-view.js";
import { CloseDialog } from "./close-dialog.js";
import { SettingsDialog } from "./settings-dialog.js";
import { CheckDialog } from "./check-view.js";
import { RepoDialog, AddRepoDialog } from "./repo-dialog.js";
import { StartDialog } from "./start-dialog.js";

const SYNC_MS = 2000;
// When this module was evaluated: the same in every copy until Herdr loads the mod's code again.
const LOADED = new Date().toISOString();
const DIALOGS = { settings: SettingsDialog, issue: IssueDialog, check: CheckDialog, close: CloseDialog, repo: RepoDialog, "repo-add": AddRepoDialog, start: StartDialog };
const VIEWS = { issues: IssuesView, slot: SlotView, repos: ReposView, machines: MachinesView, "issues-button": PanelButtons };

export default class Coordinator extends View {
  init(_props, cx) {
    const p = props() ?? {};
    const Shown = DIALOGS[p.dialog] ?? VIEWS[p.view] ?? PanelView;
    // Each copy's start, in Herdr's log, so a copy started again and again shows.
    console.log(`coordinator: ${p.dialog ?? p.view ?? "panel"} copy started (module ${LOADED})`);
    this.shown = new Shown(this, cx);
    // Mod sync runs from the buttons, there whenever Coordinator's layout is, so updates keep coming even if the
    // sidebar panel is lost.
    if (Shown === PanelButtons) {
      cx.timer.every(SYNC_MS, () => syncer.tick(settings().sync));
      // The mod's own commands (coordinator.<command>), heard here, where Coordinator always is.
      cx.spawn(async (cx) => {
        for (;;) handle(await nextCommand(), cx);
      });
    }
  }

  render(cx) {
    return this.shown.render(theme(), cx);
  }
}
