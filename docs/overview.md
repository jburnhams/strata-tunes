# Design brief

## 1. Goal

Turn a pile of uploaded tracks into one seamless auto-DJ mix: no silence, hand-overs on the beat where tempos allow, a crossfade where they do not. The analysis (tempo, beats, key, loudness, energy) runs in strata-models; the planning and the ffmpeg render are `strata_python.mix`, shared with any other strata app; this repo is the records, the routes and the screens. The build, test, coverage-gate and CI setup is the python-app-template one.

## 2. Architecture

- **Python CLI and HTTP server (`src/app/`)**:
  Everything shared (settings files, the web server's common routes and error answers, the CLI's common commands, the database plumbing, the test fixtures and the gate) is [strata-python](https://github.com/jburnhams/strata-python); this package is the app's own declarations and logic.
  - `cli.py`: the shared commands (`doctor`, `set`, `serve`, `openapi`); the app has none of its own.
  - `server/app.py`: FastAPI application: strata-python's health, settings, system and docs routes, the mix routes (`/api/mixes`, `/api/tracks`; an upload is the request body streamed to disk), and the built React app at every other path. The job queue and its worker start on the first request that needs them.
  - `settings.py`: `bars` (overlap) and `target_lufs`.
  - `models.py`, `migrations/`, `strata-db.toml`, `db.py`: `Mix` and `Track` (the analysis is one JSON column) and the queue's job table.
  - `mixes.py`: the business logic: create, upload, order (`strata_python.mix.order_tracks`), plan (`plan_mix`), and the typed answers (`MixOut`, `TrackOut`, handovers described in words).
  - `jobs.py`: the two queued jobs. `analyse` asks strata-models (`music_analysis`) and stores the result, or the sentence that says why the track cannot be mixed; `render` plans the mix and runs ffmpeg, reporting progress.
  - `system.py`: the app's own numbers on the shared System page (mixes, tracks, size of its home).
- **React frontend (`web/`)**, built on [strata-react](https://github.com/jburnhams/strata-react) (components, UX patterns, the token contract and the testing and screenshot tooling):
  - React 19, TypeScript, Vite 8, Tailwind CSS v4 with Strata's token contract (Tailwind's stock colours, sizes and radii do not compile), a palette generated from the subject (`web/src/styles/`), bundled faces.
  - React Router with real paths (`web/src/routes.tsx`, one tree shared by the app, the tests and the stories); URL state for sort and tabs. The server answers every page path with the app and a relative `<base>`, so one build works at `/` or behind a reverse proxy at `/<subpath>/` (`web.add_web` on the server, strata-react's `appBase()` and `createTypedApi` in the browser).
  - Types from the server: `./app openapi` writes `web/openapi.json`, strata-react's `strata-api-types` writes `web/src/api.generated.ts`, and `createTypedApi<paths>()` checks every path, parameter, body and answer against it.
  - Server data through TanStack Query (`useLoad`, `useInfiniteLoad` with `apiPage`), shown through `DataView`/`InfiniteList` so loading, empty and error states cannot be left out; writes through `useAsyncAction` with `validate` for field messages.
  - Vite+ (`vp`) runs the web toolchain: Oxfmt formats and Oxlint (with type information) lints the web code, Vite 8 builds it and Vitest tests it. Its `vite`, `vitest` and `vite-plus` pins are npm `overrides` written by `vp migrate`.
  - MSW handlers for every endpoint (`web/src/mocks/`) serve the jsdom tests, Storybook and the visual suite.
  - `npm run build` outputs directly to `src/app/server/static/`.

## 3. Principles

- **Hermetic tests by default**: every test run gets an isolated home and data directory outside `tmp_path`, stripped environment overrides, and a socket guard that blocks outbound network calls.
- **Two-tier test suites**: fast unit tests (`tests/unit/`, `web/tests/unit/`) and end-to-end integration tests (`tests/integration/`, `web/tests/integration/`), with clear file ownership so parallel agent branches never conflict.
- **Ratcheting coverage floors**: Python unit coverage (`fail_under` in `pyproject.toml`) and web combined coverage (`web/coverage-floor.json`) only ratchet up.
