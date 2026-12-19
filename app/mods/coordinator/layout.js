// Coordinator's place in Herdr's layout: its views in the side panel (beside Files and Changes) and their
// buttons after the tab bar, put back into a saved layout that lacks them; showing and hiding the views.

import { layout as current, run, shared, setShared, openOverlay } from "herdr";
import { h_flex } from "gpui-base";
import { surface } from "./ui-controls.js";
import { tabBarButton, bellButton } from "./ui.js";
import { notices } from "./notices.js";
import { openNotices } from "./notices-dialog.js";
import { featurePanels } from "./features.js";

export function findNode(node, id) {
  if (node?.id === id) return node;
  for (const c of node?.children ?? []) {
    const f = findNode(c, id);
    if (f) return f;
  }
  return null;
}
// Coordinator's views in Herdr's side panel, beside Files and Changes, each opened by its button: Repos an icon in the
// sidebar's header, Machines after the tab bar, and the Slot view none, since it follows the sidebar's
// selection (`followSlot`); then each Feature's (features.js `panels`).
const PANELS = [
  { id: "slot", title: "Slot", button: false },
  { id: "repos", title: "Repos", icon: "mods/coordinator/github.svg", button: "sidebar" },
  { id: "machines", title: "Machines", icon: "frame/settings/server.svg" },
];
export const panels = () => [...PANELS, ...featurePanels()];
// Views Coordinator once had in the side panel: an issue's details are a popup now (feature-issue.js).
const RETIRED = ["issues"];
export const panelShown = (id) => {
  const panel = findNode(current(), "panel");
  return Boolean(panel && !panel.hidden && findNode(current(), "panel-body")?.active === id);
};
const BUTTONS_PX = 210;
const BUTTON_BLOCK = { id: "issues-button", type: "block", size: { px: BUTTONS_PX }, window_drag: true, content: { mod: "coordinator", props: { view: "issues-button" } } };

// The shown coordinator layout given what a saved copy may lack: each view's block in the side panel, and
// their buttons after Herdr's tab bar. They also join the panels Herdr's tab bar remembers per space.
export function ensureLayout() {
  if (shared("layout") !== "coordinator") return;
  const remembered = shared("workspace.panels") ?? ["files", "changes"];
  const missing = panels().map((p) => p.id).filter((id) => !remembered.includes(id));
  const kept = remembered.filter((id) => !RETIRED.includes(id));
  if (missing.length || kept.length < remembered.length) setShared("workspace.panels", [...kept, ...missing]);
  const tree = JSON.parse(JSON.stringify(current()));
  let changed = false;
  const stack = findNode(tree, "panel-body");
  // A view Coordinator no longer has, taken out of the side panel it put it in.
  const ours = (stack?.children ?? []).filter((c) => !(RETIRED.includes(c.id) && c.content?.mod === "coordinator"));
  if (stack && ours.length < stack.children.length) {
    stack.children = ours;
    if (RETIRED.includes(stack.active)) stack.active = ours[0]?.id;
    changed = true;
  }
  for (const p of panels())
    if (stack && !stack.children?.some((c) => c.id === p.id)) {
      stack.children = [...(stack.children ?? []), { id: p.id, type: "block", content: { mod: "coordinator", props: { view: p.id } } }];
      changed = true;
    }
  // The sidebar panel itself, under Herdr's own lists, put back if Herdr dropped it (as when the mod went missing).
  const lists = findNode(tree, "sidebar-lists");
  if (lists && !findNode(tree, "coordinator")) {
    lists.children = [...(lists.children ?? []), { id: "coordinator", type: "block", size: { weight: 3 }, content: { mod: "coordinator" } }];
    changed = true;
  }
  const buttons = findNode(tree, "issues-button");
  if (buttons && buttons.size?.px !== BUTTONS_PX) {
    buttons.size = { px: BUTTONS_PX };
    changed = true;
  }
  if (!buttons) {
    const parent = (function up(n) {
      if (n?.children?.some((c) => c.id === "tabs")) return n;
      for (const c of n?.children ?? []) {
        const f = up(c);
        if (f) return f;
      }
      return null;
    })(tree);
    if (parent) {
      const i = parent.children.findIndex((c) => c.id === "tabs");
      const tabs = parent.children[i];
      parent.children[i] = { id: "tabs-row", type: "row", size: tabs.size ?? { px: 42 }, children: [{ ...tabs, size: { weight: 1 } }, BUTTON_BLOCK] };
      changed = true;
    }
  }
  if (changed) run("layout.set", { layout: tree });
}

// Shows a view in the side panel; its button again hides it.
export function showPanel(id) {
  ensureLayout();
  if (panelShown(id)) return run("layout.hide", { id: "panel" });
  run("layout.select", { stack: "panel-body", child: id });
  run("layout.show", { id: "panel" });
}

// Shows a view of the side panel, never toggling it closed.
export function openPanel(id) {
  ensureLayout();
  run("layout.select", { stack: "panel-body", child: id });
  run("layout.show", { id: "panel" });
}

// Shows the Slot view (it follows the focused space).
export const showSlot = () => openPanel("slot");

// The Slot view kept on the sidebar's selection: open on `slot` when it's one, else the panel closed if the Slot view
// is what it shows, never another slot shown in its place.
export function followSlot(slot) {
  if (slot) return showSlot();
  if (panelShown("slot")) run("layout.hide", { id: "panel" });
}

// Coordinator's Settings, at one section when given.
export const openSettings = (section) => openOverlay({ mod: "coordinator", kind: "dialog", width: 860, height: 620, props: { dialog: "settings", section } });

// Machines, after Herdr's tab bar, opened and closed like its Files and Changes, then the
// bell, rightmost, which opens Coordinator's notices.
export class PanelButtons {
  // The buttons are in every coordinator layout, so they put back what it lacks, even the sidebar panel.
  constructor() {
    ensureLayout();
  }

  render(t) {
    return surface(h_flex().size_full().pr(10).gap(3).items_center().justify_end(), t, "tabbar")
      .children(panels().filter((p) => p.button === undefined).map((p) => tabBarButton(t, `panel-${p.id}`, p.icon, p.title, panelShown(p.id), () => showPanel(p.id))))
      .child(bellButton(t, "bell", notices().length, notices().some((n) => n.level === "error"), () => openNotices()));
  }
}
