from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from strata_python.testing import assert_openapi_current

from app.server import app as server_app
from app.server.app import create_app

OPENAPI = Path(__file__).parents[2] / "web" / "openapi.json"


def test_the_committed_schema_is_what_the_server_answers():
    # The web types are generated from this file; a route change without `./app openapi` (then `npm run api-types` in web/) fails here.
    assert_openapi_current(create_app, OPENAPI)


def test_landing_page_and_built_static_index(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, db_env: str):
    monkeypatch.setattr(server_app, "STATIC", str(tmp_path / "no_static"))
    with TestClient(create_app()) as c:
        assert c.get("/api/health").json()["ok"] is True
    static = tmp_path / "static"
    (static / "assets").mkdir(parents=True)
    (static / "index.html").write_text("<h1>built react app</h1>", encoding="utf8")
    monkeypatch.setattr(server_app, "STATIC", str(static))
    with TestClient(create_app()) as c:
        assert c.get("/").text == '<base href="./"><h1>built react app</h1>'
        assert '<base href="../">' in c.get("/mixes/3").text  # one level down: one step back up
        assert c.get("/api/nope").json() == {"detail": "no such endpoint"}


def test_settings_roundtrip(client: TestClient):
    assert client.get("/api/settings").json() == {"bars": "8", "target_lufs": "-14"}
    assert client.put("/api/settings", json={"bars": "1"}).status_code == 400
    assert client.put("/api/settings", json={"bars": "4"}).json()["bars"] == "4"
