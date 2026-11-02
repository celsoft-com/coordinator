"""Sean's Python commands share the server's pairing files, so `pair` must write them exactly as the server reads them."""

import hashlib
import json
import time

from coordinator import cli


def test_pair_writes_a_one_time_code_the_server_can_redeem(tmp_path, capsys):
    assert cli.main(["--state", str(tmp_path), "pair"]) == 0
    code = capsys.readouterr().out.strip()
    pairing = json.loads((tmp_path / "web" / "pairing.json").read_text())
    assert pairing["hash"] == hashlib.sha256(code.encode()).hexdigest() and pairing["tries"] == 0
    assert time.time() < pairing["expires"] <= time.time() + 600
    assert (tmp_path / "web" / "pairing.json").stat().st_mode & 0o777 == 0o600


def test_revoke_signs_out_every_browser(tmp_path, capsys):
    (tmp_path / "web").mkdir()
    (tmp_path / "web" / "sessions.json").write_text(json.dumps({"h": {"expires": time.time() + 99}}))
    assert cli.main(["--state", str(tmp_path), "revoke"]) == 0
    assert json.loads((tmp_path / "web" / "sessions.json").read_text()) == {}


def test_claude_says_when_the_server_is_not_running(capsys):
    assert cli.main(["claude", "acme/api", "web/login", "--bus-port", "1"]) == 2
    assert "not reachable on port 1" in capsys.readouterr().err
