// Properties, its UI side: the Slot view's Properties section, the names and values set on the slot (its data side is
// shared/feature-properties.js), each opening its link when it has one; drawn after the view's own sections.

import { panelSection, panelRow } from "./ui.js";
import { openLink } from "./machine.js";

class PropertiesSection {
  static at = "end";

  render(t, { data }) {
    const items = data?.items ?? [];
    if (!items.length) return [];
    return [panelSection(t, "Properties"), ...items.map((p) => panelRow(t, `slot-prop-${p.name}`, { name: p.name, detail: p.value, onClick: p.link ? () => openLink(p.link) : null }))];
  }
}

export default { name: "properties", slotSection: PropertiesSection };
