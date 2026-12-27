// The hub's pages in the user's browser: an issue's documents, served live from the hub, to a browser the user
// paired once by typing a code the mod shows. The code works once, for 10 minutes; pairing sets a cookie the hub
// knows by its hash (hub/browsers.json), so neither travels in a URL or sits in a process list. Run by Node on the
// hub, never loaded by the mod.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { HUB } from "../worker/folders.js";
import { show, openComments } from "../worker/issues.js";
import { hubLog } from "../worker/hub-log.js";
import { files, list } from "./docs.js";
import { waitingOn } from "./feature-plan-feedback.js";

const CODE_MS = 10 * 60 * 1000;
const COOKIE = "coord_browser";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const readJson = (file, or) => {
  try {
    return JSON.parse(readFileSync(join(HUB(), file), "utf8"));
  } catch {
    return or;
  }
};
const writeJson = (file, value) => {
  mkdirSync(HUB(), { recursive: true });
  writeFileSync(join(HUB(), file), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
};

// A new pairing code (the one before stops working): XXXX-XXXX, letters and digits that can't be misread.
export function newCode(now = Date.now()) {
  const ABC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const raw = [...randomBytes(8)].map((b) => ABC[b % ABC.length]).join("");
  const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  writeJson("pairing.json", { code_sha256: sha(code), until: now + CODE_MS });
  return { code, minutes: CODE_MS / 60000 };
}

// The code typed in the browser, used up: a new browser secret for its cookie, or null when it's wrong or old.
export function pair(typed, now = Date.now()) {
  const p = readJson("pairing.json", null);
  const code = String(typed ?? "").trim().toUpperCase();
  if (!p || now > p.until || !same(sha(code), p.code_sha256)) return null;
  writeJson("pairing.json", null);
  const secret = randomBytes(32).toString("hex");
  writeJson("browsers.json", [...readJson("browsers.json", []), { sha256: sha(secret), paired: new Date(now).toISOString() }]);
  return secret;
}

// Every paired browser forgotten: their cookies belong to an address the hub no longer has.
export const forgetBrowsers = () => writeJson("browsers.json", []);

// Whether a request's cookies hold a paired browser's secret.
export function paired(cookieHeader) {
  const secret = /(?:^|;\s*)coord_browser=([0-9a-f]{64})/.exec(cookieHeader ?? "")?.[1];
  return Boolean(secret) && readJson("browsers.json", []).some((b) => same(sha(secret), b.sha256));
}

export const cookie = (secret) => `${COOKIE}=${secret}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${400 * 24 * 3600}`;

const TYPES = { ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".woff2": "font/woff2" };

// A document's files are read by a key of its own, for one version, never by the cookie: its page runs sandboxed in
// an origin of its own, which sends no cookie. The key is an HMAC of a secret this server holds in memory alone, so
// a restart only means opening the page again.
const SECRET = randomBytes(32);
export const docKey = (slug, name, n) => createHmac("sha256", SECRET).update(`${slug}/${name}/${n}`).digest("hex");
const filesUrl = (slug, name, n) => `/doc-files/${docKey(slug, name, n)}/${encodeURIComponent(slug)}/${encodeURIComponent(name)}/v${n}/`;

// Every file served by key is sandboxed by its header, however it's opened (in the hub's page, or alone in a tab).
export const SANDBOX = "sandbox allow-scripts allow-popups allow-forms allow-downloads";

// A document's file for /doc-files/<key>/<slug>/<name>/v<n>/<path>: { file, type }, or null when the key isn't that
// version's or there's no such file. Never anything outside the version's folder.
export function docFile(path) {
  let m;
  try {
    m = /^\/doc-files\/([0-9a-f]{64})\/([^/]+)\/([^/]+)\/v(\d+)\/(.*)$/.exec(decodeURIComponent(path.split("?")[0]));
  } catch {
    return null;
  }
  if (!m) return null;
  const [, key, slug, name, n, file] = m;
  if (!same(key, docKey(slug, name, Number(n)))) return null;
  let v;
  try {
    v = files(slug, name, Number(n));
  } catch {
    return null;
  }
  const root = resolve(v.folder);
  const full = resolve(root, file || "index.html");
  if (full !== root && !full.startsWith(root + sep)) return null;
  if (!existsSync(full) || statSync(full).isDirectory()) return null;
  return { file: full, type: TYPES[extname(full).toLowerCase()] ?? "application/octet-stream" };
}

// What /docs/<slug>/<name>/[v<n>/] is to a paired browser: { redirect } to add the folder's slash, { html } the hub's
// page around that version (the newest without v<n>), or null when there's no such document or path. Nothing
// deeper: the cookie never serves a document's own files.
export function docPage(path) {
  let m;
  try {
    m = /^\/docs\/([^/]+)\/([^/]+)(\/(?:v(\d+)\/)?)?$/.exec(decodeURIComponent(path.split("?")[0]));
  } catch {
    return null;
  }
  if (!m) return null;
  const [, slug, name, rest, version] = m;
  if (rest === undefined) return { redirect: `/docs/${encodeURIComponent(slug)}/${encodeURIComponent(name)}/` };
  let doc, issue;
  try {
    issue = show(slug);
    doc = list(slug).find((d) => d.name === name);
  } catch {
    return null;
  }
  const newest = doc?.versions.at(-1);
  const shown = version ? doc?.versions.find((v) => v.n === Number(version)) : newest;
  if (!shown) return null;
  const plan = (issue.plans ?? []).find((p) => p.doc && p.target === name);
  const base = `/docs/${encodeURIComponent(slug)}/${encodeURIComponent(name)}/`;
  // A document that isn't a plan, beside the user's Approve on a Wait, only takes Request changes here.
  const asked = plan || waitingOn(hubLog().state(), issue.id, name).length > 0;
  const bar = asked && { plan: plan?.name ?? doc.title ?? name, version: shown.n, at: shown.at, newest: newest.n, approved: plan?.approved ?? null, approve: plan ? `${base}approve` : null, changes: `${base}feedback`, newer: base, reports: Boolean(plan) && reports(slug, name, shown.n), now: plan && shown.plan ? `${base}now` : null };
  return { html: shell({ title: doc.title ?? name, frame: filesUrl(slug, name, shown.n), bar, key: `${issue.id}/${name}` }) };
}

// Where a plan on the hub's own page stands, as its open page follows it (/docs/<slug>/<name>/now): its newest version,
// when it was published and where its files are, its approval, and the user's comments still open on it, with a `tag`
// that's another whenever any of that is. null for any other document.
export function planNow(path) {
  let slug, name;
  try {
    [, slug, name] = /^\/docs\/([^/]+)\/([^/]+)\/now$/.exec(decodeURIComponent(path.split("?")[0]));
    const issue = show(slug);
    const newest = list(slug).find((d) => d.name === name).versions.at(-1);
    const plan = (issue.plans ?? []).find((p) => p.doc && p.target === name);
    if (!plan || !newest.plan) return null;
    const comments = openComments(issue, name).map((c) => ({ id: c.at, part: c.doc.part ?? null, quote: c.doc.quote ?? null, version: c.doc.version, text: c.text }));
    const now = { version: newest.n, at: newest.at, files: filesUrl(slug, name, newest.n), approved: plan.approved ?? null, comments };
    return { ...now, tag: sha(JSON.stringify(now)) };
  } catch {
    return null;
  }
}

// Whether a version's page tells the page around it once it rendered (the plan skill's page does), so its Approve
// waits for that; a page that doesn't can't say, and is approved as it is.
function reports(slug, name, n) {
  try {
    return readFileSync(join(files(slug, name, n).folder, "index.html"), "utf8").includes('"coord-plan-page"');
  } catch {
    return false;
  }
}

// The document an approve or feedback route names (/docs/<slug>/<name>/approve or /feedback): { slug, name, plan } (its
// plan's document), or null: one to approve is a plan, one to request changes on also what a slot's Wait puts before
// the user.
export function planOf(path) {
  let m;
  try {
    m = /^\/docs\/([^/]+)\/([^/]+)\/(approve|feedback)$/.exec(decodeURIComponent(path.split("?")[0]));
  } catch {
    return null;
  }
  if (!m) return null;
  const [, slug, name, asks] = m;
  try {
    const issue = show(slug);
    const known = (issue.plans ?? []).some((p) => p.doc && p.target === name) || (asks === "feedback" && waitingOn(hubLog().state(), issue.id, name).length > 0);
    return known ? { slug, name, plan: name } : null;
  } catch {
    return null;
  }
}

// The issue a plan's route names: { id, repo }.
export function issueOfPlan(slug) {
  const id = show(slug).id;
  return { id, repo: id.split("#")[0] };
}

// Where a document's versions stand now, for an approve that was refused: { newest, approved }.
export function standing(slug, name) {
  const plan = (show(slug).plans ?? []).find((p) => p.doc && p.target === name);
  return { newest: list(slug).find((d) => d.name === name)?.versions.at(-1)?.n ?? null, approved: plan?.approved ?? null };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// The page a browser not yet paired gets: where the code comes from, a box to type it, and a link asking again.
export const pairPage = (back, wrong = false) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pair this browser</title>
<style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;background:#16181d;color:#e6e6e6;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:360px;padding:16px}h1{font-size:20px}input{font:18px ui-monospace,monospace;letter-spacing:2px;padding:8px;width:100%;box-sizing:border-box;background:#22252c;color:inherit;border:1px solid #3a3f4a;border-radius:6px}
button{margin-top:12px;font:inherit;padding:8px 14px;border-radius:6px;border:0;background:#4c8dff;color:#fff}.wrong{color:#ff7a7a}a{color:#8ab4ff}</style></head>
<body><main><h1>Pair this browser</h1><p>Coordinator in Herdr shows a notification offering a code: click it, then paste the code here.</p>
${wrong ? '<p class="wrong">That code is wrong or more than 10 minutes old.</p>' : ""}
<form method="post" action="/pair"><input name="code" autocomplete="off" autofocus placeholder="XXXX-XXXX"><input type="hidden" name="back" value="${esc(back)}"><button>Pair</button></form>
<p>No notification? <a href="${esc(back)}">Ask again</a>.</p></main></body></html>`;

// The hub's page around a document: the document in a sandboxed frame (its files read by key, docFile), and above
// it, for a plan, its Approve bar, out of the document's reach. bar: null for a document nothing asks the user about, else
// { plan (its name), version and at (the version on screen and when it was published), newest (its number),
// approved ({ version, session? } or null), approve (the URL to POST, null for one approved in its slot's Slot view alone), changes (the URL to POST a request for changes to,
// the user's words about the version on screen, told to the slot waiting on it), newer (the newest's page), reports (whether the document
// says once it rendered: Approve is held back until it does, and a failure it reports is shown instead), now (the URL
// saying where a plan on the hub's own page stands, else null) }.
// A plan on the hub's own page takes comments on its parts: its frame says each one, this page sends it at once, and
// follows the plan (`now`) as long as it waits, giving the frame each new version to draw in place and the comments
// still open. What the user is writing, there or about the whole, is kept in this browser's storage by the document
// (the sandboxed frame has none), so a reload keeps it. Approve waits while they're writing and while a comment is open.
// Once the hub
// approved it the page closes its tab, which a browser allows only for a tab with nothing before it in its history (as
// Coordinator opens one); a tab it keeps says it can be closed. `key` names the document: a page opened on it tells
// the browser's other pages on it, which close their tabs, so opening a document again leaves one tab, the newest
// (macOS's open always makes a new one); a page whose tab the browser keeps says where it went instead.
export function shell({ title, frame, bar, key = null }) {
  const state = !bar ? null : bar.approved ? "approved" : bar.version < bar.newest ? "replaced" : "waiting";
  const strip = !bar ? "" : `<header id="bar" data-state="${state}" data-load="${bar.reports ? "loading" : "rendered"}">
<span class="name">${esc(bar.plan)}</span>
${state === "waiting" ? `${bar.approve ? `<span class="waiting">Waits for your approval.</span><span class="loading">Loading the plan…</span><button class="waiting" id="approve">Approve version ${bar.version}</button>` : `<span class="waiting">Waits for you in its slot's Slot view.</span>`}<button class="waiting quiet" id="changes">Request changes</button><span id="hold"></span><span class="waiting" id="told"></span>
<div class="ask"><textarea id="said" rows="4" placeholder="What should change in version ${bar.version}?"></textarea><div><button id="send">Send</button><button class="quiet" id="cancel">Cancel</button></div></div>` : ""}
<span class="approved badge">Approved${bar.approved?.session ? " in the session" : ""} · version <b id="approved-v">${bar.approved?.version ?? bar.version}</b></span>
<span class="replaced">A newer version, <b id="newest">${bar.newest}</b>, has replaced the one on screen.</span><a class="replaced" href="${esc(bar.newer)}">Open the newest</a>
<span class="kept">You can close this tab.</span>
<span class="failed" id="failed"></span>
</header>
${state !== "waiting" ? "" : `<script>
const [bar, btn, said, send, told, failed] = ["bar", "approve", "said", "send", "told", "failed"].map((id) => document.getElementById(id));
const NOW = ${JSON.stringify(bar.now ?? null)}, KEPT = "coord-comments:" + ${JSON.stringify(key ?? "").replace(/</g, "\\u003c")};
let shown = { version: ${bar.version}, at: ${JSON.stringify(bar.at)} }, open = 0, following = false;
let kept = JSON.parse(localStorage.getItem(KEPT)) ?? { whole: "", notes: [] };
const frame = () => document.querySelector("iframe").contentWindow;
const tellPlan = (what) => frame().postMessage(what, "*");
const post = async (body) => {
  const r = await fetch(${JSON.stringify(bar.changes)}, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...shown, ...body }) }).catch(() => null);
  return { ok: Boolean(r?.ok), status: r?.status, a: (r && await r.json().catch(() => null)) ?? { error: "The hub didn't answer. Try again." } };
};
function keep(change) {
  kept = { ...kept, ...change };
  if (kept.whole || kept.notes.length) localStorage.setItem(KEPT, JSON.stringify(kept));
  else localStorage.removeItem(KEPT);
  draw();
}
function draw() {
  const writing = Boolean(kept.whole.trim()) || kept.notes.length > 0;
  bar.toggleAttribute("data-held", writing || open > 0);
  document.getElementById("hold").textContent = writing ? "Send or cancel what you're writing to approve." : open === 1 ? "The agent has your comment. Approve once it's handled or removed." : "The agent has your " + open + " comments. Approve once they're handled or removed.";
  if (btn) btn.disabled = writing || open > 0;
}
function approved(version) {
  document.getElementById("approved-v").textContent = version;
  bar.dataset.state = "approved";
  keep({ whole: "", notes: [] });
  tellPlan({ "coord-plan": null });
}
// Follows the plan from when its frame is ready, one request at a time, each answered once something changed.
async function follow() {
  for (let seen = "", first = true; bar.dataset.state === "waiting"; ) {
    const r = await fetch(NOW + "?seen=" + seen).catch(() => null);
    const now = r?.ok ? await r.json().catch(() => null) : null;
    if (r?.status === 401 || r?.status === 404) return;
    if (!now) { await new Promise((d) => setTimeout(d, 5000)); continue; }
    if (now.tag === seen || bar.dataset.state !== "waiting") continue;
    seen = now.tag;
    if (now.approved) return approved(now.approved.version ?? now.version);
    open = now.comments.length;
    if (now.version !== shown.version) {
      bar.dataset.load = "loading";
      failed.textContent = "";
      told.textContent = "Updated to version " + now.version + ".";
      btn.textContent = "Approve version " + now.version;
      said.placeholder = "What should change in version " + now.version + "?";
      history.replaceState(null, "", ${JSON.stringify(bar.newer)});
    }
    shown = { version: now.version, at: now.at };
    tellPlan({ "coord-plan": { version: now.version, files: now.files, comments: now.comments, ...(first ? { notes: kept.notes } : {}) } });
    first = false;
    draw();
  }
}
addEventListener("message", async (e) => {
  if (e.source !== frame()) return;
  const word = e.data?.["coord-plan-page"], notes = e.data?.["coord-plan-notes"], comment = e.data?.["coord-plan-comment"];
  if (NOW && Array.isArray(notes)) return keep({ notes });
  if (NOW && comment) {
    const { flight, version, ...c } = comment;
    const { ok, a } = await post({ ...c, version });
    return tellPlan({ "coord-plan-answer": ok ? { flight, id: a.comment } : { flight, error: a.error } });
  }
  if (NOW && word === "rendered" && e.data.comments && !following) { following = true; follow(); }
  if (bar.dataset.load !== "loading" || !word) return;
  if (word === "failed") document.getElementById("failed").textContent = String(e.data.error || "The plan didn't load").replace(/\.?$/, ".") + " It can't be approved until it loads.";
  bar.dataset.load = word === "rendered" ? "rendered" : "failed";
});
said.value = kept.whole;
if (kept.whole) bar.dataset.ask = "";
said.oninput = () => keep({ whole: said.value });
document.getElementById("changes").onclick = () => { bar.dataset.ask = ""; told.textContent = ""; said.focus(); };
document.getElementById("cancel").onclick = () => { delete bar.dataset.ask; said.value = ""; keep({ whole: "" }); };
send.onclick = async () => {
  const text = said.value.trim();
  if (!text) { document.getElementById("failed").textContent = "Say what to change."; return; }
  send.disabled = true; send.textContent = "Sending…"; document.getElementById("failed").textContent = "";
  said.readOnly = true;
  const { ok, status, a } = await post({ text });
  said.readOnly = send.disabled = false; send.textContent = "Send";
  if (ok) { said.value = ""; keep({ whole: "" }); delete bar.dataset.ask; told.textContent = "Sent to " + a.slots.join(", ") + "."; return; }
  if (!following && status === 409 && a.newest) { document.getElementById("newest").textContent = a.newest; delete bar.dataset.ask; bar.dataset.state = "replaced"; return; }
  failed.textContent = a.error;
};
if (btn) btn.onclick = async () => {
  btn.disabled = true; btn.textContent = "Approving…"; document.getElementById("failed").textContent = "";
  const r = await fetch(${JSON.stringify(bar.approve)}, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(shown) }).catch(() => null);
  const a = r && await r.json().catch(() => null);
  if (r?.ok || (r?.status === 409 && a?.approved)) { approved((a.approved ?? a).version ?? shown.version); close(); bar.dataset.kept = ""; return; }
  if (!following && r?.status === 409 && a?.newest) { document.getElementById("newest").textContent = a.newest; bar.dataset.state = "replaced"; return; }
  document.getElementById("failed").textContent = a?.error ?? "The hub didn't answer. Try again.";
  btn.textContent = "Approve version " + shown.version; draw();
};
draw();
</script>`}`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>html,body{margin:0;height:100%;background:#16181d;color:#e6e6e6;font:14px/1.4 -apple-system,system-ui,sans-serif}
body{display:flex;flex-direction:column}iframe{flex:1;border:0;width:100%;background:#fff}
header{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:8px 16px;background:#1d2026;border-bottom:1px solid #2c3038}
header .name{font-weight:600}header>*{display:none}header .name,header .failed{display:inline}
header[data-state=waiting] .waiting,header[data-state=approved] .approved,header[data-state=replaced] .replaced{display:inline-block}
header[data-state=waiting][data-load=loading] .loading{display:inline-block}header[data-kept] .kept{display:inline}header[data-state=waiting][data-held] #approve~#hold{display:inline-block}header[data-held] span.waiting:not(#told){display:none!important}header[data-held] #approve{background:#2c3038;color:#e6e6e6}#hold{color:#a5abb5}header[data-load=loading] #approve,header[data-load=failed] #approve{display:none}
button{font:inherit;padding:5px 12px;border-radius:6px;border:0;background:#4c8dff;color:#fff;cursor:pointer}button:disabled{opacity:.6;cursor:default}
button.quiet{background:#2c3038;color:#e6e6e6}header .ask{flex-basis:100%;flex-direction:column;gap:8px}header[data-state=waiting][data-ask] .ask{display:flex}header .ask div{display:flex;gap:8px}
textarea{font:inherit;width:100%;box-sizing:border-box;padding:8px;background:#22252c;color:inherit;border:1px solid #3a3f4a;border-radius:6px;resize:vertical}#told{color:#7ed69a}
#moved{display:none;margin:0;padding:8px 16px;background:#3a2f1a;color:#e0b45c}body[data-moved] #moved{display:block}
a{color:#7aa7ff}.badge{padding:2px 8px;border-radius:10px;background:#1f3a2a;color:#7ed69a;font-size:12px}span.replaced{color:#e0b45c}.failed{color:#ff7a7a}</style></head>
<body>${!key ? "" : `<p id="moved">This document is open in a newer tab. You can close this one.</p><script>
{ const ch = new BroadcastChannel("coord-doc"), me = ${JSON.stringify(key).replace(/</g, "\\u003c")};
  ch.onmessage = (e) => { if (e.data === me) { close(); document.body.dataset.moved = ""; } };
  ch.postMessage(me); }
</script>`}${strip}<iframe src="${esc(frame)}" sandbox="${SANDBOX.replace(/^sandbox /, "")}" title="${esc(title)}"></iframe></body></html>`;
}
