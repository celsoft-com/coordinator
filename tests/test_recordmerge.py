import subprocess
from pathlib import Path

import pytest

from coordinator import recordmerge, system

GIT = ["git", "-c", "user.email=a@b", "-c", "user.name=a"]
ROOT = Path(__file__).resolve().parents[1]

HEAD = "# Failure Record\n\nIntro.\n\n```\n## <YYYY-MM-DD>: <what broke>\n```\n\n## Entries\n\n"


def entry(title, body="x"):
    return f"## 2026-11-01: {title}\n\n- **What broke:** {body}.\n\n"


def record(*entries):
    return HEAD + "".join(entries)


def git(cwd, *args):
    return subprocess.run([*GIT, "-C", str(cwd), *args], capture_output=True, text=True, check=True).stdout.strip()


def commit(cwd, text, message):
    (Path(cwd) / "FAILURES.md").write_text(text)
    git(cwd, "add", "FAILURES.md")
    git(cwd, "commit", "-q", "-m", message)


@pytest.fixture
def repo(tmp_path):
    """A main checkout whose Failure Record has two entries and the repo's own .gitattributes, and a worker's worktree off it."""
    main, wt = tmp_path / "main", tmp_path / "wt"
    git(tmp_path, "init", "-q", "-b", "main", str(main))
    git(main, "config", "user.email", "a@b")
    git(main, "config", "user.name", "a")
    (main / ".gitattributes").write_text((ROOT / ".gitattributes").read_text())
    git(main, "add", ".gitattributes")
    commit(main, record(entry("older"), entry("oldest")), "base")
    git(main, "worktree", "add", "-q", "-b", "maint/demo-p1", str(wt))
    return main, wt


def test_the_repo_names_the_driver_for_the_failure_record():
    assert "FAILURES.md merge=failure-record" in (ROOT / ".gitattributes").read_text().splitlines()


def test_two_new_entries_merge_newest_first_with_both_kept():
    base = record(entry("older"), entry("oldest"))
    merged = recordmerge.merge(base, record(entry("landed first"), entry("older"), entry("oldest")),
                               record(entry("landing now"), entry("older"), entry("oldest")))
    assert merged == record(entry("landing now"), entry("landed first"), entry("older"), entry("oldest"))


def test_a_new_entry_beside_a_clean_edit_elsewhere_keeps_both():
    base = record(entry("older"), entry("oldest"))
    merged = recordmerge.merge(base, record(entry("landed first"), entry("older"), entry("oldest", "fixed")),
                               record(entry("landing now"), entry("older"), entry("oldest")))
    assert merged == record(entry("landing now"), entry("landed first"), entry("older"), entry("oldest", "fixed"))


def test_conflicting_edits_to_an_existing_entry_do_not_merge():
    base = record(entry("older"), entry("oldest"))
    assert recordmerge.merge(base, record(entry("a"), entry("older", "main's"), entry("oldest")),
                             record(entry("b"), entry("older", "worker's"), entry("oldest"))) is None


def test_a_record_with_no_entries_heading_is_left_to_git():
    assert recordmerge.merge("x\n", "y\n", "z\n") is None


def test_landing_rebases_two_pieces_that_each_add_an_entry_without_a_conflict(repo):
    main, wt = repo
    commit(wt, record(entry("landing now"), entry("older"), entry("oldest")), "docs: worker's entry")
    commit(main, record(entry("landed first"), entry("older"), entry("oldest")), "docs: landed entry")
    system.rebase(str(wt), "main")
    assert (wt / "FAILURES.md").read_text() == record(entry("landing now"), entry("landed first"), entry("older"), entry("oldest"))
    assert git(wt, "log", "--format=%s", "-2").splitlines() == ["docs: worker's entry", "docs: landed entry"]
    assert git(wt, "status", "--porcelain") == ""


def test_landing_still_refuses_conflicting_edits_to_an_existing_entry(repo):
    main, wt = repo
    commit(wt, record(entry("landing now"), entry("older", "worker's"), entry("oldest")), "docs: worker's entry")
    head = git(wt, "rev-parse", "HEAD")
    commit(main, record(entry("landed first"), entry("older", "main's"), entry("oldest")), "docs: landed entry")
    with pytest.raises(system.LandError, match="conflicts in FAILURES.md"):
        system.rebase(str(wt), "main")
    assert git(wt, "status", "--porcelain") == "" and git(wt, "rev-parse", "HEAD") == head


def test_a_rebase_without_the_driver_defined_still_conflicts(repo):
    # Why Landing passes recordmerge.GIT_CONFIG: the attribute alone names a driver git does not know, so the file merges as text.
    main, wt = repo
    commit(wt, record(entry("landing now"), entry("older"), entry("oldest")), "docs: worker's entry")
    commit(main, record(entry("landed first"), entry("older"), entry("oldest")), "docs: landed entry")
    assert subprocess.run([*GIT, "-C", str(wt), "rebase", "-q", "main"], capture_output=True).returncode != 0
    git(wt, "rebase", "--abort")
