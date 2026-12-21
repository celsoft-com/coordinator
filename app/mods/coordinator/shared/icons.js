// The icons a group may take: Lucide's whole library (lucide.js), decoded once when first asked. A group keeps its
// icon's Lucide name; the hub refuses any other, and the mod draws each from a file it unpacks (the mod's icons.js).

import { Buffer } from "buffer";
import { gunzipSync } from "zlib";
import { LUCIDE, LUCIDE_VERSION } from "./lucide.js";

export const ICONS_VERSION = LUCIDE_VERSION;

let icons = null;
// name → [its SVG body, the words it's found by beyond its name's]
const library = () => (icons ??= new Map(Object.entries(JSON.parse(gunzipSync(Buffer.from(LUCIDE, "base64")).toString("utf8")))));

// The decoded library let go: the mod's next load retires this one's (the mod's hub-state.js), since Herdr's engine
// keeps what a reloaded load's modules hold.
export const forgetIcons = () => void (icons = null);

// Keys saved before groups picked from the whole library that aren't Lucide names, read as the icon each drew.
const RENAMED = { flask: "flask-conical" };

// A group's saved icon as a Lucide name, or null for its plain people icon.
export const iconName = (key) => (key ? (RENAMED[key] ?? key) : null);
export const isIcon = (name) => library().has(name);
export const iconNames = () => [...library().keys()];

// An icon's whole SVG, drawn as the mod's own icons are.
export const iconSvg = (name) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${library().get(name)[0]}</svg>\n`;

// The icons a filter finds, every word of it in an icon's name or the words it's found by: an exact name first, then
// names starting with it, then names holding every word, then the rest, each alphabetical. No filter: every icon.
export function matchIcons(filter) {
  const words = String(filter ?? "").toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return iconNames();
  const whole = words.join("-");
  const rank = (name, found) => (name === whole ? 0 : name.startsWith(whole) ? 1 : words.every((w) => name.includes(w)) ? 2 : found ? 3 : null);
  const hits = [];
  for (const [name, [, tags]] of library()) {
    const r = rank(name, words.every((w) => name.includes(w) || tags.includes(w)));
    if (r !== null) hits.push([r, name]);
  }
  return hits.sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])).map(([, name]) => name);
}
