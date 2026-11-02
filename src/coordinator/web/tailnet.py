"""Serving the Web Page on the tailnet with `tailscale serve`, when Tailscale is installed and connected: an HTTPS port of this
Mac's tailnet name proxied to the page on 127.0.0.1. A port already proxied somewhere else is never taken over."""

import json
import shutil
import subprocess
from collections.abc import Callable
from pathlib import Path

from coordinator import log

LOG = log.get("tailnet")
APP = Path("/Applications/Tailscale.app/Contents/MacOS/Tailscale")
LIVE_HTTPS = 8443


class Tailnet:
    def __init__(self, run: Callable[..., subprocess.CompletedProcess] = subprocess.run, binary: str | None = None):
        self._run = run
        self.binary = binary or shutil.which("tailscale") or (str(APP) if APP.exists() else None)

    def _call(self, *args: str) -> subprocess.CompletedProcess | None:
        if not self.binary:
            return None
        try:
            return self._run([self.binary, *args], capture_output=True, text=True, timeout=15)
        except (OSError, subprocess.SubprocessError) as e:
            LOG.warning("tailscale %s: %s", " ".join(args), e)
            return None

    def _json(self, *args: str) -> dict:
        done = self._call(*args, "--json")
        try:
            return json.loads(done.stdout) if done and done.returncode == 0 and done.stdout.strip() else {}
        except ValueError:
            return {}

    def name(self) -> str | None:
        """This Mac's tailnet name while Tailscale is connected."""
        status = self._json("status")
        return (status.get("Self") or {}).get("DNSName", "").rstrip(".") or None if status.get("BackendState") == "Running" else None

    def _target(self, name: str, https: int) -> str | None:
        handlers = ((self._json("serve", "status").get("Web") or {}).get(f"{name}:{https}") or {}).get("Handlers") or {}
        return (handlers.get("/") or {}).get("Proxy")

    def serve(self, https: int, local: int) -> str | None:
        """Proxy https on the tailnet name to the page on local; its URL, or None when Tailscale is absent or not connected, or
        the port already proxies somewhere else."""
        name = self.name()
        if not name:
            return None
        want = f"http://127.0.0.1:{local}"
        target = self._target(name, https)
        if target and target != want:
            LOG.warning("tailnet port %s already proxies %s; serving on localhost only", https, target)
            return None
        if not target:
            done = self._call("serve", "--bg", f"--https={https}", want)
            if not done or done.returncode:
                LOG.warning("tailscale serve on %s failed: %s", https, (done.stderr or done.stdout).strip() if done else "not run")
                return None
        return f"https://{name}:{https}/"

    def unserve(self, https: int, local: int) -> None:
        """Stop proxying https, only while it still proxies the page on local."""
        name = self.name()
        if name and self._target(name, https) == f"http://127.0.0.1:{local}":
            self._call("serve", f"--https={https}", "off")
