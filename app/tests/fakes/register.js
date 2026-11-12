// Loaded with node --import: Herdr's own modules (herdr, gpui-kit, gpui-base) resolve to these fakes,
// so the mods' code runs in plain Node under test.
import { register } from "node:module";

register("./hooks.js", import.meta.url);
