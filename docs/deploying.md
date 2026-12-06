# Deploying

The app is one process: `uv run app serve` (FastAPI plus the built React app). Run it however you run long-lived services; [deploy/app.service](../deploy/app.service) is a systemd user-unit example.

The app sends strata-models the absolute path of each uploaded track, not the file, so strata-models must run on the same machine (or see the app home at the same path). Besides the process itself, this app needs `ffmpeg` and `ffprobe` on the service's PATH and a strata-models service it can reach (`STRATA_MODELS_URL`, default as in strata-python's README) with the `music-analysis` role installed (`setup_worker_venv.sh music-beat-this` there for the learned beat tracker; the default `music-classic` needs only numpy and ffmpeg). Uploads and mixes are files under the app home, so give it a disk with room for them.

1. Build the web app once per checkout: `cd web && npm ci && npm run build` (writes into `src/app/server/static/`).
2. `uv sync --locked --no-dev` installs the runtime dependencies only.
3. Choose where the records go. With nothing set they go to a SQLite file in the app's home, `~/.app/app.db` (move it with `APP_HOME`), outside the checkout, so a fresh checkout keeps them. For the shared Postgres, give the service `APP_DATABASE_URL` (or `STRATA_DB_URL`) and `STRATA_DB_LIVE=1` from an environment file only the service user can read; strata-python's README ("Database") has the rest. The schema is migrated when the server first needs it. For the shared Postgres on a machine that already runs it: create the app's schema and role once with `strata-db new-app tunes` (the schema is named `tunes`, set in `src/app/strata-db.toml`; with `STRATA_DB_DATABASE` and `STRATA_DB_LIVE=1` set and peer authentication over the local socket no URL is needed) (strata-python's README, "Database"), put `APP_DATABASE_URL=...` and `STRATA_DB_LIVE=1` in the environment file named in [deploy/app.service](../deploy/app.service) (mode 600, never in the repo), and run `uv run strata-db check` against it before the first start.
4. Start `uv run --locked --no-dev app serve --host 127.0.0.1 --port <port>`. In a service, give uv's full path: systemd does not search `~/.local/bin`.
5. Put a reverse proxy in front if you want TLS or a shared hostname. The app works under a path prefix (`/<prefix>/`) with no configuration: see "Reverse-proxy support" in [AGENTS.md](../AGENTS.md). Forward the prefix-stripped path to the app.
6. Check `GET /api/health`: it returns `{"ok": true, "version": ..., "commit": ...}` (`commit` is the checkout's, or null for an installed wheel).

## Keep the service and the repo in step

A service file that names a launch command can go stale when the repo is restructured, and the failure only shows as a restart loop. So:

- Start the app only through the `app` console script (`uv run app serve`), never through a path to a source file.
- Change the unit in the same change as any rename of the package, the command or the port.
- After a restart, a port that answers is not proof the right app is running: compare `/api/health`'s `commit` with the checkout's (`git rev-parse HEAD`).
- Records live outside the checkout (step 3), so redeploying never touches them; a new revision in `src/app/migrations/` is applied on the first request after the restart.
