"""The app's records: SQLAlchemy models, migrated by Alembic (`src/app/migrations/`, declared in `src/app/strata-db.toml`).

A `Mix` is one set of tracks joined into one file; a `Track` is an uploaded file with what the analysis found in it. The analysis is
kept as the service's JSON (`strata_python.mix.Analysis.to_json()`), not as columns: the mixer reads it whole, nothing queries into it,
and a better analyser can add fields without a migration. The queue's `jobs` table is here too, so its migrations are ours (analysis
and render run as jobs, which survive a restart and retry). Each model change comes with a reviewed revision (`uv run strata-db
revision -m "..."`); models stay portable (generic types) so the same code runs on the SQLite fallback and the shared Postgres."""

import datetime
from typing import Any

from sqlalchemy import JSON, DateTime, Float, ForeignKey, Integer, MetaData, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, MappedAsDataclass, mapped_column
from strata_python.db import NAMING_CONVENTION
from strata_python.tasks.queue import jobs_table


class Base(MappedAsDataclass, DeclarativeBase):
    # Written out rather than `make_base()`: ty refuses a function's result as a base class.
    metadata = MetaData(naming_convention=NAMING_CONVENTION)


JOBS = jobs_table(Base.metadata)


class Mix(Base):
    """A mix. `state`: draft (tracks being added), rendering, done or failed (`error` says why). `path` is the rendered file once done."""

    __tablename__ = "mixes"
    __table_args__ = {"sqlite_autoincrement": True}  # noqa: RUF012 - SQLAlchemy reads it from the class

    id: Mapped[int] = mapped_column(Integer, primary_key=True, init=False)
    name: Mapped[str] = mapped_column(String(120))
    created: Mapped[datetime.datetime] = mapped_column(DateTime(timezone=True))
    state: Mapped[str] = mapped_column(String(20), default="draft")
    path: Mapped[str | None] = mapped_column(String(500), default=None)
    seconds: Mapped[float | None] = mapped_column(Float, default=None)
    error: Mapped[str | None] = mapped_column(Text, default=None)


class Track(Base):
    """An uploaded file. `state`: analysing, ready (`analysis` is set) or failed (`error`). `position` is its place in the mix, 0 first."""

    __tablename__ = "tracks"
    __table_args__ = {"sqlite_autoincrement": True}  # noqa: RUF012

    id: Mapped[int] = mapped_column(Integer, primary_key=True, init=False)
    mix_id: Mapped[int] = mapped_column(ForeignKey("mixes.id", ondelete="CASCADE"), index=True)
    position: Mapped[int] = mapped_column(Integer)
    filename: Mapped[str] = mapped_column(String(300))
    path: Mapped[str] = mapped_column(String(500))
    size: Mapped[int] = mapped_column(Integer)
    created: Mapped[datetime.datetime] = mapped_column(DateTime(timezone=True))
    state: Mapped[str] = mapped_column(String(20), default="analysing")
    analysis: Mapped[dict[str, Any] | None] = mapped_column(JSON, default=None)
    error: Mapped[str | None] = mapped_column(Text, default=None)
