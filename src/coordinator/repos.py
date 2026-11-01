"""The repos agents start in: the clones at <development folder>/repos/<org>/<repo>, as the git-workflow skill lays them out and lists them."""

from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

from coordinator import paths

TASKS = paths.ROOT / "harness" / "skills" / "git-workflow" / "mise-tasks"
REPO_LIST = TASKS / "repo-list"
CLONE = TASKS / "clone"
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

    def clone(self, development_root: Path, repo: str) -> None:
        """Clone org/repo from GitHub to its place under repos, with the git-workflow skill's own clone task."""
        org, name = repo.split("/", 1)
        proc = subprocess.run(["mise", "run", "-q", str(CLONE), org, name], capture_output=True, text=True, timeout=600, cwd="/",
                              env={**os.environ, "DEVELOPMENT_ROOT": str(development_root)})
        self._cache = None
        if proc.returncode or not (self.path(development_root, repo) / ".git").is_dir():
            raise OSError(f"could not clone {repo}: {(proc.stderr or proc.stdout).strip()[-300:]}")

    def delete_branch(self, development_root: Path, repo: str, branch: str) -> None:
        """Delete the branch; one that does not exist is already deleted."""
        root = str(self.path(development_root, repo))
        if subprocess.run(["git", "-C", root, "rev-parse", "--verify", "--quiet", f"refs/heads/{branch}"], capture_output=True).returncode:
            return
        proc = subprocess.run(["git", "-C", root, "branch", "-D", branch], capture_output=True, text=True)
        if proc.returncode:
            raise OSError(f"could not delete branch {branch} of {repo}: {proc.stderr.strip()}")

    @staticmethod
    def changes(worktree: Path) -> list[str]:
        """The worktree's uncommitted changes, one git status line each; none when it is gone."""
        if not worktree.is_dir():
            return []
        proc = subprocess.run(["git", "-C", str(worktree), "status", "--porcelain"], capture_output=True, text=True)
        return [line for line in proc.stdout.splitlines() if line.strip()]

    def unpushed(self, development_root: Path, repo: str, branch: str) -> list[str]:
        """The branch's commits on no remote, one line each: what deleting the branch would lose."""
        proc = subprocess.run(["git", "-C", str(self.path(development_root, repo)), "log", "--oneline", branch, "--not", "--remotes"],
                              capture_output=True, text=True)
        return [line for line in proc.stdout.splitlines() if line.strip()] if proc.returncode == 0 else []

    def has_commits(self, development_root: Path, repo: str) -> bool:
        checkout = self.path(development_root, repo)
        return subprocess.run(["git", "-C", str(checkout), "rev-parse", "--verify", "--quiet", "HEAD"], capture_output=True).returncode == 0

    @staticmethod
    def worktree(development_root: Path, branch: str, repo: str) -> Path:
        """Where the repo's worktree for a branch lives, branch first, as the git-workflow skill lays them out."""
        return development_root / "worktrees" / branch / repo
