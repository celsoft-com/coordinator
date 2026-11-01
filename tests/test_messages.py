import pytest

from coordinator import messages
from coordinator.messages import Catalog, SendBody, StartBody


def test_a_body_is_parsed_into_its_type():
    assert messages.parse("message", {"to": "acme/api@web/login", "text": "hi"}) == SendBody(to="acme/api@web/login", text="hi")
    assert messages.parse("message", {"to": "sean", "text": "hi"}).to == "sean"
    assert messages.parse("start", {"type": "free", "key": "web/login", "task": "t"}).repo is None
    with pytest.raises(messages.Invalid, match="key: Value error, a key must be a git branch name"):
        messages.parse("start", {"type": "free", "key": "a..b", "task": "t"})


@pytest.mark.parametrize("type_name, body, why", [
    ("message", {"to": "acme/api@a"}, "text: Field required"),
    ("message", {"to": "acme/api@a", "text": "x", "from": "me"}, "from: Extra inputs are not permitted"),
    ("message", {"to": "free-1", "text": "x"}, "is not a lane address"),
    ("issue_open", {"slug": "Fix Login", "title": "t"}, "a slug is 1 to 40 lowercase"),
    ("issue_take", {"issue": "acme/api@x"}, "is not an issue"),
    ("status", {"text": 3}, "text: Input should be a valid string"),
    ("message", {"to": "acme/api@a", "text": ""}, "text: String should have at least 1 character"),
    ("shout", {}, "unknown message type 'shout'"),
])
def test_a_bad_body_is_refused_with_why(type_name, body, why):
    with pytest.raises(messages.Invalid, match=why):
        messages.parse(type_name, body)


def test_each_type_publishes_its_schema_from_its_model():
    schema = messages.TYPES["start"].schema()
    assert schema["required"] == ["type", "key", "task"] and schema["additionalProperties"] is False
    assert schema["properties"]["task"]["description"] == "everything the agent needs to do its work"


def test_the_catalog_lists_types_with_their_fields():
    text = Catalog(agents=[{"name": "free", "description": "d"}], sessions=["acme/api@a"], repos=["acme/api"]).render(changed=False)
    assert text.startswith("The bus catalog. ")
    for line in ("- free: d", "- start (type, key, task, repo?):", "- read ():", "Lanes with an agent running now: acme/api@a.", "Repos an agent can start in: acme/api.", "- issue_ask (issue, reason):"):
        assert line in text
    assert StartBody.model_fields["repo"].is_required() is False
