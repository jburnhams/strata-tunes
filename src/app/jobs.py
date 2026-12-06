"""The two jobs the app runs outside a request, on strata-python's durable queue (so a restart or a failed call retries instead of losing the
upload): `analyse` asks strata-models what is in a track (its `music-analysis` role) and keeps the answer; `render` joins a mix's analysed tracks
with `strata_python.mix`. They run on the server's threads (`Worker(isolate=False)`) and read the database through `ENGINE`, which the server
sets when it starts the worker; a test sets it to its own."""

import os
from typing import Any

from sqlalchemy import Engine
from sqlalchemy.orm import Session
from strata_python import media
from strata_python.clients import models as sm
from strata_python.mix import MixError
from strata_python.mix import render as render_mix
from strata_python.tasks.progress import report_progress
from strata_python.tasks.queue import Job

from app import mixes
from app.models import Mix, Track

APP_NAME = "strata-tunes"
ENGINE: list[Engine] = []


def analyse(job: Job) -> dict[str, Any]:
    """Analyse one track. The service being down or the file unreadable fails the job; the queue retries a failure with a backoff, and the
    track shows `failed` with the sentence once the retries run out."""
    with Session(ENGINE[0]) as db:
        t = db.get(Track, int(job.options["track"]))
        if t is None:  # removed while it waited
            return {"skipped": True}
        path = t.path
    try:
        found = sm.MusicAnalysis.from_json(sm.music_analysis(path, app=APP_NAME, priority="normal"))
        found.to_analysis()  # a track with no tempo cannot be mixed: say so now, not at the render
    except (MixError, sm.JobFailed, sm.Unavailable) as e:
        _fail(t.id, str(e))
        raise
    with Session(ENGINE[0]) as db:
        t = db.get(Track, int(job.options["track"]))
        if t is not None:
            t.analysis, t.state, t.error = found.raw, "ready", None
            db.commit()
    return {"bpm": found.bpm, "key": found.key}


def _fail(track_id: int, message: str) -> None:
    with Session(ENGINE[0]) as db:
        t = db.get(Track, track_id)
        if t is not None:
            t.state, t.error = "failed", message
            db.commit()


def render(job: Job) -> dict[str, Any]:
    """Plan and render one mix. Any failure, not only a refused plan or ffmpeg, leaves the mix `failed` with its reason (never stuck in
    `rendering`, which refuses a new attempt); the exception still goes on so the queue retries."""
    mix_id = int(job.options["mix"])
    try:
        return _render(mix_id)
    except Exception as e:
        _fail_mix(mix_id, str(e) or type(e).__name__)
        raise


def _fail_mix(mix_id: int, message: str) -> None:
    with Session(ENGINE[0]) as db:
        m = db.get(Mix, mix_id)
        if m is not None:
            m.state, m.error = "failed", message
            db.commit()


def _render(mix_id: int) -> dict[str, Any]:
    with Session(ENGINE[0]) as db:
        m = db.get(Mix, mix_id)
        if m is None:
            return {"skipped": True}
        plan, ready = mixes.plan_of(mixes.tracks_of(db, mix_id))
        opts = mixes.options()
        paths = [t.path for t in ready]
    out = os.path.join(mixes.folder(mix_id), "mix.flac")
    if plan is None:
        raise MixError("At least two analysed tracks are needed to make a mix.")
    render_mix(plan, paths, out, options=opts, progress=lambda s: report_progress(s, plan.duration, "Joining tracks"))
    seconds = media.duration(out)
    with Session(ENGINE[0]) as db:
        m = db.get(Mix, mix_id)
        if m is not None:
            m.state, m.path, m.seconds, m.error = "done", out, seconds, None
            db.commit()
    return {"seconds": seconds}


HANDLERS = {"analyse": analyse, "render": render}
