"""The server's log: refusals, failed starts, and unexpected errors, one line each (with the traceback for an error), in
<state>/server.log beside the bus, kept to a few rotated files."""

import logging
import logging.handlers
from pathlib import Path

NAME = "coordinator"
FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"


def get(name: str) -> logging.Logger:
    return logging.getLogger(f"{NAME}.{name}")


def to_file(state: Path) -> Path:
    """Send the server's log to <state>/server.log, and to the console it runs in."""
    path = state / "server.log"
    path.parent.mkdir(parents=True, exist_ok=True)
    root = logging.getLogger(NAME)
    root.setLevel(logging.INFO)
    for handler in list(root.handlers):
        root.removeHandler(handler)
    file = logging.handlers.RotatingFileHandler(path, maxBytes=2_000_000, backupCount=3)
    console = logging.StreamHandler()
    for handler in (file, console):
        handler.setFormatter(logging.Formatter(FORMAT))
        root.addHandler(handler)
    return path
