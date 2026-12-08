// Move to group: the groups a slot can be moved into, as the panel shows them, opened as a popup from a right click on
// its row in the panel or its Slot view's Move to group, under what the Features add for the slot (features.js
// slotMenu: Make lead). The group it's in is marked; a click on another moves it there, running or not (only its
// group changes), and closes the popup.

import { v_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { hubState } from "./hub-state.js";
import { slotGroupOf } from "./shared/shared.js";
import { shownGroups, moveSlotTo } from "./hub-groups.js";
import { words } from "./ui-controls.js";
import { dialogFrame, sidebarHeader, groupHeader } from "./ui.js";
import { slotMenu } from "./features.js";
import { ROW } from "./ui-scale.js";

const WIDTH = 320;
const MOST = 420;
const HEADER = 41;

export const openMoveGroup = (slot) => openOverlay({ mod: "coordinator", kind: "popup", width: WIDTH, height: MOST, props: { dialog: "move-group", slot } });

export class MoveGroupDialog {
  render(t) {
    const { slot, overlay } = props();
    const state = hubState() ?? {};
    const now = slotGroupOf(state, slot);
    const rows = shownGroups(state).map((g) => (g.id === now
      ? groupHeader(t, `mg-${g.id}`, g.name, null, null, [words(t, "now in it", { size: "tiny", tone: "dim", fixed: true })], { color: g.color })
      : groupHeader(t, `mg-${g.id}`, g.name, null, () => {
        closeOverlay(overlay);
        moveSlotTo(slot, g.id);
      }, [], { color: g.color })));
    const menu = slotMenu(t, { name: slot, close: () => closeOverlay(overlay) });
    return dialogFrame(v_flex().id("mg").w_full(), t)
      .when(menu.length > 0, (el) => el.child(v_flex().id("mg-menu").px(6).pt(6).children(menu)))
      .child(sidebarHeader(t, `Move ${slot} to`, []))
      .child(v_flex().max_h(MOST - HEADER - (menu.length ? menu.length * ROW.list + 6 : 0)).child(v_flex().id("mg-list").min_h(0).overflow_y_scrollbar().px(6).pb(6).children(rows)));
  }
}
