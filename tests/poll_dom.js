// Runs the page's poll script against a small fake DOM: node poll_dom.js <script.js> <states.json>.
// states.json is {"before": <state>, "after": <state>, "typed": [<block id>, ...], "focused": {"block": <id>, "tag": "a"}};
// prints the block ids left in each section.
const fs = require("fs");
const [script, statesFile] = process.argv.slice(2);
const { before, after, typed = [], focused = null } = JSON.parse(fs.readFileSync(statesFile, "utf8"));

class El {
  constructor(tag, id = "") {
    Object.assign(this, { tagName: tag, id, children: [], parentNode: null, dataset: {}, className: "", html: "", typed: false });
    this.classList = { toggle() {}, remove() {}, contains: () => false };
  }
  get innerHTML() { return this.html; }
  set innerHTML(h) { this.html = h; this.typed = false; }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() { const c = this.parentNode ? this.parentNode.children : []; return c[c.indexOf(this) + 1] || null; }
  get isConnected() { let e = this; while (e.parentNode) e = e.parentNode; return e === root; }
  insertBefore(el, ref) {
    if (el.parentNode) el.parentNode.removeChild(el);
    const i = ref ? this.children.indexOf(ref) : this.children.length;
    this.children.splice(i, 0, el); el.parentNode = this;
  }
  removeChild(el) { this.children.splice(this.children.indexOf(el), 1); el.parentNode = null; }
  matches(sel) { return sel.split(",").includes(this.tagName); }
  contains(o) { for (let e = o; e; e = e.parentNode) if (e === this) return true; return false; }
  getBoundingClientRect() { return { top: 0, bottom: 1 }; }
  querySelectorAll(sel) {
    if (sel !== "textarea,input") return [];
    // Inputs as the browser would see them: an attribute value is also the default, and only a typed textarea differs.
    const found = [...this.html.matchAll(/<input\b([^>]*)>/g)].map((m) => {
      const type = (m[1].match(/type="([^"]*)"/) || [])[1] || "text";
      const value = (m[1].match(/value="([^"]*)"/) || [])[1] || "";
      return { type, value, defaultValue: value };
    });
    for (const _ of this.html.matchAll(/<textarea\b/g)) found.push({ type: "textarea", value: this.typed ? "typed" : "", defaultValue: "" });
    return found;
  }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
}

const root = new El("html");
const body = new El("body");
root.insertBefore(body, null);
body.dataset.version = before.version;
for (const s of before.sections) {
  const sec = new El("section", "s-" + s.id);
  body.insertBefore(sec, null);
  for (const b of s.blocks) {
    const el = new El("div", "b-" + b.id);
    el.className = "block"; el.innerHTML = b.html; el.dataset.hash = b.hash; el.typed = typed.includes(b.id);
    sec.insertBefore(el, null);
  }
}

// What the browser leaves focused: a tapped link keeps focus as surely as a field Sean is typing in.
let active = body;
if (focused) {
  const inner = new El(focused.tag);
  root.all().find((e) => e.id === "b-" + focused.block).insertBefore(inner, null);
  active = inner;
}

let poll;
Object.assign(globalThis, {
  document: {
    body, activeElement: active,
    getElementById: (id) => root.all().find((e) => e.id === id) || null,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === ".block" ? root.all().filter((e) => e.className === "block") : []),
    createElement: (tag) => new El(tag),
    addEventListener() {}, hidden: false,
  },
  window: { addEventListener() {}, scrollBy() {} },
  location: { hash: "" },
  scrollTo() {},
  setInterval: (fn) => { poll = fn; },
  fetch: () => Promise.resolve({ ok: true, json: () => after }),
});

eval(fs.readFileSync(script, "utf8"));
poll();
setTimeout(() => {
  const left = {};
  for (const sec of body.children) left[sec.id.slice(2)] = sec.children.map((c) => c.id.slice(2));
  console.log(JSON.stringify(left));
}, 0);
