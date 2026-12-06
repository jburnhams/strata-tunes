"""The application server: `./app serve` starts the FastAPI backend and serves the built React app.

    ./app serve [--host 127.0.0.1] [--port 8360]

From strata-python: GET /api/health, GET and PUT /api/settings, GET /api/system, /api/docs, /api/openapi.json, GET /api/jobs (the queue the
analysis and render run on), the error answers ({detail, payload}) and the web app's pages. This app's own routes:

    GET  /api/mixes                       every mix, newest first
    POST /api/mixes {name?}               start one
    GET  /api/mixes/{id}                  the mix: tracks in play order, what the analysis found, the planned hand-overs
    PATCH /api/mixes/{id} {name}          rename
    DELETE /api/mixes/{id}                remove it, its files and its tracks
    PUT  /api/mixes/{id}/tracks?filename= the file as the request body (streamed to disk): kept, and queued for analysis
    PUT  /api/mixes/{id}/order {track_ids} a play order chosen by hand;  POST .../order/auto: the order that mixes best
    POST /api/mixes/{id}/render           queue the render;  GET .../audio: the finished file (Range requests, for the player)
    DELETE /api/tracks/{id};  POST /api/tracks/{id}/analyse (try again);  GET /api/tracks/{id}/audio (the original)

Every other path serves the web app. The routes are typed, so `./app openapi` writes `web/openapi.json` and the web types come from it."""

import contextlib
import os
import uuid
from collections.abc import AsyncGenerator, Sequence
from typing import Annotated, Any

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session
from strata_python import web
from strata_python.db.web import DbSession, add_database
from strata_python.tasks.queue import Queue, Worker
from strata_python.tasks.web import add_jobs

from app import __version__, db, jobs, mixes, settings, system
from app.models import JOBS, Mix, Track

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")
LANDING = os.path.join(HERE, "landing.html")
COMMIT = web.source_commit(__file__)  # None when installed from a wheel
MAX_UPLOAD = 1 << 30  # 1 GiB a file


class MixIn(BaseModel):
    name: str | None = None


class OrderIn(BaseModel):
    track_ids: list[int]


def create_app() -> FastAPI:
    app = web.base_app("strata-tunes", __version__, settings.SETTINGS, commit=COMMIT)
    web.add_error_handlers(app)
    # Opened and migrated on the first request that needs it, so a server nobody uses makes no database.
    records = add_database(app, db.PROJECT, default=db.default_url)
    queue: dict[str, Queue] = {}
    worker: list[Worker] = []

    def the_queue() -> Queue:
        """The job queue on the app's database, with its worker started on first use (the database is opened lazily, so this cannot happen at import)."""
        if "q" not in queue:
            engine = records.engine()
            jobs.ENGINE[:] = [engine]
            queue["q"] = Queue(engine, JOBS)
            worker.append(Worker(queue["q"], jobs.HANDLERS, concurrency=2, isolate=False).start())
        return queue["q"]

    inner = app.router.lifespan_context

    @contextlib.asynccontextmanager
    async def lifespan(a: Any) -> AsyncGenerator[Any]:
        try:
            async with inner(a) as state:
                # The worker starts with the service, not with the first request that happens to need it, so work queued before a restart
                # (and any promised but never queued) resumes at once.
                with Session(records.engine()) as s:
                    mixes.recover(s, the_queue())
                yield state
        finally:
            for w in worker:
                w.stop()

    app.router.lifespan_context = lifespan
    add_jobs(app, the_queue)

    def numbers() -> system.AppNumbers:
        with Session(records.engine()) as s:
            m, t = len(mixes.everything(s)), s.query(Track).count()
        return system.AppNumbers(mixes=m, tracks=t, home_bytes=system.folder_bytes(settings.SETTINGS.home()))

    web.add_system(app, __version__, commit=COMMIT, folders={"home": settings.SETTINGS.home}, extra=numbers)

    @app.get("/api/mixes")
    def get_mixes(s: DbSession) -> list[mixes.MixSummary]:
        return mixes.everything(s)

    @app.post("/api/mixes")
    def post_mix(b: MixIn, s: DbSession) -> mixes.MixSummary:
        return mixes.create(s, b.name)

    @app.get("/api/mixes/{mix_id}")
    def get_mix(mix_id: int, s: DbSession) -> mixes.MixOut:
        return mixes.detail(s, mix_id)

    @app.patch("/api/mixes/{mix_id}")
    def patch_mix(mix_id: int, b: MixIn, s: DbSession) -> mixes.MixSummary:
        return mixes.rename(s, mix_id, b.name or "")

    @app.delete("/api/mixes/{mix_id}")
    def delete_mix(mix_id: int, s: DbSession) -> mixes.Deleted:
        return mixes.delete(s, mix_id)

    @app.put(
        "/api/mixes/{mix_id}/tracks",
        # The body is the file itself, read from the request stream: say so in the schema, so the web types take a Blob.
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}},
            }
        },
    )
    async def put_track(
        mix_id: int, request: Request, s: DbSession, filename: Annotated[str, Query(max_length=300)]
    ) -> mixes.TrackOut:
        if s.get(Mix, mix_id) is None:
            raise KeyError(f"There is no mix {mix_id}.")
        folder = mixes.folder(mix_id)
        os.makedirs(folder, exist_ok=True)
        target = os.path.join(folder, f"{uuid.uuid4().hex}-{mixes._safe(filename)}")  # pyright: ignore[reportPrivateUsage]
        size = 0
        try:
            with open(target, "wb") as f:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MAX_UPLOAD:
                        raise mixes.MixingError("That file is over 1 GB; upload a shorter one.")
                    f.write(chunk)
        except BaseException:
            if os.path.exists(target):
                os.unlink(target)
            raise
        if size == 0:
            os.unlink(target)
            raise mixes.MixingError("That file is empty.")
        # ffprobe and the database write block, so they run in a thread; the event loop keeps serving other requests.
        return await run_in_threadpool(mixes.add_track, s, the_queue(), mix_id, filename, target)

    @app.put("/api/mixes/{mix_id}/order")
    def put_order(mix_id: int, b: OrderIn, s: DbSession) -> mixes.MixOut:
        return mixes.set_order(s, mix_id, b.track_ids)

    @app.post("/api/mixes/{mix_id}/order/auto")
    def post_auto_order(mix_id: int, s: DbSession) -> mixes.MixOut:
        return mixes.auto_order(s, mix_id)

    @app.post("/api/mixes/{mix_id}/render")
    def post_render(mix_id: int, s: DbSession) -> mixes.MixSummary:
        return mixes.render(s, the_queue(), mix_id)

    @app.get("/api/mixes/{mix_id}/audio")
    def get_mix_audio(mix_id: int, s: DbSession) -> FileResponse:
        m = s.get(Mix, mix_id)
        if m is None or not m.path or not os.path.isfile(m.path):
            raise HTTPException(404, "This mix has not been made yet.")
        return FileResponse(m.path, media_type="audio/flac", filename=f"{m.name}.flac")

    @app.delete("/api/tracks/{track_id}")
    def delete_track(track_id: int, s: DbSession) -> mixes.TrackOut:
        return mixes.remove_track(s, track_id)

    @app.post("/api/tracks/{track_id}/analyse")
    def post_analyse(track_id: int, s: DbSession) -> mixes.TrackOut:
        return mixes.reanalyse(s, the_queue(), track_id)

    @app.get("/api/tracks/{track_id}/audio")
    def get_track_audio(track_id: int, s: DbSession) -> FileResponse:
        t = s.get(Track, track_id)
        if t is None or not os.path.isfile(t.path):
            raise HTTPException(404, "There is no such track.")
        return FileResponse(t.path, filename=t.filename)

    web.add_web(app, STATIC, LANDING)  # last: its catch-all serves the web app at every other path
    return app


def main(argv: Sequence[str] | None = None) -> None:
    web.serve(create_app(), argv, default_port=8360, banner=f"settings and records: {settings.SETTINGS.home()}")
