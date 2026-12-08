// Wake-up, its UI side: the Slot view's Wake-up section while it's on (its data side is shared/feature-wake.js): how
// long its agent rests before each wake-up and its note, with Turn off; drawn after the view's own sections.

import { button } from "./ui-controls.js";
import { panelSection, panelRow } from "./ui.js";
import { changeFeature } from "./hub-features.js";

class WakeSection {
  static at = "end";

  constructor(host) {
    this.host = host;
  }

  off(cx, slot) {
    cx.spawn(async (cx) => {
      await changeFeature("wake", slot, { off: true }).catch((e) => this.host.fail(e));
      cx.notify();
    });
  }

  render(t, { name, data }) {
    if (!data?.on) return [];
    return [
      panelSection(t, "Wake-up", button(t, "slot-wake-off", "Turn off", (cx) => this.off(cx, name), { kind: "quiet", tooltip: "Stop waking its agent" })),
      panelRow(t, "slot-wake", { name: `Every ${data.every} min resting`, detail: data.note ?? "" }),
    ];
  }
}

export default { name: "wake", slotSection: WakeSection };
