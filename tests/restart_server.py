"""A real web server for test_restart_repeat: `web.serve` on a sandbox bus and spare ports, without jobs, the waker, or Herdr.
Run as: restart_server.py PAGE_PORT BUS_PORT WEB_DIR HANDOFF_SOCK coord web (the last two words let web.holder find it)."""
import sys
from pathlib import Path

from coordinator import bus, handoff, jobs, status, wake, web

page, bus_port, web_dir, sock = int(sys.argv[1]), int(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4])
bus.PORT, web.PORT, web.WEB = bus_port, page, web_dir
handoff.where = lambda: sock
jobs.start = lambda: None
wake.loop = lambda: None
status.loop = lambda: None
web.serve(page, local=True)
