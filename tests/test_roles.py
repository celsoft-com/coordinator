from coordinator import launch, routing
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


# The Review Agents' old briefs, routed to review until piece C retires them.
OLD_BRIEFS = ("code-quality.md", "security.md")


def test_every_role_file_routes_to_exactly_its_own_role():
    wrong = {}
    for path in sorted(ROLES.glob("*.md")):
        if path.name in OLD_BRIEFS:
            continue
        role = path.stem.split("-")[0]
        reached = {r for r in launch.table() if routing.files_for(r, [f"roles/{path.name}"])}
        if reached != {role}:
            wrong[path.name] = sorted(reached)
    assert not wrong, f"role files not routed to exactly their own role: {wrong}"
