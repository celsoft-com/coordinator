// What a view draws laid out by a real browser, so a test can say what the user can see and click: the fakes' elements
// written as HTML, their layout calls as the CSS they stand for (Herdr lays out with flexbox too), in headless Chrome.
// Only what places things is written: sizes, padding, gaps, flex, wrapping, clipping and scrolling.

const px = (v) => (v === true ? "" : typeof v === "number" ? `${v}px` : v);
const side = (prop) => (v) => `${prop}:${px(v)}`;
const both = (prop, a, b) => (v) => `${prop}-${a}:${px(v)};${prop}-${b}:${px(v)}`;
const border = (prop) => (v) => `${prop}:${px(v === true ? 1 : v)} solid`;
const CSS = {
  w: side("width"), h: side("height"), min_w: side("min-width"), min_h: side("min-height"), max_w: side("max-width"), max_h: side("max-height"),
  size: (v) => `width:${px(v)};height:${px(v)}`, size_full: () => "width:100%;height:100%", w_full: () => "width:100%", h_full: () => "height:100%", max_w_full: () => "max-width:100%",
  p: side("padding"), px: both("padding", "left", "right"), py: both("padding", "top", "bottom"), pt: side("padding-top"), pb: side("padding-bottom"), pl: side("padding-left"), pr: side("padding-right"),
  mt: side("margin-top"), mb: side("margin-bottom"), ml: side("margin-left"), mr: side("margin-right"), mx: both("margin", "left", "right"),
  gap: side("gap"), flex: () => "display:flex", flex_1: () => "flex:1 1 0%", flex_none: () => "flex:none", flex_wrap: () => "flex-wrap:wrap",
  items_center: () => "align-items:center", items_start: () => "align-items:flex-start", items_end: () => "align-items:flex-end",
  justify_center: () => "justify-content:center", justify_end: () => "justify-content:flex-end", justify_between: () => "justify-content:space-between",
  relative: () => "position:relative", absolute: () => "position:absolute", top: side("top"), right: side("right"), bottom: side("bottom"), left: side("left"),
  border_1: () => "border:1px solid", border_t: border("border-top"), border_b: border("border-bottom"), border_l: border("border-left"), border_r: border("border-right"),
  line_height: side("line-height"),
  // Clipped, never scrolled by anyone: what's past the edge can't be reached.
  overflow_hidden: () => "overflow:clip", overflow_y_scrollbar: () => "overflow-x:hidden;overflow-y:auto",
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

function html(node) {
  const style = [
    node.flow ? `display:flex;flex-direction:${node.flow}` : "",
    // The padding and size a call names come in the order they were made, the last one winning, as in Herdr.
    ...Object.entries(node.styles).map(([k, v]) => CSS[k]?.(v) ?? ""),
    node.size ? `font-size:${px(node.size)}` : "",
    node.truncated ? "overflow:clip;white-space:nowrap;text-overflow:ellipsis" : "white-space:pre-wrap",
  ].filter(Boolean).join(";");
  return `<div${node._id ? ` data-id="${esc(node._id)}"` : ""} style="${esc(style)}">${node.texts.map(esc).join("")}${node.kids.map(html).join("")}</div>`;
}

// `node` drawn in a box `width` by `height`, clipped to it as Herdr clips a popup or a side panel, in `page` (chrome.js).
// Says `sees(id, scrolled)`: whether the user can click all along that element as it stands or, with `scrolled`, once
// they scroll down to it.
export async function laidOut(page, node, { width, height }) {
  // Scrollbars drawn over what scrolls, as Herdr's, take no room.
  const doc = `<style>*{box-sizing:border-box;margin:0;border-color:#888;scrollbar-width:none}body{font:13px/1.6 -apple-system,sans-serif}</style><div style="width:${width}px;height:${height}px;overflow:clip">${html(node)}</div>`;
  await page.send("Emulation.setDeviceMetricsOverride", { width: Math.max(width, 200), height: Math.ceil(height), deviceScaleFactor: 1, mobile: false });
  await page.evaluate(`document.body.innerHTML = ${JSON.stringify(doc)}`);
  const sees = (id, scrolled = false) => page.evaluate(`(() => {
    const el = document.querySelector('[data-id=' + JSON.stringify(${JSON.stringify(id)}) + ']');
    if (!el) return false;
    for (const s of document.querySelectorAll("*")) if (getComputedStyle(s).overflowY === "auto") {
      s.scrollTop = 0;
      if (${scrolled} && s.contains(el)) s.scrollTop = el.getBoundingClientRect().bottom - s.getBoundingClientRect().bottom + 20;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && [r.left + 3, (r.left + r.right) / 2, r.right - 3].every((x) => el.contains(document.elementFromPoint(x, (r.top + r.bottom) / 2)));
  })()`);
  return { sees };
}
