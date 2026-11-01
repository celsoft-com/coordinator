"""A real web server for test_restart_repeat: `web.serve` on a sandbox bus and spare ports, without jobs, the waker, or Herdr.
Run as: restart_server.py PAGE_PORT BUS_PORT WEB_DIR HANDOFF_SOCK; the server finds it by the server.json it publishes."""
import sys
from pathlib import Path

from coordinator import bus, handoff, jobs, server, status, wake, web

page, bus_port, web_dir, sock = int(sys.argv[1]), int(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4])
bus.PORT, web.PORT, web.WEB = bus_port, page, web_dir
server.WEB, server.START_LOCK, server.PLACE = web_dir, web_dir / "start.lock", web_dir / "place.json"
handoff.where = lambda: sock
jobs.start = lambda: None
wake.loop = lambda: None
status.loop = lambda: None
web.serve(page, local=True)
