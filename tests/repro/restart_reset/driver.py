"""Reproduce a real `web restart` in a sandbox: private bus dir, spare ports, no jobs, no Herdr."""
import os
import subprocess
import sys
import time
from pathlib import Path

SANDBOX = Path(os.environ["COORD_BUS_DIR"]).parent
PAGE, BUSPORT = int(os.environ["EXP_PAGE"]), int(os.environ["EXP_BUS"])

from coordinator import bus, busserver, jobs, status, wake, web  # noqa: E402

bus.PORT = BUSPORT
web.PORT = PAGE
web.WEB = SANDBOX / "web"
jobs.start = lambda: None
wake.loop = lambda: None
status.loop = lambda: None
here = Path(__file__)
log = lambda *a: print(f"{time.time():.3f}", *a, flush=True)


def serve():
    time.sleep(float(os.environ.get("EXP_DELAY", "0")))
    web.serve(PAGE, local=True)


def restart():
    web.server_pane = lambda: "sandbox"
    web.settle = lambda pane: None
    web.holder = lambda port: int(subprocess.run(["lsof","-nP","-t",f"-iTCP:{port}","-sTCP:LISTEN"],capture_output=True,text=True).stdout.split()[0])
    web.herdr.run_in = lambda pane, cmd: subprocess.Popen(
        ["sh", "-c", f"{sys.executable} {here} serve &"], stdout=open(web.WEB / "events.log", "a"), stderr=subprocess.STDOUT)
    log("restart begin")
    print(web.restart(PAGE, True), flush=True)
    log("restart end")


def probe():
    last = None
    end = time.time() + float(sys.argv[2])
    while time.time() < end:
        t = time.time()
        try:
            r = {"down": web.down()}
        except Exception as e:
            r = {"error": f"{type(e).__name__}: {e}"}
        if r != last:
            log(f"took {time.time() - t:.2f}", r)
            last = r
        time.sleep(0.05)


{"serve": serve, "restart": restart, "probe": probe}[sys.argv[1]]()
