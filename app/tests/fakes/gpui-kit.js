// A fake of gpui-kit: every element takes any style call and keeps its children, so a test can read the
// text a view draws (textOf) and press what it can click (press).

// What Herdr refuses inside a lazy list's item renderer (its quickjs engine): every handler, since the rows are rebuilt
// each frame. The list's own on_item_click and on_item_secondary_click are registered from render(), outside it.
const HANDLERS = new Set(["on_click", "on_link_click", "on_selection_change", "on_resize", "on_size_change", "on_change", "on_token_click",
  "on_token_hover", "on_open_change", "on_confirm", "on_dismiss", "on_step", "on_item_click", "on_item_secondary_click", "on_mouse_move",
  "on_window_mouse_move", "on_hover", "on_key_down", "on_key_up", "on_modifiers_changed", "on_mouse_down_out", "on_drop", "on_scroll_wheel",
  "on_pinch", "on_action", "on_mouse_down", "on_mouse_up", "on_window_mouse_up"]);
let inRows = false;

export function el() {
  const node = { texts: [], kids: [], handlers: {}, _id: null, truncated: false, error: null, rowKey: null, styles: {} };
  const proxy = new Proxy(node, {
    get(target, k) {
      if (k in target) return target[k];
      if (inRows && HANDLERS.has(k)) throw new TypeError(`\`${k}\` cannot be registered from a virtual list's item renderer`);
      // Herdr refuses anything else: "child(value) expects an element, a string, or an entity from cx.new(Class, props)".
      if (k === "child") return (c) => {
        if (c == null || typeof c === "boolean") throw new TypeError("child(value) expects an element, a string, or an entity from cx.new(Class, props)");
        typeof c === "object" ? target.kids.push(c) : target.texts.push(String(c));
        return proxy;
      };
      if (k === "children") return (list) => {
        if (!Array.isArray(list)) throw new Error("children() takes an array");
        for (const c of list) if (c != null) target.kids.push(c);
        return proxy;
      };
      // A Popup's, a Popover's or a HoverCard's content: drawn, so kept as a child.
      if (k === "content") return (c) => (target.kids.push(c), proxy);
      if (k === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
      if (k === "id") return (v) => ((target._id = v), proxy);
      if (k === "text_color") return (v) => ((target.color = v), proxy);
      if (k === "bg") return (v) => ((target.bg = v), proxy);
      if (k === "text_size") return (v) => ((target.size = v), proxy);
      if (k === "tooltip") return (v) => ((target.tooltip = v), proxy);
      if (k === "opacity") return (v) => ((target.opacity = v), proxy);
      if (k === "truncate") return () => ((target.truncated = true), proxy);
      // A press or release of one button, kept by it: handlers.on_mouse_down_left, handlers.on_window_mouse_up_left...
      if (k === "on_mouse_down" || k === "on_mouse_up" || k === "on_window_mouse_up") return (button, fn) => ((target.handlers[`${k}_${button}`] = fn), proxy);
      if (HANDLERS.has(k)) return (fn) => ((target.handlers[k] = fn), proxy);
      // Every other call is kept by name with what it was given (true for none), so a test can measure what's drawn.
      return (...args) => ((target.styles[k] = args.length > 1 ? args : args.length ? args[0] : true), proxy);
    },
  });
  return proxy;
}

export const div = () => el();
// An icon keeps its path, so a test can say which one a row draws.
export const svg = (path) => {
  const e = el();
  e.path = path;
  return e;
};
// An image keeps its path, as an icon does.
export const image = (path) => {
  const e = el();
  e.path = path;
  return e;
};
// A lazy list draws every item here, so a test reads them all, each row keeping its key (rowKey). As in Herdr, its
// renderer runs during layout: a handler there, or cx.notify(), throws, and the list draws no rows at all (Herdr logs
// it), its error kept for the test.
export const uniform_list = (id, count, key, render) => {
  const e = el();
  e.id(id);
  const cx = { ...fakeCx(), notify() { throw new Error("cx.notify() is refused in a virtual list's item renderer"); } };
  inRows = true;
  try {
    const rows = render({ start: 0, end: count }, cx);
    rows.forEach((row, i) => (row.rowKey = key(i)));
    e.children(rows);
  } catch (err) {
    e.error = err;
  } finally {
    inRows = false;
  }
  return e;
};
export class View {}

export function textOf(node) {
  if (!node) return "";
  return [...node.texts, ...node.kids.map(textOf)].join(" ");
}

export function find(node, id) {
  if (!node) return null;
  if (node._id === id) return node;
  for (const k of node.kids) {
    const f = find(k, id);
    if (f) return f;
  }
  return null;
}

// A cx good enough for handlers and spawns: timers record, spawns run now and are awaited by settle().
export function fakeCx() {
  const pending = [];
  const cx = {
    notify() {},
    stop_propagation() {},
    write_to_clipboard(t) { cx.clipboard = t; },
    read_from_clipboard() { return cx.clipboard; },
    focus_handle: () => ({ focus() {} }),
    spawn(fn) { pending.push(Promise.resolve().then(() => fn(cx))); },
    timers: [],
    timer: { every(_ms, fn) { cx.timers.push(fn); }, after(_ms, fn) { pending.push(Promise.resolve().then(() => fn(cx))); } },
    // Each timer's next tick, as the app's would.
    tick() { for (const fn of cx.timers) fn(cx); },
    async settle() { while (pending.length) await pending.shift(); },
  };
  return cx;
}
