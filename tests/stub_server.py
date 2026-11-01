"""A stand-in web server for test_web: it holds the bus lock, answers bus ops on a port of its own, serves a page port,
publishes server.json, and on SIGTERM removes it and exits 0, as `web serve` does.
Run as: stub_server.py PAGE_PORT BUS_DIR"""
import fcntl
import json
import os
import signal
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

page_port, bus_dir = int(sys.argv[1]), Path(sys.argv[2])
bus_dir.mkdir(parents=True, exist_ok=True)
lock = (bus_dir / "lock").open("w")
fcntl.flock(lock, fcntl.LOCK_EX)


class Bus(BaseHTTPRequestHandler):
    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        body = b'{"result": 1}'
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


bus_server = HTTPServer(("127.0.0.1", 0), Bus)
threading.Thread(target=bus_server.serve_forever, daemon=True).start()
page = HTTPServer(("127.0.0.1", page_port), BaseHTTPRequestHandler)
(bus_dir / "server.json").write_text(json.dumps({"pid": os.getpid(), "port": bus_server.server_address[1]}))


def stop(signum, frame):
    (bus_dir / "server.json").unlink(missing_ok=True)
    os._exit(0)


signal.signal(signal.SIGTERM, stop)
page.serve_forever()
