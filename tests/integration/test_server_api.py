"""The real server: the app under uvicorn on a loopback port (the plugin's `live_app`), answering real HTTP requests over the SQLite fallback
database in the test's home folder: a mix is started, a real audio file is uploaded as the request body, and the analysis (the fake strata-models
service answers it over real HTTP too) and the queue run on the server's own worker."""

import json
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from strata_python import media
from strata_python.testing import FakeModels


@pytest.fixture
def server(live_app: Callable[[FastAPI], AbstractContextManager[str]], fake_models: FakeModels) -> Iterator[str]:
    from app.server.app import create_app

    fake_models.results["music-analysis"] = lambda params: {
        "duration": 20.0, "bpm": 120.0, "beats": [], "downbeats": [0.5 + 2 * k for k in range(9)], "steady": True, "key": "8A",
        "key_confidence": 0.9, "lufs": -12.0, "energy": 0.5, "energy_curve": [0.5] * 20, "start_s": 0.2, "end_s": 19.5,
    }  # fmt: skip
    with live_app(create_app()) as base:
        yield base


def call(base: str, method: str, path: str, body: object = None, raw: bytes | None = None) -> tuple[int, Any]:
    data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
    ctype = "application/octet-stream" if raw is not None else "application/json"
    req = urllib.request.Request(base + path, data=data, method=method, headers={"Content-Type": ctype})  # noqa: S310 - loopback
    try:
        with urllib.request.urlopen(req, timeout=20) as r:  # noqa: S310 - loopback
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def wait(base: str, mix: int, done: Callable[[dict[str, Any]], bool]) -> dict[str, Any]:
    for _ in range(80):
        d = call(base, "GET", f"/api/mixes/{mix}")[1]
        if done(d):
            return d
        time.sleep(0.25)
    raise AssertionError(f"timed out: {d}")


def test_two_uploaded_tracks_become_one_mix_over_http(server: str, tmp_path: Path):
    status, health = call(server, "GET", "/api/health")
    assert (status, health["ok"], health["version"]) == (200, True, "0.1.0")
    mix = call(server, "POST", "/api/mixes", {"name": "Live"})[1]
    for i, hz in enumerate((220, 330)):
        wav = tmp_path / f"t{i}.wav"
        media.ffmpeg(["-f", "lavfi", "-i", f"sine=f={hz}:d=20:r=44100", "-ac", "2", wav])
        assert call(server, "PUT", f"/api/mixes/{mix['id']}/tracks?filename=t{i}.wav", raw=wav.read_bytes())[0] == 200
    assert call(server, "PUT", f"/api/mixes/{mix['id']}/tracks?filename=x.txt", raw=b"not audio")[0] == 400
    d = wait(server, mix["id"], lambda d: all(t["state"] == "ready" for t in d["track_list"]))
    assert [t["bpm"] for t in d["track_list"]] == [120.0, 120.0]
    assert call(server, "POST", f"/api/mixes/{mix['id']}/render")[1]["state"] == "rendering"
    d = wait(server, mix["id"], lambda d: d["state"] in ("done", "failed"))
    assert d["state"] == "done", d
    with urllib.request.urlopen(f"{server}/api/mixes/{mix['id']}/audio", timeout=20) as r:  # noqa: S310 - loopback
        assert (r.status, r.read(4)) == (200, b"fLaC")
