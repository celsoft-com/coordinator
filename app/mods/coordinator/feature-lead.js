// Lead, a UI side alone: Make lead, or Stop leading, for a slot of a group the user made, from its Slot view's row of
// buttons and from the popup its row in the panel opens on a right click. Both run `coord group lead`, so the hub
// tells the slot made lead, and the one that no longer leads, as from anywhere else. Never for a slot of the default
// group (its loose slots) or the Error Watcher's.

import { hubState } from "./hub-state.js";
import { DEFAULT_GROUP, slotGroupOf } from "./shared/shared.js";
import { setLead } from "./hub-groups.js";
import { post } from "./notices.js";
import { iconAction, listRow } from "./ui.js";

const CROWN = "mods/coordinator/crown.svg";

// The group `slot` works in and whether it leads it, or null where Make lead doesn't apply.
function leading(slot) {
  const state = hubState() ?? {};
  if (state.errorWatch?.slot === slot) return null;
  const id = slotGroupOf(state, slot);
  const group = id && state.groups?.[id];
  if (!group || id === DEFAULT_GROUP || group.loose) return null;
  return { id, name: group.name ?? id, leads: group.lead === slot };
}

const toggle = (slot, g) => setLead(g.id, g.leads ? null : slot)
  .catch((e) => post({ title: g.leads ? `Couldn't stop ${slot} leading` : `Couldn't make ${slot} lead`, body: String(e?.message ?? e), level: "error" }));

export default {
  name: "lead",
  slotButtons: (t, { name }) => {
    const g = leading(name);
    return g ? [iconAction(t, "slot-lead", CROWN, g.leads ? `Stop leading ${g.name}` : `Make lead of ${g.name}`, () => toggle(name, g))] : [];
  },
  slotMenu: (t, { name, close }) => {
    const g = leading(name);
    return g ? [listRow(t, "menu-lead", { icon: CROWN, name: g.leads ? "Stop leading" : "Make lead", detail: g.name, onClick: () => { close(); toggle(name, g); } })] : [];
  },
};
