import time

from coordinator import bus

# Watchers beat every few seconds, and at most every 15 while herdr errors or the web server is down.
STALE_SECONDS = 90
# A Heartbeat is bus state; each Watcher saves at most one every BEAT_EVERY seconds so beats never crowd the bus.
BEAT_EVERY = 10
_last: dict[str, float] = {}


def beat(name: str) -> None:
    at = time.time()
    if at - _last.get(name, 0) < BEAT_EVERY:
        return
    bus.write(["heartbeats", name], at)
    _last[name] = at


def alive(name: str) -> bool:
    return time.time() - (bus.read(["heartbeats", name]) or 0) < STALE_SECONDS
