import time

from coordinator.effort import ROOT

HEARTBEATS = ROOT / "tmp" / "heartbeats"
# Watchers beat every few seconds, and at most every 15 while herdr errors or the web server is down.
STALE_SECONDS = 90


def beat(name: str) -> None:
    HEARTBEATS.mkdir(parents=True, exist_ok=True)
    (HEARTBEATS / name).write_text(str(time.time()))


def alive(name: str) -> bool:
    path = HEARTBEATS / name
    return path.exists() and time.time() - float(path.read_text() or 0) < STALE_SECONDS
