"""The one lock on the main checkout's branch: a Landing holds it from its first check through its push, and an architect save
waits on it, so main never moves between a Landing's rebase and its fast-forward.

A file lock (flock) in the main checkout's tmp/, not a bus op: the kernel drops it when its holder dies, so a crashed Landing
never leaves main locked, and it works with the web server down, which a Landing may be the one to repair. `held` is the
same lock on any file, which the web server's start and restart share."""
import fcntl
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

POLL = 0.5


class Busy(RuntimeError):
    pass


def path(root: Path) -> Path:
    return Path(root) / "tmp" / "main.lock"


def hold(root: Path, who: str, wait: float):
    """Hold main for `who`, waiting up to `wait` seconds for whoever has it; Busy names the holder when the wait runs out."""
    return held(path(root), "main", who, wait)


@contextmanager
def held(lock: Path, what: str, who: str, wait: float):
    """Hold the file lock `lock` (named `what` in a refusal) for `who`, as `hold` does for main."""
    lock.parent.mkdir(parents=True, exist_ok=True)
    with open(lock, "a+") as f:
        deadline = time.monotonic() + wait
        while True:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    f.seek(0)
                    raise Busy(f"{what} is held by {f.read().strip() or 'another process'}; waited {wait:g} seconds") from None
                time.sleep(POLL)
        f.truncate(0)
        f.write(f"{who} since {datetime.now().astimezone().isoformat(timespec='seconds')}")
        f.flush()
        try:
            yield
        finally:
            f.truncate(0)
            f.flush()
            fcntl.flock(f, fcntl.LOCK_UN)
