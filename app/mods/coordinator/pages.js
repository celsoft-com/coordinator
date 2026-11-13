// The hub's pages in the user's browser: an issue's documents, served live from the hub, to a browser the user
// paired once by typing a code the mod shows. The code works once, for 10 minutes; pairing sets a cookie the hub
// knows by its hash (hub/browsers.json), so neither travels in a URL or sits in a process list. Run by Node on the
// hub, never loaded by the mod.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { HUB } from "./issues.js";
import { files } from "./docs.js";

const CODE_MS = 10 * 60 * 1000;
const COOKIE = "coord_browser";
const sha = (text) => createHash("sha256").update(text).digest("hex");
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const readJson = (file, or) => {
  try {
    return JSON.parse(readFileSync(join(HUB, file), "utf8"));
  } catch {
    return or;
  }
};
const writeJson = (file, value) => {
  mkdirSync(HUB, { recursive: true });
  writeFileSync(join(HUB, file), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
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

// Whether any browser has been paired with the hub.
export const anyPaired = () => readJson("browsers.json", []).length > 0;

// Whether a request's cookies hold a paired browser's secret.
export function paired(cookieHeader) {
  const secret = /(?:^|;\s*)coord_browser=([0-9a-f]{64})/.exec(cookieHeader ?? "")?.[1];
  return Boolean(secret) && readJson("browsers.json", []).some((b) => same(sha(secret), b.sha256));
}

export const cookie = (secret) => `${COOKIE}=${secret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${400 * 24 * 3600}`;

const TYPES = { ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".woff2": "font/woff2" };

// A document's file for /docs/<slug>/<name>/[v<n>/]<path>: { redirect } to add the folder's slash, { file, type },
// or null when there's no such file. Never anything outside the version's folder.
export function docFile(path) {
  const m = /^\/docs\/([^/]+)\/([^/]+)(\/(?:v(\d+)\/)?(.*))?$/.exec(decodeURIComponent(path.split("?")[0]));
  if (!m) return null;
  const [, slug, name, rest, version, file] = m;
  if (rest === undefined) return { redirect: `/docs/${slug}/${name}/` };
  let v;
  try {
    v = files(slug, name, version ? Number(version) : undefined);
  } catch {
    return null;
  }
  const root = resolve(v.folder);
  const full = resolve(root, file || "index.html");
  if (full !== root && !full.startsWith(root + sep)) return null;
  if (!existsSync(full) || statSync(full).isDirectory()) return null;
  return { file: full, type: TYPES[extname(full).toLowerCase()] ?? "application/octet-stream" };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// The page a browser not yet paired gets: where to find the code, and a box to type it.
export const pairPage = (back, wrong = false) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pair this browser</title>
<style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;background:#16181d;color:#e6e6e6;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:360px;padding:16px}h1{font-size:20px}input{font:18px ui-monospace,monospace;letter-spacing:2px;padding:8px;width:100%;box-sizing:border-box;background:#22252c;color:inherit;border:1px solid #3a3f4a;border-radius:6px}
button{margin-top:12px;font:inherit;padding:8px 14px;border-radius:6px;border:0;background:#4c8dff;color:#fff}.wrong{color:#ff7a7a}</style></head>
<body><main><h1>Pair this browser</h1><p>In Coordinator, open Settings, Hub, and press Pair a browser for a code.</p>
${wrong ? '<p class="wrong">That code is wrong or more than 10 minutes old.</p>' : ""}
<form method="post" action="/pair"><input name="code" autocomplete="off" autofocus placeholder="XXXX-XXXX"><input type="hidden" name="back" value="${esc(back)}"><button>Pair</button></form></main></body></html>`;
