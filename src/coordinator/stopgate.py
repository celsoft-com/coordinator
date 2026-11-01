"""The web server's stop gate: `web restart` and `web stop` close it before they stop the server, and are refused, naming
each one and its step, while a Landing run or a change to main (main.change) is under way in it, so a restart never cuts
one off (FAILURES.md, 2026-11-01, r41: a check of run_list, then a restart seconds later, cut a land that started between).

Closing and entering take one lock in the server's own process, so nothing starts between the check and the stop: once
closed, every new Landing run or change to main is refused until the server exits (the next server starts open), or the
stopper reopens it because its stop failed before it sent SIGTERM."""
import itertools
import threading
from typing import Callable

from coordinator import bus


class Closed(bus.Refused):
    pass


_lock = threading.Lock()
_closed: str | None = None
_under_way: dict[int, tuple[str, Callable[[], str]]] = {}
_ids = itertools.count(1)


def enter(what: str, doing: Callable[[], str] = lambda: "") -> int:
    """Count `what` as under way until `leave`; Closed while a stop holds the gate. doing() gives its step when a stop is refused."""
    with _lock:
        if _closed:
            raise Closed(f"{_closed} is stopping the web server, so {what} cannot start; start it again once the server answers")
        n = next(_ids)
        _under_way[n] = (what, doing)
        return n


def leave(n: int) -> None:
    with _lock:
        _under_way.pop(n, None)


def _say(what: str, doing: Callable[[], str]) -> str:
    try:
        step = doing()
    except Exception as e:  # noqa: BLE001  a step that cannot be read still names the work
        step = f"step unreadable: {e}"
    return f"{what}: {step}" if step else what


@bus.server_op("web.close", timeout=10)
def _close(who: str):
    global _closed
    with _lock:
        if _under_way:
            raise bus.Refused(f"{who} refused: under way in the web server: " + "; ".join(_say(*entry) for entry in _under_way.values()))
        _closed = who
    return {"closed": who}


@bus.server_op("web.reopen", timeout=10)
def _reopen():
    global _closed
    with _lock:
        _closed = None
    return {"open": True}


def reset() -> None:
    """Tests: an open gate with nothing under way."""
    global _closed
    with _lock:
        _closed = None
        _under_way.clear()
