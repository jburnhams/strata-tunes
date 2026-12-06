"""The app's business logic: keep uploaded tracks, have them analysed, order them and render one seamless mix.

Functions take the caller's `Session` and commit their own writes, so they read the same from the server, the CLI and a test. The slow
parts (asking strata-models what is in a track; ffmpeg joining them) are queue jobs (`app.jobs`), started by `add_track` and `render`,
so a restart or a failure does not lose an upload. The mixing itself, and what "ordered for mixing" means, is `strata_python.mix`."""

import contextlib
import datetime
import os
import re
import shutil
from typing import Literal, cast

from sqlalchemy import delete as sql_delete
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from strata_python import media
from strata_python.contracts import ApiModel
from strata_python.mix import Analysis, MixError, MixOptions, MixPlan, order_tracks, plan_mix
from strata_python.tasks.queue import Queue

from app import settings
from app.models import Mix, Track

MAX_NAME = 120
AUDIO = (".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".aiff", ".aif", ".wma")


class MixingError(ValueError):
    """Something a person can fix (an empty mix, a file that is not audio): the server answers it as a 400 with the sentence."""


class HandoverOut(ApiModel):
    """How track `index` of the order gives way to the next."""

    index: int
    at: float
    seconds: float
    beatmatched: bool


class TrackOut(ApiModel):
    id: int
    position: int
    filename: str
    size: int
    state: Literal["analysing", "ready", "failed"]
    error: str | None
    duration: float | None
    bpm: float | None
    key: str | None
    lufs: float | None
    energy: float | None
    start_s: float | None
    end_s: float | None
    energy_curve: list[float]

    @classmethod
    def of(cls, t: Track) -> "TrackOut":
        a = t.analysis or {}
        return cls(
            id=t.id, position=t.position, filename=t.filename, size=t.size, state=cast("Literal['analysing', 'ready', 'failed']", t.state),
            error=t.error, duration=a.get("duration"), bpm=a.get("bpm"), key=a.get("key"), lufs=a.get("lufs"),
            energy=a.get("energy"), start_s=a.get("start_s"), end_s=a.get("end_s"), energy_curve=a.get("energy_curve") or [],
        )  # fmt: skip


class MixSummary(ApiModel):
    id: int
    name: str
    created: datetime.datetime
    state: Literal["draft", "rendering", "done", "failed"]
    tracks: int
    seconds: float | None


class MixOut(MixSummary):
    """A mix with its tracks in play order and, once at least two are analysed, the hand-overs the render would make."""

    error: str | None
    track_list: list[TrackOut]
    handovers: list[HandoverOut]
    planned_seconds: float | None


class Deleted(ApiModel):
    deleted: int


def _utc(c: datetime.datetime) -> datetime.datetime:
    return c.replace(tzinfo=datetime.UTC) if c.tzinfo is None else c.astimezone(datetime.UTC)


def home() -> str:
    """Where uploaded files and rendered mixes live (the app's home, outside the checkout)."""
    return settings.SETTINGS.home()


def _count(db: Session, mix_id: int) -> int:
    return db.scalar(select(func.count()).select_from(Track).where(Track.mix_id == mix_id)) or 0


def summary(db: Session, m: Mix) -> MixSummary:
    return MixSummary(
        id=m.id, name=m.name, created=_utc(m.created), state=cast("Literal['draft', 'rendering', 'done', 'failed']", m.state),
        tracks=_count(db, m.id), seconds=m.seconds,
    )  # fmt: skip


def _mix(db: Session, mix_id: int) -> Mix:
    m = db.get(Mix, mix_id)
    if m is None:
        raise KeyError(f"There is no mix {mix_id}.")
    return m


def tracks_of(db: Session, mix_id: int) -> list[Track]:
    return list(db.scalars(select(Track).where(Track.mix_id == mix_id).order_by(Track.position, Track.id)))


def options() -> MixOptions:
    return MixOptions(bars=settings.bars(), target_lufs=settings.target_lufs())


def plan_of(tracks: list[Track]) -> tuple[MixPlan | None, list[Track]]:
    """The plan for the analysed tracks in their order (and those tracks), or None while fewer than two are ready."""
    ready = [t for t in tracks if t.state == "ready" and t.analysis]
    if len(ready) < 2:
        return None, ready
    try:
        return plan_mix([Analysis.from_json(t.analysis or {}) for t in ready], options()), ready
    except MixError:
        return None, ready


def detail(db: Session, mix_id: int) -> MixOut:
    m = _mix(db, mix_id)
    tracks = tracks_of(db, mix_id)
    plan, _ = plan_of(tracks)
    s = summary(db, m)
    return MixOut(
        **s.model_dump(), error=m.error, track_list=[TrackOut.of(t) for t in tracks],
        handovers=[HandoverOut(index=h.index, at=h.at, seconds=h.seconds, beatmatched=h.beatmatched) for h in plan.handovers] if plan else [],
        planned_seconds=plan.duration if plan else None,
    )  # fmt: skip


def everything(db: Session) -> list[MixSummary]:
    return [summary(db, m) for m in db.scalars(select(Mix).order_by(Mix.id.desc()))]


def create(db: Session, name: str | None = None) -> MixSummary:
    now = datetime.datetime.now(datetime.UTC)
    clean = (name or "").strip() or f"Mix of {now:%d %b %Y %H:%M}"
    if len(clean) > MAX_NAME:
        raise MixingError(f"Use at most {MAX_NAME} characters for the name; this is {len(clean)}.")
    m = Mix(name=clean, created=now)
    db.add(m)
    db.commit()
    return summary(db, m)


def rename(db: Session, mix_id: int, name: str) -> MixSummary:
    m = _mix(db, mix_id)
    clean = name.strip()
    if not clean or len(clean) > MAX_NAME:
        raise MixingError(f"Give the mix a name of 1 to {MAX_NAME} characters.")
    m.name = clean
    db.commit()
    return summary(db, m)


def _safe(filename: str) -> str:
    base = os.path.basename(filename.replace("\\", "/")).strip() or "track"
    return re.sub(r"[^\w.\- ()]", "_", base)[:200]


def folder(mix_id: int) -> str:
    return os.path.join(home(), "mixes", str(mix_id))


def add_track(db: Session, queue: Queue, mix_id: int, filename: str, source: str) -> TrackOut:
    """Keep the file at `source` (already written under the mix's folder by the caller, whose job is to stream the upload) as the mix's last track
    and queue its analysis. A file ffprobe cannot read as audio is removed and refused with a sentence."""
    m = _mix(db, mix_id)
    try:
        info = media.probe(source)
        ok = any(s.kind == "audio" for s in info.streams)
    except media.MediaError:
        ok = False
    if not ok:
        os.unlink(source)
        raise MixingError(
            f"{_safe(filename)} is not an audio file this app can read. Upload MP3, WAV, FLAC, M4A or OGG."
        )
    if m.state != "draft":
        os.unlink(source)
        raise MixingError("This mix has been rendered. Start a new mix to add tracks.")
    t = Track(
        mix_id=mix_id, position=_count(db, mix_id), filename=_safe(filename), path=source, size=os.path.getsize(source),
        created=datetime.datetime.now(datetime.UTC),
    )  # fmt: skip
    db.add(t)
    db.commit()
    queue.enqueue("analyse", {"track": t.id}, domain=f"mix:{mix_id}", resources=["analysis"])
    return TrackOut.of(t)


def reanalyse(db: Session, queue: Queue, track_id: int) -> TrackOut:
    t = db.get(Track, track_id)
    if t is None:
        raise KeyError(f"There is no track {track_id}.")
    t.state, t.error = "analysing", None
    db.commit()
    queue.enqueue("analyse", {"track": t.id}, domain=f"mix:{t.mix_id}", resources=["analysis"])
    return TrackOut.of(t)


def remove_track(db: Session, track_id: int) -> TrackOut:
    t = db.get(Track, track_id)
    if t is None:
        raise KeyError(f"There is no track {track_id}.")
    out = TrackOut.of(t)
    mix_id, path = t.mix_id, t.path
    _editable(_mix(db, mix_id))
    db.delete(t)
    db.flush()
    for i, rest in enumerate(tracks_of(db, mix_id)):
        rest.position = i
    db.commit()
    # After the commit, so a failed commit leaves the file the row still names; a file that cannot be removed is only disk left behind.
    if os.path.isfile(path):
        with contextlib.suppress(OSError):
            os.unlink(path)
    return out


def _editable(m: Mix) -> None:
    """Tracks and their order change only while the mix is being put together: a render reads both, and a finished one shows them."""
    if m.state in ("rendering", "done"):
        raise MixingError("This mix is being made or has been made. Start a new mix to change its tracks.")


def set_order(db: Session, mix_id: int, track_ids: list[int]) -> MixOut:
    """Put the tracks in this order (every track of the mix, once)."""
    _editable(_mix(db, mix_id))
    tracks = {t.id: t for t in tracks_of(db, mix_id)}
    if sorted(track_ids) != sorted(tracks):
        raise MixingError("Give every track of the mix exactly once.")
    for i, tid in enumerate(track_ids):
        tracks[tid].position = i
    db.commit()
    return detail(db, mix_id)


def auto_order(db: Session, mix_id: int) -> MixOut:
    """Order the analysed tracks for mixing (tempo, key, energy); tracks still being analysed or failed go last in their old order."""
    tracks = tracks_of(db, mix_id)
    ready = [t for t in tracks if t.state == "ready" and t.analysis]
    if len(ready) < 2:
        raise MixingError("At least two analysed tracks are needed to order a mix.")
    best = order_tracks([Analysis.from_json(t.analysis or {}) for t in ready])
    rest = [t for t in tracks if t not in ready]
    return set_order(db, mix_id, [ready[i].id for i in best] + [t.id for t in rest])


def render(db: Session, queue: Queue, mix_id: int) -> MixSummary:
    m = _mix(db, mix_id)
    plan, _ = plan_of(tracks_of(db, mix_id))
    if plan is None:
        raise MixingError("At least two analysed tracks are needed to make a mix.")
    if m.state == "rendering":
        raise MixingError("This mix is already being made.")
    m.state, m.error = "rendering", None
    db.commit()
    queue.enqueue("render", {"mix": mix_id}, domain=f"mix:{mix_id}", resources=["render"], timeout_s=3600)
    return summary(db, m)


def recover(db: Session, queue: Queue) -> None:
    """Queue again the work that was promised but never queued. A state is committed first and the job added after it (they are
    separate databases connections), so a stop between the two leaves a track `analysing` or a mix `rendering` with no job. `dedupe`
    makes this safe to run at every start: work already queued or running is not added twice."""
    for t in db.scalars(select(Track).where(Track.state == "analysing")):
        queue.enqueue("analyse", {"track": t.id}, domain=f"mix:{t.mix_id}", resources=["analysis"], dedupe=True)
    for m in db.scalars(select(Mix).where(Mix.state == "rendering")):
        queue.enqueue("render", {"mix": m.id}, domain=f"mix:{m.id}", resources=["render"], timeout_s=3600, dedupe=True)


def delete(db: Session, mix_id: int) -> Deleted:
    m = _mix(db, mix_id)
    db.execute(sql_delete(Track).where(Track.mix_id == mix_id))
    db.delete(m)
    db.commit()
    shutil.rmtree(folder(mix_id), ignore_errors=True)
    return Deleted(deleted=mix_id)
