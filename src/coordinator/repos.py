"""The repos agents start in: the clones at <development folder>/repos/<org>/<repo>, as the git-workflow skill lays them out and lists them."""

import os
import subprocess
import time
from pathlib import Path

from coordinator import paths

REPO_LIST = paths.ROOT / "harness" / "skills" / "git-workflow" / "mise-tasks" / "repo-list"
CACHE_SECONDS = 30


class Repos:
    def __init__(self):
        self._cache: tuple[str, float, list[str]] | None = None

    def list(self, development_root: str) -> list[str]:
        """Every clone as org/repo, from the skill's own repo-list task (a folder, or a worktree, is never one)."""
        root = str(Path(development_root).expanduser())
        if self._cache and self._cache[0] == root and time.time() - self._cache[1] < CACHE_SECONDS:
            return self._cache[2]
        proc = subprocess.run(["mise", "run", "-q", str(REPO_LIST)], capture_output=True, text=True, timeout=30, cwd="/",
                              env={**os.environ, "DEVELOPMENT_ROOT": root})
        found = sorted((line.strip() for line in proc.stdout.splitlines() if line.strip().count("/") == 1), key=str.lower)
        self._cache = (root, time.time(), found)
        return found

    def path(self, development_root: str, repo: str) -> Path:
        return Path(development_root).expanduser() / "repos" / repo
