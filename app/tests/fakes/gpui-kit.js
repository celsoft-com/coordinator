// A fake of gpui-kit: every element takes any style call and keeps its children, so a test can read the
// text a view draws (textOf) and press what it can click (press).
export function el() {
  const node = { texts: [], kids: [], handlers: {}, _id: null, truncated: false };
  const proxy = new Proxy(node, {
    get(target, k) {
      if (k in target) return target[k];
      if (k === "child") return (c) => (c == null ? proxy : (typeof c === "object" ? target.kids.push(c) : target.texts.push(String(c)), proxy));
      if (k === "children") return (list) => {
        if (!Array.isArray(list)) throw new Error("children() takes an array");
        for (const c of list) if (c != null) target.kids.push(c);
        return proxy;
      };
      if (k === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
      if (k === "id") return (v) => ((target._id = v), proxy);
      if (k === "text_color") return (v) => ((target.color = v), proxy);
      if (k === "tooltip") return (v) => ((target.tooltip = v), proxy);
      if (k === "opacity") return (v) => ((target.opacity = v), proxy);
      if (k === "truncate") return () => ((target.truncated = true), proxy);
      if (k === "on_click" || k === "on_hover" || k === "on_key_down" || k === "on_mouse_move" || k === "on_window_mouse_move") return (fn) => ((target.handlers[k] = fn), proxy);
      // A press or release of one button, kept by it: handlers.on_mouse_down_left, handlers.on_window_mouse_up_left...
      if (k === "on_mouse_down" || k === "on_mouse_up" || k === "on_window_mouse_up") return (button, fn) => ((target.handlers[`${k}_${button}`] = fn), proxy);
      return () => proxy;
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
// A lazy list draws every item here, so a test reads them all.
export const uniform_list = (id, count, _key, render) => {
  const e = el();
  e.id(id);
  e.children(render({ start: 0, end: count }, fakeCx()));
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
