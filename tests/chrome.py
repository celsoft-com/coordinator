"""Drives headless Google Chrome through the DevTools protocol on a pipe, so page tests run the real browser with only the stdlib."""
import contextlib
import json
import os
import subprocess
from pathlib import Path

import pytest

CHROME = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")


class Page:
    def __init__(self, profile: Path):
        to_chrome, from_chrome = os.pipe(), os.pipe()

        def fds():
            # Copied high first, so placing one end on 3 never overwrites the other.
            read, write = os.dup(to_chrome[0]), os.dup(from_chrome[1])
            os.dup2(read, 3)
            os.dup2(write, 4)

        self.proc = subprocess.Popen([str(CHROME), "--headless", "--disable-gpu", f"--user-data-dir={profile}", "--remote-debugging-pipe", "about:blank"],
                                     preexec_fn=fds, pass_fds=(3, 4), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os.close(to_chrome[0])
        os.close(from_chrome[1])
        self.writer, self.reader, self.buffer, self.ids = to_chrome[1], os.fdopen(from_chrome[0], "rb"), b"", iter(range(1, 10**6))
        target = self.call("Target.createTarget", url="about:blank")
        attached = target and self.call("Target.attachToTarget", targetId=target["targetId"], flatten=True)
        self.session = attached and attached["sessionId"]
        if self.session:
            self.call("Page.enable")

    def message(self) -> dict | None:
        while b"\0" not in self.buffer:
            chunk = self.reader.read1(65536)
            if not chunk:
                return None
            self.buffer += chunk
        raw, self.buffer = self.buffer.split(b"\0", 1)
        return json.loads(raw)

    def call(self, method: str, until: str | None = None, **params) -> dict | None:
        """Sends one command and returns its result; with `until`, also waits for that event."""
        mid = next(self.ids)
        session = {"sessionId": self.session} if getattr(self, "session", None) else {}
        os.write(self.writer, json.dumps({"id": mid, "method": method, "params": params, **session}).encode() + b"\0")
        result, seen = None, until is None
        while (m := self.message()) is not None:
            result = m.get("result", {}) if m.get("id") == mid else result
            seen = seen or m.get("method") == until
            if result is not None and seen:
                return result
        return None

    def viewport(self, width: int, height: int = 900) -> None:
        # Headless windows are at least 500px wide, so a phone width is set by emulation.
        self.call("Emulation.setDeviceMetricsOverride", width=width, height=height, deviceScaleFactor=1, mobile=True)

    def open(self, url: str) -> bool:
        return self.call("Page.navigate", until="Page.loadEventFired", url=url) is not None

    def run(self, expression: str):
        found = self.call("Runtime.evaluate", expression=expression, returnByValue=True, awaitPromise=True)
        assert found and "exceptionDetails" not in found, found
        return found["result"].get("value")

    def close(self) -> None:
        os.close(self.writer)
        self.proc.kill()
        self.proc.wait()
        self.reader.close()


@contextlib.contextmanager
def page(tmp_path: Path):
    """A fresh Chrome tab; skips the test when Chrome is missing or cannot start, after a few tries since it sometimes crashes on start."""
    if not CHROME.exists():
        pytest.skip("needs Google Chrome")
    for i in range(4):
        tab = Page(tmp_path / f"chrome{i}")
        if tab.session:
            break
        tab.close()
    else:
        pytest.skip("Chrome could not start; it cannot run inside some command sandboxes")
    try:
        yield tab
    finally:
        tab.close()
