// The bell's list: Coordinator's notices on this computer, newest first, opened as a popup from the bell after the
// tab bar. A click does what the notice is for and marks it read; Mark read and Mark all read clear them.

import { v_flex } from "gpui-base";
import { openOverlay, closeOverlay, props } from "herdr";
import { notices, follow, markRead, markAllRead, age } from "./notices.js";
import { link } from "./ui-controls.js";
import { dialogFrame, sidebarHeader, noticeRow, emptyList } from "./ui.js";

// A popup is as tall as what it draws, `height` only the most, laid out at the smallest its root allows: the root
// can't shrink below its notices, and a box around the list holds it to the room under the header, where it shrinks
// and scrolls. The cap isn't on the list itself, since Herdr's scroll area keeps it on the scrolled content too.
const WIDTH = 380;
const MOST = 440;
const HEADER = 41;

export const openNotices = () => openOverlay({ mod: "coordinator", kind: "popup", width: WIDTH, height: MOST, props: { dialog: "notices" } });

export class NoticesDialog {
  constructor() {
    this.overlay = props()?.overlay;
    this.hovered = null;
  }

  render(t) {
    const list = notices();
    const now = Date.now();
    const close = () => closeOverlay(this.overlay);
    const rows = list.map((n, i) => noticeRow(t, `nt-${n.at}`, {
      ...n,
      age: age(n.at, now),
      hovered: this.hovered === n.at,
      onClick: () => {
        follow(n);
        close();
      },
      onHover: (on, cx) => {
        if (on) this.hovered = n.at;
        else if (this.hovered === n.at) this.hovered = null;
        cx.notify();
      },
      // The next notice slides up into this one's place, its Mark read under the mouse.
      onRead: () => {
        this.hovered = list[i + 1]?.at ?? null;
        markRead(n.at);
      },
    }));
    return dialogFrame(v_flex().id("nt").w_full(), t)
      .child(sidebarHeader(t, "Notifications", [list.length ? link(t, "nt-all", "Mark all read", () => { markAllRead(); close(); }) : null]))
      .child(list.length
        ? v_flex().max_h(MOST - HEADER).child(v_flex().id("nt-list").min_h(0).overflow_y_scrollbar().px(6).pb(6).children(rows))
        : emptyList(t, "No notifications"));
  }
}
