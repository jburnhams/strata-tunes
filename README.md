# strata-tunes

Joins uploaded tracks into one seamless mix. Upload the tracks in the web app; each is analysed (tempo and beat grid, key, loudness, energy) by [strata-models](https://github.com/jburnhams/strata-models), the tracks are ordered so neighbours mix easily (harmonic distance on the Camelot wheel, tempos that can be matched, energy that rises and falls), and the render joins them with beat-matched hand-overs on bar lines (a bass swap, tempo eased across the overlap) or, where the tempos are too far apart, a plain crossfade. Every track is levelled to one loudness first, and nothing in the mix is silent. Built on [strata-python](https://github.com/jburnhams/strata-python) (`strata_python.mix` holds the mixing, so another app can reuse it) and [strata-react](https://github.com/jburnhams/strata-react).

The Python and web layout, test setup and CI come from [python-app-template](https://github.com/jburnhams/python-app-template); the web app reads as well as runs: each screen in `web/src/screens/` opens with the question it answers.

## Quick start

```bash
uv sync                                   # creates .venv from uv.lock (install uv: https://docs.astral.sh/uv/)
uv run app doctor                         # check the environment (ffmpeg and ffprobe must be installed)
(cd web && npm ci && npm run build)       # the web app, built into the server's static folder (Node 26, .nvmrc)
uv run app serve                          # the app on http://127.0.0.1:8360/
```

It needs, at run time: `ffmpeg` and `ffprobe` on the PATH, and a reachable strata-models service (the `music-analysis` role; the address is strata-python's `STRATA_MODELS_URL`). The System page shows what the app can see. Records live in SQLite in the app home unless `STRATA_DB_URL` or `APP_DATABASE_URL` names a database; uploads and finished mixes are files under the app home (`~/.app/mixes/<id>/`). [docs/deploying.md](docs/deploying.md) has the service setup and the shared Postgres.

The flow is: start a mix, add tracks (drop or choose files; MP3, WAV, FLAC, M4A, OGG), wait for each to be analysed, press **Order for mixing** (or leave the order you uploaded), press **Make the mix**, then play it or download the FLAC. Settings: bars of overlap and the loudness every track is brought to.

For hot-reload frontend development, run `./app serve` in one terminal and `cd web && npm run dev` in another (Vite proxies `/api` to `127.0.0.1:8360`).

## Documentation

| Document | What it is |
|---|---|
| [docs/overview.md](docs/overview.md) | The design brief: goals, architecture, layout. |
| [docs/implementation-plan.md](docs/implementation-plan.md) | Milestones and what to build next, in order. |
| [docs/progress.md](docs/progress.md) | The log of what was tried, measured and decided. |
| [AGENTS.md](AGENTS.md) | Repository conventions and commands (for people and coding agents). |

## Tests

```bash
uv sync                                 # runtime + dev dependencies from uv.lock
uv run pytest tests/unit --cov                 # unit tests + coverage (CI gates on fail_under in pyproject.toml)
uv run pytest tests/integration -n auto        # CLI and HTTP API end-to-end
uv run pytest tests/unit --pg                  # the unit suite on a throwaway Postgres (needs Postgres installed)
uv run strata-db check                         # the migrations match the models
scripts/check                           # the whole gate (strata-check from strata-python): lockfile, ruff lint + format, pyright strict, ty, unit tests + coverage
cd web && npm run lint                  # Vite+: Oxfmt check, then Oxlint with type information (vp check)
cd web && npm run api-types:check       # api.generated.ts matches web/openapi.json
cd web && npm run test:coverage:gate    # web unit + jsdom integration tests against coverage-floor.json
cd web && npm run storybook             # every screen in every server state, on :6006
cd web && npm run test:visual           # build the app and Storybook, then screenshot both light and dark against tests/visual/baselines/
```

The web app needs Node 26 (`.nvmrc`). The visual suite needs the Chromium of the pinned Playwright: `cd web && npx playwright install chromium`. Write baselines on Linux in that Chromium (as CI does); look at the diffs in `web/tests/visual/output/` before accepting any.

See [tests/README.md](tests/README.md) and [web/tests/README.md](web/tests/README.md) for the test layout, hermetic fixtures, and file-ownership conventions.
