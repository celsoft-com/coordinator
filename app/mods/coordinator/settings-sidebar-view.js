// Settings, Sidebar: which of Herdr's own lists stay beside Coordinator's.

import { v_flex } from "gpui-base";
import { settings } from "./store.js";
import { SettingsSection, saveLocal } from "./settings-section.js";
import { toggle } from "./ui-controls.js";
import { sectionHeading, settingRow } from "./ui.js";

export class SidebarSettings extends SettingsSection {
  render(t) {
    const s = settings();
    const flip = (key) => (_e, cx) => this.act(cx, `side-${key}`, "Saving…", () => saveLocal({ [key]: !s[key] }));
    return v_flex().w_full()
      .child(sectionHeading(t, "Sidebar"))
      .child(settingRow(t, "Herdr's Spaces list", "Coordinator lists every slot's space; show Herdr's own list too.", toggle(t, "st-spaces", s.spaces, flip("spaces"))))
      .when(...this.ended(t, "side-spaces"))
      .child(settingRow(t, "Herdr's Agents list", "Coordinator shows each space's agent; show Herdr's own list too.", toggle(t, "st-agents", s.agents, flip("agents"))))
      .when(...this.ended(t, "side-agents"));
  }
}
