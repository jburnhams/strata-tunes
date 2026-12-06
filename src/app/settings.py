"""User settings: one JSON file, `~/.app/settings.json` (the folder moves with the APP_HOME environment variable).

  bars         how many bars two tracks overlap when their tempos match (default 8).
  target_lufs  the loudness every track is brought to before mixing, in LUFS (default -14: what streaming services play at).

The file handling, precedence, validation and the `GET`/`PUT /api/settings` routes are
[strata_python.settings](https://github.com/jburnhams/strata-python); this module only declares the app's settings."""

from strata_python.settings import Setting, Settings, number_between, whole_between

SETTINGS = Settings(
    "app",
    [
        Setting("bars", default="8", normalise=whole_between(2, 32)),
        Setting("target_lufs", default="-14", normalise=number_between(-30, -5)),
    ],
)


def bars() -> int:
    """Bars of overlap for a beatmatched hand-over."""
    return int(SETTINGS.get("bars"))


def target_lufs() -> float:
    """The loudness tracks are levelled to."""
    return float(SETTINGS.get("target_lufs"))
