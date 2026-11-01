import pytest

from coordinator import settings
from coordinator.settings import Settings


def test_settings_have_defaults_are_checked_and_saved(system, tmp_path):
    assert system.config.current().wake_retry_seconds == 60
    for changes, why in (({"wake_retry_seconds": "soon"}, "Wake-Up retry \\(seconds\\): Input should be a valid integer"),
                         ({"wake_retry_seconds": 2}, "greater than or equal to 5"),
                         ({"development_root": "/no/such"}, "Development folder: no repos folder in /no/such"),
                         ({"colour": "red"}, "colour: Extra inputs are not permitted")):
        with pytest.raises(settings.Invalid, match=why):
            system.config.change(changes)
    system.config.change({"wake_retry_seconds": 30})
    assert system.config.current().wake_retry_seconds == 30 and system.bus.stored_settings()["wake_retry_seconds"] == 30


def test_a_stored_value_that_no_longer_fits_falls_back_to_its_default():
    loaded = settings.load({"default_folder": "/old", "development_root": "/gone/now", "wake_retry_seconds": 45})
    assert loaded.wake_retry_seconds == 45 and loaded.development_root == Settings.model_fields["development_root"].default


def test_describe_gives_the_page_each_setting_typed():
    rows = {r["name"]: r for r in settings.describe(settings.load({}))}
    assert rows["wake_retry_seconds"]["type"] == "integer" and rows["remote_control_for_sean"]["type"] == "boolean"
    assert rows["development_root"]["label"] == "Development folder"
