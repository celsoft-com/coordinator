from pathlib import Path

import coordinator


def test_the_tests_import_this_checkouts_own_code():
    # Land's tests once imported the main checkout's code through the committer's PYTHONPATH, so a branch's own code went untested.
    src = Path(__file__).resolve().parents[1] / "src"
    assert Path(coordinator.__file__).resolve().is_relative_to(src), f"{coordinator.__file__} is not under {src}"
