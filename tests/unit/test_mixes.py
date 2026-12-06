"""The mix flow on real files, a real database and real ffmpeg: upload tracks (generated tones), have the fake strata-models service describe them,
order them, render, and listen with silencedetect for gaps. The queue is stepped in the test's own thread (`jobs.ENGINE` is the test database)."""

import re
import subprocess
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from strata_python import media
from strata_python.tasks.queue import Queue
from strata_python.testing import FakeModels

from app import jobs, mixes
from app.models import JOBS

TONES = {"slow.wav": (110, 90.0, "8A", 0.2), "mid.wav": (220, 120.0, "8B", 0.5), "fast.wav": (330, 122.0, "9A", 0.9)}


def analysis(bpm: float, key: str, energy: float, seconds: float = 40.0) -> dict[str, object]:
    bar = 4 * 60 / bpm
    return {
        "duration": seconds, "bpm": bpm, "beats": [], "downbeats": [0.5 + k * bar for k in range(int((seconds - 2) / bar))],
        "steady": True, "key": key, "key_confidence": 0.8, "lufs": -12.0, "energy": energy, "energy_curve": [energy] * 40,
        "start_s": 0.3, "end_s": seconds - 0.5,
    }  # fmt: skip


@pytest.fixture
def service(fake_models: FakeModels) -> FakeModels:
    def answer(params: dict[str, object]) -> dict[str, object]:
        bpm, key, energy = next((v[1], v[2], v[3]) for k, v in TONES.items() if str(params["path"]).endswith(k))
        return analysis(bpm, key, energy)

    fake_models.results["music-analysis"] = answer
    return fake_models


@pytest.fixture
def queue(db_engine: Engine) -> Iterator[Queue]:
    jobs.ENGINE[:] = [db_engine]
    yield Queue(db_engine, JOBS)
    jobs.ENGINE.clear()


def tone(path: Path, hz: int, seconds: float = 40.0) -> Path:
    media.ffmpeg(["-f", "lavfi", "-i", f"sine=f={hz}:d={seconds}:r=44100", "-ac", "2", path])
    return path


def silences(path: str) -> list[str]:
    p = subprocess.run(
        [media.tool("ffmpeg"), "-nostdin", "-i", path, "-af", "silencedetect=n=-50dB:d=0.2", "-f", "null", "-"],
        capture_output=True, text=True, check=True,
    )  # fmt: skip
    return re.findall(r"silence_start: [\d.]+", p.stderr)


def upload(db, queue: Queue, mix_id: int, tmp_path: Path, name: str) -> mixes.TrackOut:
    src = tone(tmp_path / f"in-{name}", TONES[name][0])
    kept = Path(mixes.folder(mix_id)) / name
    kept.parent.mkdir(parents=True, exist_ok=True)
    kept.write_bytes(src.read_bytes())
    return mixes.add_track(db, queue, mix_id, name, str(kept))


def test_upload_analyse_order_render_and_no_silence(db_session, queue: Queue, service: FakeModels, tmp_path: Path):
    mix = mixes.create(db_session, "  Friday  ")
    assert mix.name == "Friday"
    for name in ("fast.wav", "slow.wav", "mid.wav"):
        assert upload(db_session, queue, mix.id, tmp_path, name).state == "analysing"
    for _ in range(3):
        assert queue.step(jobs.HANDLERS)
    d = mixes.detail(db_session, mix.id)
    assert [t.state for t in d.track_list] == ["ready"] * 3
    assert [t.filename for t in d.track_list] == ["fast.wav", "slow.wav", "mid.wav"]
    assert d.track_list[0].bpm == 122.0
    assert d.handovers
    assert d.planned_seconds

    ordered = mixes.auto_order(db_session, mix.id)
    names = [t.filename for t in ordered.track_list]
    assert names[0] == "slow.wav"  # the calmest opens; 120 and 122 BPM sit together
    assert {names[1], names[2]} == {"mid.wav", "fast.wav"}
    assert any(h.beatmatched for h in ordered.handovers)

    assert mixes.render(db_session, queue, mix.id).state == "rendering"
    with pytest.raises(mixes.MixingError, match="already being made"):
        mixes.render(db_session, queue, mix.id)
    assert queue.step(jobs.HANDLERS)
    done = mixes.detail(db_session, mix.id)
    assert done.state == "done"
    assert done.seconds == pytest.approx(ordered.planned_seconds, abs=0.5)
    path = next(m for m in [db_session.get(mixes.Mix, mix.id)] if m).path
    assert path
    assert [
        t for t in silences(path) if float(t.split(": ")[1]) < done.seconds - 6
    ] == []  # the last seconds are the fade out


def test_refusals_and_housekeeping(db_session, queue: Queue, service: FakeModels, tmp_path: Path):
    mix = mixes.create(db_session)
    assert mix.name.startswith("Mix of ")
    with pytest.raises(mixes.MixingError, match="at most 120"):
        mixes.create(db_session, "x" * 121)
    with pytest.raises(mixes.MixingError, match="1 to 120"):
        mixes.rename(db_session, mix.id, "  ")
    assert mixes.rename(db_session, mix.id, "Late").name == "Late"
    with pytest.raises(KeyError, match="no mix 99"):
        mixes.detail(db_session, 99)

    junk = Path(mixes.folder(mix.id)) / "notes.txt"
    junk.parent.mkdir(parents=True, exist_ok=True)
    junk.write_text("not audio")
    with pytest.raises(mixes.MixingError, match="not an audio file"):
        mixes.add_track(db_session, queue, mix.id, "notes.txt", str(junk))
    assert not junk.exists()

    a = upload(db_session, queue, mix.id, tmp_path, "mid.wav")
    b = upload(db_session, queue, mix.id, tmp_path, "fast.wav")
    with pytest.raises(mixes.MixingError, match="At least two analysed"):
        mixes.auto_order(db_session, mix.id)
    with pytest.raises(mixes.MixingError, match="At least two analysed"):
        mixes.render(db_session, queue, mix.id)
    with pytest.raises(mixes.MixingError, match="every track"):
        mixes.set_order(db_session, mix.id, [a.id])
    assert [t.id for t in mixes.set_order(db_session, mix.id, [b.id, a.id]).track_list] == [b.id, a.id]

    assert mixes.remove_track(db_session, b.id).filename == "fast.wav"
    assert [t.position for t in mixes.detail(db_session, mix.id).track_list] == [0]
    with pytest.raises(KeyError, match="no track"):
        mixes.remove_track(db_session, b.id)
    with pytest.raises(KeyError, match="no track"):
        mixes.reanalyse(db_session, queue, b.id)
    assert mixes.reanalyse(db_session, queue, a.id).state == "analysing"
    assert mixes.delete(db_session, mix.id).deleted == mix.id
    assert not Path(mixes.folder(mix.id)).exists()
    assert mixes.everything(db_session) == []


def test_a_track_with_no_tempo_fails_with_the_reason(db_session, queue: Queue, service: FakeModels, tmp_path: Path):
    service.results["music-analysis"] = lambda params: {**analysis(120, "8A", 0.5), "bpm": None, "downbeats": []}
    mix = mixes.create(db_session)
    t = upload(db_session, queue, mix.id, tmp_path, "mid.wav")
    queue.step(jobs.HANDLERS)
    db_session.expire_all()
    got = mixes.detail(db_session, mix.id).track_list[0]
    assert (got.id, got.state) == (t.id, "failed")
    assert got.error
    assert "no steady beat" in got.error


def test_a_render_that_cannot_join_says_why(db_session, queue: Queue, service: FakeModels, tmp_path: Path):
    mix = mixes.create(db_session)
    for name in ("mid.wav", "fast.wav"):
        upload(db_session, queue, mix.id, tmp_path, name)
    queue.step(jobs.HANDLERS)
    queue.step(jobs.HANDLERS)
    mixes.render(db_session, queue, mix.id)
    for t in mixes.tracks_of(db_session, mix.id):
        Path(t.path).write_bytes(b"gone bad")
    queue.step(jobs.HANDLERS)
    db_session.expire_all()
    d = mixes.detail(db_session, mix.id)
    assert d.state == "failed"
    assert d.error


def test_the_api_end_to_end(client: TestClient, service: FakeModels, tmp_path: Path):
    mix = client.post("/api/mixes", json={"name": "API"}).json()
    for name in ("mid.wav", "fast.wav"):
        body = tone(tmp_path / name, TONES[name][0]).read_bytes()
        r = client.put(f"/api/mixes/{mix['id']}/tracks", params={"filename": name}, content=body)
        assert r.status_code == 200, r.text
    assert client.put(f"/api/mixes/{mix['id']}/tracks", params={"filename": "e.wav"}, content=b"").status_code == 400
    assert client.put("/api/mixes/99/tracks", params={"filename": "e.wav"}, content=b"x").status_code == 404

    import time

    for _ in range(40):  # the server's own worker polls once a second
        d = client.get(f"/api/mixes/{mix['id']}").json()
        if all(t["state"] == "ready" for t in d["track_list"]):
            break
        time.sleep(0.5)
    assert [t["state"] for t in d["track_list"]] == ["ready", "ready"]
    assert client.post(f"/api/mixes/{mix['id']}/order/auto").status_code == 200
    assert client.post(f"/api/mixes/{mix['id']}/render").json()["state"] == "rendering"
    for _ in range(60):
        d = client.get(f"/api/mixes/{mix['id']}").json()
        if d["state"] in ("done", "failed"):
            break
        time.sleep(0.5)
    assert d["state"] == "done", d
    audio = client.get(f"/api/mixes/{mix['id']}/audio")
    assert audio.status_code == 200
    assert audio.content[:4] == b"fLaC"
    first = d["track_list"][0]["id"]
    assert client.get(f"/api/tracks/{first}/audio").status_code == 200
    assert client.get("/api/system").json()["tracks"] == 2
    assert client.get("/api/jobs/counts").status_code == 200
    assert client.delete(f"/api/tracks/{first}").status_code == 400  # a made mix keeps its tracks
    assert client.delete(f"/api/mixes/{mix['id']}").json() == {"deleted": mix["id"]}
    assert client.get(f"/api/mixes/{mix['id']}/audio").status_code == 404


def test_the_api_refusals_and_the_rest_of_its_routes(
    client: TestClient, service: FakeModels, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    from app.server import app as server_app

    mix = client.post("/api/mixes", json={"name": "Rest"}).json()
    assert [m["name"] for m in client.get("/api/mixes").json()] == ["Rest"]
    assert client.patch(f"/api/mixes/{mix['id']}", json={"name": "Renamed"}).json()["name"] == "Renamed"
    assert client.put(f"/api/mixes/{mix['id']}/order", json={"track_ids": []}).json()["track_list"] == []

    monkeypatch.setattr(server_app, "MAX_UPLOAD", 10)
    big = client.put(f"/api/mixes/{mix['id']}/tracks", params={"filename": "big.wav"}, content=b"x" * 100)
    assert (big.status_code, "over 1 GB" in big.json()["detail"]) == (400, True)
    assert list(Path(mixes.folder(mix["id"])).iterdir()) == []  # the partial file is not kept

    assert client.post("/api/tracks/99/analyse").status_code == 404
    assert client.get("/api/tracks/99/audio").status_code == 404


def test_a_finished_mix_takes_no_more_tracks(db_session, queue: Queue, service: FakeModels, tmp_path: Path):
    mix = mixes.create(db_session)
    for name in ("mid.wav", "fast.wav"):
        upload(db_session, queue, mix.id, tmp_path, name)
    queue.step(jobs.HANDLERS)
    queue.step(jobs.HANDLERS)
    mixes.render(db_session, queue, mix.id)
    with pytest.raises(mixes.MixingError, match="has been rendered"):
        upload(db_session, queue, mix.id, tmp_path, "slow.wav")


def test_jobs_for_rows_that_are_gone_are_skipped(db_session, queue: Queue, service: FakeModels, tmp_path: Path):
    gone = mixes.create(db_session)
    t = upload(db_session, queue, gone.id, tmp_path, "mid.wav")
    mixes.remove_track(db_session, t.id)
    queue.step(jobs.HANDLERS)  # the analysis of a removed track

    mix = mixes.create(db_session)
    for name in ("mid.wav", "fast.wav"):
        upload(db_session, queue, mix.id, tmp_path, name)
    queue.step(jobs.HANDLERS)
    queue.step(jobs.HANDLERS)
    mixes.render(db_session, queue, mix.id)
    mixes.delete(db_session, mix.id)
    queue.step(jobs.HANDLERS)  # the render of a deleted mix

    again = mixes.create(db_session)
    first = upload(db_session, queue, again.id, tmp_path, "mid.wav")
    upload(db_session, queue, again.id, tmp_path, "fast.wav")
    queue.step(jobs.HANDLERS)
    queue.step(jobs.HANDLERS)
    mixes.render(db_session, queue, again.id)
    db_session.delete(
        db_session.get(mixes.Track, first.id)
    )  # one track left by the time the render runs (the API refuses this edit)
    db_session.commit()
    queue.step(jobs.HANDLERS)
    db_session.expire_all()
    assert mixes.detail(db_session, again.id).state == "failed"
    assert "At least two" in (mixes.detail(db_session, again.id).error or "")


def test_the_cli_session_opens_the_migrated_database(db_env: str):
    from sqlalchemy import text

    from app import db

    with db.session() as s:
        assert s.execute(text("select count(*) from mixes")).scalar() == 0


def test_tracks_and_order_are_fixed_while_a_mix_is_being_made(
    db_session, queue: Queue, service: FakeModels, tmp_path: Path
):
    mix = mixes.create(db_session)
    ids = [upload(db_session, queue, mix.id, tmp_path, n).id for n in ("mid.wav", "fast.wav")]
    queue.step(jobs.HANDLERS)
    queue.step(jobs.HANDLERS)
    mixes.render(db_session, queue, mix.id)
    with pytest.raises(mixes.MixingError, match="being made"):
        mixes.remove_track(db_session, ids[0])
    with pytest.raises(mixes.MixingError, match="being made"):
        mixes.set_order(db_session, mix.id, ids[::-1])
    assert Path(mixes.tracks_of(db_session, mix.id)[0].path).exists()  # the render's input is untouched


def test_recover_queues_work_that_was_promised_but_not_queued_and_only_once(
    db_session, queue: Queue, service: FakeModels, tmp_path: Path
):
    mix = mixes.create(db_session)
    for n in ("mid.wav", "fast.wav"):
        upload(db_session, queue, mix.id, tmp_path, n)
    queue.step(jobs.HANDLERS)
    queue.step(jobs.HANDLERS)
    mixes.render(db_session, queue, mix.id)
    queue.step(jobs.HANDLERS)  # rendered
    lost = mixes.create(db_session)
    t = upload(db_session, queue, lost.id, tmp_path, "slow.wav")
    queue.step(jobs.HANDLERS)  # analysed; now pretend the stop came between the state and the job
    row = db_session.get(mixes.Track, t.id)
    assert row is not None
    row.state = "analysing"
    db_session.commit()
    mixes.recover(db_session, queue)
    mixes.recover(db_session, queue)  # a second start adds nothing
    queue.step(jobs.HANDLERS)
    db_session.expire_all()
    assert mixes.detail(db_session, lost.id).track_list[0].state == "ready"


def test_a_render_that_dies_unexpectedly_still_leaves_the_mix_failed(
    db_session, queue: Queue, service: FakeModels, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    mix = mixes.create(db_session)
    for n in ("mid.wav", "fast.wav"):
        upload(db_session, queue, mix.id, tmp_path, n)
    queue.step(jobs.HANDLERS)
    queue.step(jobs.HANDLERS)
    mixes.render(db_session, queue, mix.id)
    monkeypatch.setattr(jobs.media, "duration", lambda p: (_ for _ in ()).throw(RuntimeError("disk went away")))
    queue.step(jobs.HANDLERS)
    db_session.expire_all()
    d = mixes.detail(db_session, mix.id)
    assert (d.state, d.error) == ("failed", "disk went away")
