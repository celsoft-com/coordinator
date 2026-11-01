import inspect

import pytest

from coordinator import actions, cli, launch, routing
from coordinator.effort import ROOT

ROLES = ROOT / "roles"


def test_every_agent_table_row_has_a_role_file():
    missing = [f"roles/{role}.md" for role in launch.table() if not (ROLES / f"{role}.md").is_file()]
    assert not missing, f"Agent Table rows with no role file: {missing}"


def test_review_agents_have_an_angle_file():
    assert sorted(ROLES.glob("review-*.md")), "Review Agents need at least one roles/review-<angle>.md"


def test_role_files_are_not_empty():
    empty = [p.name for p in ROLES.glob("*.md") if not p.read_text().strip()]
    assert not empty, f"empty role files: {empty}"


def test_every_role_file_routes_to_exactly_its_own_role():
    wrong = {}
    for path in sorted(ROLES.glob("*.md")):
        role = path.stem.split("-")[0]
        reached = {r for r in launch.table() if routing.files_for(r, [f"roles/{path.name}"])}
        if reached != {role}:
            wrong[path.name] = sorted(reached)
    assert not wrong, f"role files not routed to exactly their own role: {wrong}"


def test_the_role_files_are_the_only_role_and_no_brief_carries_one():
    # Piece C: the coordinate and overwatch skills and the old review briefs are gone, and nothing starts an agent with a brief.
    gone = [p for p in (".claude/skills/coordinate", ".claude/skills/overwatch", "roles/code-quality.md", "roles/security.md") if (ROOT / p).exists()]
    assert not gone, f"retired role carriers still on disk: {gone}"
    assert "brief" not in inspect.signature(cli.spawn).parameters
    for argv in (["spawn", ".", "--task", "t", "--brief", "roles/repo.md"], ["attach", "w1:p1", "--brief", "roles/repo.md"], ["work", "start", "k1", "--brief", "x"]):
        with pytest.raises(SystemExit):
            cli.parser().parse_args(argv)
    assert not any(p.name == "brief" for name in ("spawn", "attach", "work_start") for p in actions.ACTIONS[name].params)


# Piece B: the start hooks inject the role files at start, resume, and compaction (roles.py).
import io  # noqa: E402
import json  # noqa: E402
import sys  # noqa: E402

from coordinator import recall, roles  # noqa: E402
from coordinator.effort import Effort  # noqa: E402

SETTINGS = ROOT / ".claude" / "settings.json"


def every_roster_role():
    angles = [p.stem.removeprefix("review-") for p in ROLES.glob("review-*.md")]
    return ["dev", *launch.table(), *angles]


def test_every_role_fits_the_hook_parts_whole():
    for role in every_roster_role():
        found = roles.parts(role)
        assert found, f"no role text for {role}"
        assert len(found) <= roles.PARTS, f"{role} needs {len(found)} hook parts; raise roles.PARTS and the handlers with it"
        assert all(len(part) < 10_000 for part in found), f"a part of {role} is over Claude Code's 10,000-character hook cap"
        joined = "\n\n".join(found)
        for path in roles.files(role):
            assert all(line in joined for line in path.read_text().strip().split("\n")), f"{path.name} lost text in its parts"


def test_a_review_agent_gets_review_and_its_angle():
    assert roles.files("security") == [ROLES / "review.md", ROLES / "review-security.md"]
    assert roles.files("dev") == [ROLES / "repo.md"] and roles.files("maintenance") == [ROLES / "maintenance.md"]
    assert roles.files("overwatch") == [ROLES / "overwatch.md"]


def test_long_text_splits_at_paragraphs_with_its_path(monkeypatch, tmp_path):
    (tmp_path / "repo.md").write_text("\n\n".join(f"{i} " + "x" * 3000 for i in range(5)))
    monkeypatch.setattr(roles, "ROLES", tmp_path)
    found = roles.parts("dev")
    assert len(found) == 3 and found[0].startswith("Your role, part 1 of 3, from " + str(tmp_path / "repo.md"))
    assert "\n\n4 " in found[2] and all("x" * 3000 in part for part in found)


def run_part(monkeypatch, capsys, argv, stdin=""):
    monkeypatch.setattr(sys, "stdin", io.StringIO(stdin))
    monkeypatch.setattr(roles, "STAGGER", 0)
    roles.main(argv)
    return capsys.readouterr().out


def test_a_part_handler_prints_its_part_or_nothing(monkeypatch, capsys):
    assert run_part(monkeypatch, capsys, ["part", "1", "maintenance"]).startswith("Your role, part 1 of 1, from " + str(ROLES / "maintenance.md"))
    assert run_part(monkeypatch, capsys, ["part", "2", "maintenance"]) == ""


def test_this_repos_sessions_take_the_role_the_role_hook_wrote(monkeypatch, capsys, tmp_path):
    monkeypatch.setattr(roles, "HOOKS", tmp_path)
    monkeypatch.setattr(roles, "WAIT_SECONDS", 0.2)
    (tmp_path / "s1.role").write_text("coordinator\n")
    assert "roles/coordinator.md" in run_part(monkeypatch, capsys, ["part", "1"], json.dumps({"session_id": "s1"}))
    # The Architect's own settings carry its role files, and a dev Session has no role file at all.
    (tmp_path / "s2.role").write_text("architect\n")
    assert run_part(monkeypatch, capsys, ["part", "1"], json.dumps({"session_id": "s2"})) == ""
    assert run_part(monkeypatch, capsys, ["part", "1"], json.dumps({"session_id": "none"})) == ""


def test_this_repos_settings_run_every_part_at_every_start():
    commands = [h["command"] for group in json.loads(SETTINGS.read_text())["hooks"]["SessionStart"] if "matcher" not in group for h in group["hooks"]]
    assert [c for c in commands if "role-part" in c] == [f'"$CLAUDE_PROJECT_DIR"/.claude/hooks/role-part {i}' for i in range(1, roles.PARTS + 1)]


def test_a_spawned_agent_gets_every_part_at_start_resume_and_compaction():
    settings = json.loads(recall.settings_file(Effort("conv"), "conv-api-security", "security").read_text())
    groups = [g for g in settings["hooks"]["SessionStart"] if "coordinator.roles" in g["hooks"][0]["command"]]
    assert [g["hooks"][0]["command"].split(" -m ")[1] for g in groups] == [f'coordinator.roles part {i} "security"' for i in range(1, roles.PARTS + 1)]
    assert {g["matcher"] for g in groups} == {"startup|resume|compact"}


def test_the_part_wrapper_gives_dev_sessions_and_linked_worktrees_nothing(tmp_path):
    import os
    import subprocess
    main = tmp_path / "main"
    git = ["git", "-c", "user.name=t", "-c", "user.email=t@t"]
    subprocess.run([*git, "init", "-q", str(main)], check=True)
    subprocess.run([*git, "-C", str(main), "commit", "-q", "--allow-empty", "-m", "x"], check=True)
    subprocess.run([*git, "-C", str(main), "worktree", "add", "-q", str(tmp_path / "wt")], check=True)
    wrapper = str(ROOT / ".claude" / "hooks" / "role-part")
    env = {k: v for k, v in os.environ.items() if not k.startswith("COORD_")}

    def run(project, **extra):
        # The main checkout here has no .venv, so a call that got past both exits would fail.
        return subprocess.run([wrapper, "1"], input="{}", capture_output=True, text=True, env=env | {"CLAUDE_PROJECT_DIR": str(project), **extra})

    assert run(main, COORD_ROLE="dev").returncode == 0 and run(tmp_path / "wt").returncode == 0
    assert run(main).returncode != 0


def test_settings_with_part_hooks_tell_recall_so():
    settings = json.loads(recall.settings_file(Effort("conv"), "conv-api", "dev").read_text())
    compact = next(g for g in settings["hooks"]["SessionStart"] if g.get("matcher") == "compact")
    assert compact["hooks"][0]["command"].endswith(recall.PARTS)


def test_later_parts_wait_their_turn(monkeypatch, capsys):
    waits = []
    monkeypatch.setattr(sys, "stdin", io.StringIO(""))
    monkeypatch.setattr(roles.time, "sleep", waits.append)
    roles.main(["part", "3", "coordinator"])
    roles.main(["part", "6", "coordinator"])
    assert waits == [2 * roles.STAGGER] and capsys.readouterr().out.startswith("Your role, part 3 of")


def test_recall_skips_a_roster_brief_whose_file_is_gone():
    # A Review Agent enlisted before piece C keeps brief roles/security.md, which piece C deleted; its compaction still works.
    effort = Effort.create("conv", "default")
    effort.enlist("conv-api-security", pane_id="w1:p4", cwd=str(ROOT), role="security", brief="roles/security.md")
    effort.enlist("conv-api-old", pane_id="w1:p5", cwd=str(ROOT), role="dev", brief="roles/repo.md")
    for hooked in (True, False):
        assert "# Your brief" not in recall.context(effort, "conv-api-security", parts_hooked=hooked)
    # A Session from before the part hooks still gets a brief that is on disk.
    assert "# Your brief" in recall.context(effort, "conv-api-old", parts_hooked=False)
    assert "# Your brief" not in recall.context(effort, "conv-api-old", parts_hooked=True)
