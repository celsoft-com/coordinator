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
        self._cache: tuple[Path, float, list[str]] | None = None

    def list(self, development_root: Path) -> list[str]:
        """Every clone as org/repo, from the skill's own repo-list task (a folder, or a worktree, is never one)."""
        if self._cache and self._cache[0] == development_root and time.time() - self._cache[1] < CACHE_SECONDS:
            return self._cache[2]
        proc = subprocess.run(["mise", "run", "-q", str(REPO_LIST)], capture_output=True, text=True, timeout=30, cwd="/",
                              env={**os.environ, "DEVELOPMENT_ROOT": str(development_root)})
        found = sorted((line.strip() for line in proc.stdout.splitlines() if line.strip().count("/") == 1), key=str.lower)
        self._cache = (development_root, time.time(), found)
        return found

    @staticmethod
    def path(development_root: Path, repo: str) -> Path:
        """The repo's main checkout, on its default branch."""
        return development_root / "repos" / repo

    def has_commits(self, development_root: Path, repo: str) -> bool:
        checkout = self.path(development_root, repo)
        return subprocess.run(["git", "-C", str(checkout), "rev-parse", "--verify", "--quiet", "HEAD"], capture_output=True).returncode == 0

    @staticmethod
    def worktree(development_root: Path, branch: str, repo: str) -> Path:
        """Where the repo's worktree for a branch lives, branch first, as the git-workflow skill lays them out."""
        return development_root / "worktrees" / branch / repo
