import json
import re
import subprocess
import sys
from pathlib import Path

from coordinator import checkout, landings

SRC = Path(__file__).resolve().parents[1] / "src" / "coordinator"
DUMP = [sys.executable, "-c", "import json, os; print(json.dumps(dict(os.environ)))"]


def leaky_parent(monkeypatch, tmp_path) -> Path:
    # What the committer's process and the web server carry: this system's own variables and paths into the main checkout.
    main, venv = tmp_path / "main", tmp_path / "elsewhere" / "venv"
    (main / ".venv" / "bin").mkdir(parents=True)
    (venv / "bin").mkdir(parents=True)
    (venv / "pyvenv.cfg").write_text("home = /usr/bin\n")
    monkeypatch.setattr(checkout, "ROOT", main.resolve())
    for name, value in {"COORD_RUN_STEPS": main / "tmp" / "runs" / "r1.steps", "COORD_BUS_DIR": main / "tmp" / "bus",
                        "COORD_COMMITTER": "1234", "COORD_AGENT_TOKEN": "secret", "PYTHONPATH": main / "src",
                        "VIRTUAL_ENV": main / ".venv", "MISE_PROJECT_ROOT": main, "SENTINEL": main}.items():
        monkeypatch.setenv(name, str(value))
    monkeypatch.setenv("PATH", f"{main / '.venv' / 'bin'}:{venv / 'bin'}:/usr/bin:/bin")
    return main


def test_nothing_the_parent_sets_that_names_the_main_checkout_reaches_a_worktree(monkeypatch, tmp_path):
    main = leaky_parent(monkeypatch, tmp_path)
    worktree = tmp_path / "wt"
    worktree.mkdir()
    env = json.loads(checkout.run(worktree, DUMP).stdout)
    assert not [k for k in env if k.startswith("COORD_")]
    assert not {k: v for k, v in env.items() if str(main) in v or str(main.resolve()) in v}
    assert "venv" not in env["PATH"] and "/usr/bin" in env["PATH"].split(":")
    assert env["HOME"]


def test_only_what_the_caller_names_crosses_besides_the_base(monkeypatch, tmp_path):
    leaky_parent(monkeypatch, tmp_path)
    env = json.loads(checkout.run(tmp_path, DUMP, extra={"COORD_COMMITTER": "99"}).stdout)
    assert env["COORD_COMMITTER"] == "99" and "COORD_RUN_STEPS" not in env and "SENTINEL" not in env


def test_a_landings_test_run_never_sees_the_committers_variables(monkeypatch, tmp_path):
    main = leaky_parent(monkeypatch, tmp_path)
    worktree = tmp_path / "wt"
    subprocess.run(["git", "init", "-q", str(worktree)], check=True)
    subprocess.run(["git", "-C", str(worktree), "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "x"], check=True)
    seen, real = [], subprocess.run

    def spawn(argv, **kw):
        seen.append((argv, kw["env"]))
        return subprocess.CompletedProcess(argv, 0, "", "") if argv[0] == "mise" else real(argv, **kw)

    monkeypatch.setattr(checkout.subprocess, "run", spawn)
    landings._tested({"data": {"on_main": False, "branch": "b"}, "member": {"cwd": str(worktree)}}, main)
    assert [argv[:3] for argv, _ in seen if argv[0] == "mise"] == [["mise", "trust", "-q"], ["mise", "run", "test"]]
    assert all("SENTINEL" not in env and not any(k.startswith("COORD_") for k in env) for _, env in seen)


def test_landing_ready_check_and_committer_code_starts_processes_only_through_checkout():
    # A second way to start one would inherit the caller's environment again.
    for name in ("system", "landings", "candidate", "committer", "architect", "roles", "repair", "readiness", "mainlock"):
        assert not re.search(r"\bsubprocess\.", (SRC / f"{name}.py").read_text()), f"{name}.py starts a process without checkout.run"


def test_a_checkout_that_is_gone_fails_like_a_failed_command(tmp_path):
    done = checkout.run(tmp_path / "removed", ["git", "status"])
    assert (done.returncode, done.stderr) == (128, f"no checkout at {tmp_path / 'removed'}")


def test_the_committers_process_gets_its_own_needs_and_nothing_else(monkeypatch, tmp_path):
    from coordinator import committer
    import os
    leaky_parent(monkeypatch, tmp_path)
    for name in [k for k in os.environ if k.startswith("HERDR_")]:
        monkeypatch.delenv(name)
    monkeypatch.setenv("HERDR_SOCKET_PATH", "/h.sock")
    seen = {}
    monkeypatch.setattr(checkout.subprocess, "run", lambda argv, **kw: seen.update(kw["env"]) or subprocess.CompletedProcess(argv, 0, '{"result": 1}', ""))
    assert committer.in_child(tmp_path, "set-aside", {"into": "x"}) == 1
    assert {k for k in seen if k.startswith(("COORD_", "HERDR_", "PYTHON"))} == {"COORD_BUS_DIR", "COORD_COMMITTER", "HERDR_SOCKET_PATH", "PYTHONPATH"}
    assert seen["PYTHONPATH"] == str(SRC.parent)
