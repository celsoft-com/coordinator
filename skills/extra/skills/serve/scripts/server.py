#!/usr/bin/env python3
"""Static file server with live reload, an idle timeout, and a request log.

Only files matching an explicit allowlist of glob patterns are served, listed,
or watched. Patterns are relative to the served root and are re-evaluated per
request, so a file created later that matches an existing pattern is served
without a restart.

Run by the `serve` wrapper, never directly. Binds, then writes its state file so
the wrapper can report the port it actually got.
"""

import argparse
import atexit
import errno
import glob
import html
import json
import os
import signal
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

MAX_MATCHES = 20000
POLL_HOLD = 25.0

state = {}
last_request = time.monotonic()
_token = ("", 0.0)
_token_lock = threading.Lock()

RELOAD_JS = """
<script>(function(){var v=null;function poll(){fetch('/__reload'+(v?'?v='+encodeURIComponent(v):''),{cache:'no-store'})
.then(function(r){return r.json()}).then(function(d){if(v===null){v=d.v;return poll()}
if(d.v!==v){location.reload();return}poll()}).catch(function(){setTimeout(poll,1500)})}poll()})();</script>
"""


class Allowlist:
    """The set of files this server will serve, from stdlib glob patterns.

    Expanding the patterns (rather than matching a request path against them)
    means `**`, `*`, `?` and character classes behave exactly as glob does, with
    no pattern semantics reimplemented here. The expansion is cached briefly so
    a burst of requests for one page costs one filesystem scan, and refreshes
    often enough that a newly created matching file appears on its own.
    """

    TTL = 1.0

    def __init__(self, root, patterns):
        self.root = root
        self.real_root = os.path.realpath(root)
        self.patterns = patterns
        self._files = frozenset()
        self._stamp = 0.0
        self._lock = threading.Lock()

    def _expand(self):
        found = set()
        for pattern in self.patterns:
            target = os.path.join(glob.escape(self.root), pattern)
            for hit in glob.iglob(target, recursive=True):
                if not os.path.isfile(hit):
                    continue
                # Patterns are relative to the root, so a match that resolves
                # outside it (via a symlink) is not what was asked for.
                real = os.path.realpath(hit)
                if not real.startswith(self.real_root + os.sep):
                    continue
                found.add(os.path.relpath(hit, self.root))
                if len(found) >= MAX_MATCHES:
                    return found
        return found

    def files(self):
        now = time.monotonic()
        with self._lock:
            if self._files is not None and now - self._stamp < self.TTL:
                return self._files
        expanded = frozenset(self._expand())
        with self._lock:
            self._files = expanded
            self._stamp = now
        return expanded

    def allows(self, rel):
        return rel in self.files()

    def under(self, rel):
        """Relative paths allowed beneath a directory, for listings."""
        prefix = "" if rel in (".", "") else rel.rstrip("/") + "/"
        return sorted(f for f in self.files() if f.startswith(prefix))


def snapshot(allowlist):
    latest = 0.0
    count = 0
    for rel in allowlist.files():
        try:
            mtime = os.stat(os.path.join(allowlist.root, rel)).st_mtime
        except OSError:
            continue
        latest = max(latest, mtime)
        count += 1
    return "%.3f:%d" % (latest, count)


def token(allowlist):
    global _token
    with _token_lock:
        value, stamp = _token
        now = time.monotonic()
        if not value or now - stamp > 0.3:
            value = snapshot(allowlist)
            _token = (value, now)
        return value


def inject(body):
    lower = body.lower()
    idx = lower.rfind(b"</body>")
    if idx == -1:
        return body + RELOAD_JS.encode()
    return body[:idx] + RELOAD_JS.encode() + body[idx:]


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, root=None, reload_enabled=True, log_path=None,
                 allowlist=None, **kwargs):
        self.root = root
        self.reload_enabled = reload_enabled
        self.log_path = log_path
        self.allowlist = allowlist
        super().__init__(*args, directory=root, **kwargs)

    def log_message(self, fmt, *args):
        line = "%s %s\n" % (time.strftime("%H:%M:%S"), fmt % args)
        try:
            with open(self.log_path, "a") as fh:
                fh.write(line)
        except OSError:
            pass

    def log_request(self, code="-", size="-"):
        if urlparse(self.path).path == "/__reload":
            return
        super().log_request(code, size)

    def rel_for(self, url_path):
        """Requested URL path as a root-relative path, or None if it escapes."""
        clean = unquote(urlparse(url_path).path)
        joined = os.path.normpath(os.path.join(self.root, clean.lstrip("/")))
        try:
            rel = os.path.relpath(joined, self.root)
        except ValueError:
            return None
        if rel == ".." or rel.startswith(".." + os.sep):
            return None
        return rel

    def do_GET(self):
        global last_request
        last_request = time.monotonic()
        if urlparse(self.path).path == "/__reload":
            return self.serve_reload()

        rel = self.rel_for(self.path)
        if rel is None:
            return self.send_error(404, "Not Found")

        if self.allowlist.allows(rel):
            target = os.path.join(self.root, rel)
            if self.reload_enabled and rel.endswith((".html", ".htm")):
                return self.serve_html(target)
            return self.serve_file(target)

        # A directory-ish request: fall back to its index, else list what is
        # allowed beneath it.
        for index in ("index.html", "index.htm"):
            candidate = index if rel in (".", "") else rel.rstrip("/") + "/" + index
            if self.allowlist.allows(candidate):
                return self.serve_html(os.path.join(self.root, candidate))
        under = self.allowlist.under(rel)
        if under:
            return self.list_allowed(rel, under)

        self.log_message('BLOCKED "%s" (no allow pattern matches)', self.path)
        return self.send_error(404, "Not Found")

    def do_HEAD(self):
        global last_request
        last_request = time.monotonic()
        rel = self.rel_for(self.path)
        if rel is None or not self.allowlist.allows(rel):
            return self.send_error(404, "Not Found")
        return super().do_HEAD()

    def send_body(self, body, ctype):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def serve_file(self, target):
        ctype = self.guess_type(target)
        try:
            with open(target, "rb") as fh:
                body = fh.read()
        except OSError:
            return self.send_error(404, "Not Found")
        self.send_body(body, ctype)

    def serve_html(self, target):
        try:
            with open(target, "rb") as fh:
                body = fh.read()
        except OSError:
            return self.send_error(404, "Not Found")
        if self.reload_enabled:
            body = inject(body)
        self.send_body(body, "text/html; charset=utf-8")

    def list_allowed(self, rel, under):
        shown = html.escape(urlparse(self.path).path, quote=False)
        base = "" if rel in (".", "") else rel.rstrip("/") + "/"
        rows = []
        for item in under:
            label = html.escape(item[len(base):], quote=True)
            rows.append('<li><a href="%s">%s</a></li>' % (label, label))
        body = (
            "<!doctype html><meta charset=utf-8><title>%s</title>"
            "<h1>%s</h1><ul>%s</ul>" % (shown, shown, "".join(rows))
        )
        if self.reload_enabled:
            body += RELOAD_JS
        self.send_body(body.encode(), "text/html; charset=utf-8")

    def serve_reload(self):
        have = (parse_qs(urlparse(self.path).query).get("v") or [""])[0]
        deadline = time.monotonic() + POLL_HOLD
        current = token(self.allowlist)
        while current == have and time.monotonic() < deadline:
            time.sleep(0.4)
            current = token(self.allowlist)
        self.send_body(json.dumps({"v": current}).encode(), "application/json")


def bind(host, span):
    first = 8000
    last = first + span
    for port in range(first, last + 1):
        try:
            server = ThreadingHTTPServer((host, port), lambda *a, **k: None)
        except OSError as exc:
            if exc.errno in (errno.EADDRINUSE, errno.EACCES):
                continue
            raise
        server.server_close()
        return port
    raise SystemExit("FAIL: no free port in %d-%d" % (first, last))


def watchdog(idle_seconds, server):
    while True:
        time.sleep(5)
        if time.monotonic() - last_request > idle_seconds:
            server.shutdown()
            return


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", required=True)
    ap.add_argument("--state", required=True)
    ap.add_argument("--log", required=True)
    ap.add_argument("--entry", default="/")
    ap.add_argument("--allow", action="append", default=[])
    ap.add_argument("--idle", type=float, default=30.0)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--label", default="")
    ap.add_argument("--no-reload", action="store_true")
    args = ap.parse_args()

    root = os.path.abspath(args.root)
    patterns = args.allow or ["**"]
    allowlist = Allowlist(root, patterns)
    port = bind(args.host, 99)
    handler = partial(
        Handler, root=root, reload_enabled=not args.no_reload, log_path=args.log,
        allowlist=allowlist,
    )
    server = ThreadingHTTPServer((args.host, port), handler)
    server.daemon_threads = True

    host_label = args.label or args.host
    state.update(
        id=os.path.basename(args.state).removesuffix(".json"),
        pid=os.getpid(),
        port=port,
        root=root,
        entry=args.entry,
        url="http://%s:%d%s" % (host_label, port, args.entry),
        log=args.log,
        reload=not args.no_reload,
        allow=patterns,
        matched=len(allowlist.files()),
        idle_minutes=args.idle,
        started=time.strftime("%Y-%m-%d %H:%M:%S"),
    )
    with open(args.state, "w") as fh:
        json.dump(state, fh)

    def cleanup(*_):
        try:
            os.unlink(args.state)
        except OSError:
            pass
        os._exit(0)

    atexit.register(lambda: cleanup())
    signal.signal(signal.SIGTERM, cleanup)
    signal.signal(signal.SIGINT, cleanup)

    if args.idle > 0:
        threading.Thread(
            target=watchdog, args=(args.idle * 60.0, server), daemon=True
        ).start()

    try:
        server.serve_forever()
    finally:
        cleanup()


if __name__ == "__main__":
    sys.exit(main())
