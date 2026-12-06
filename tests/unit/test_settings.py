import os

import pytest

from app import settings


def test_defaults_and_environment_overrides(monkeypatch: pytest.MonkeyPatch):
    assert (settings.bars(), settings.target_lufs()) == (8, -14.0)
    monkeypatch.setenv("APP_BARS", "16")
    monkeypatch.setenv("APP_TARGET_LUFS", "-16.5")
    assert (settings.bars(), settings.target_lufs()) == (16, -16.5)


def test_save_reset_and_refuse_nonsense():
    assert settings.SETTINGS.load() == {}
    assert settings.SETTINGS.save({"bars": "4"}) == {"bars": "4"}
    assert settings.bars() == 4
    assert os.path.isfile(os.path.join(settings.SETTINGS.home(), "settings.json"))
    assert "bars" not in settings.SETTINGS.save({"bars": None})
    for bad in ({"bars": "1"}, {"bars": "many"}, {"target_lufs": "3"}):
        with pytest.raises(ValueError, match=r"bars|target_lufs"):
            settings.SETTINGS.save(bad)
