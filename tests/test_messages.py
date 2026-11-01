import pytest

from coordinator import messages
from coordinator.messages import Catalog, SendBody, StartBody


def test_a_body_is_parsed_into_its_type():
    assert messages.parse("message", {"to": "a", "text": "hi"}) == SendBody(to="a", text="hi")
    assert messages.parse("start", {"type": "free", "key": "web/login", "task": "t"}).repo is None
    with pytest.raises(messages.Invalid, match="key: Value error, a key must be a git branch name"):
        messages.parse("start", {"type": "free", "key": "a..b", "task": "t"})


@pytest.mark.parametrize("type_name, body, why", [
    ("message", {"to": "a"}, "text: Field required"),
    ("message", {"to": "a", "text": "x", "from": "me"}, "from: Extra inputs are not permitted"),
    ("status", {"text": 3}, "text: Input should be a valid string"),
    ("message", {"to": "", "text": "x"}, "to: String should have at least 1 character"),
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
    text = Catalog(agents=[{"name": "free", "description": "d"}], sessions=["a"], repos=["acme/api"]).render(changed=False)
    assert text.startswith("The bus catalog. ")
    for line in ("- free: d", "- start (type, key, task, repo?):", "- read ():", "- a", "Repos an agent can start in: acme/api."):
        assert line in text
    assert StartBody.model_fields["repo"].is_required() is False
