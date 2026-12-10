# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Purpose

Measures the power cost of loading websites on a Raspberry Pi. An INA219 sensor sits between the power adapter and the Pi. A run opens a URL in Chromium (via Puppeteer) N times, optionally scrolling to trigger lazy loading, while the sensor is sampled and stored in PostgreSQL. A "baseline" run measures the static `public/getting-ready.html` page (URL `baseline` is mapped server-side to `http://localhost:$PORT/getting-ready.html`) so other runs (other sites, or the same site after code changes) can be compared against it.

Target hardware: Raspberry Pi 5 (Raspberry Pi OS Trixie desktop, `ssh analyzer` = `pi@analyzer.local`, passwordless sudo) with HyperPixel 4 display (800x480, X11), INA219 on the HyperPixel's software I2C bus (`i2c@0`, bus number changes between reboots, auto-detected in `ina219.js`).

## Commands

```bash
docker compose up -d          # dev only: PostgreSQL on localhost:5433 (Pi runs Postgres natively)
npm run server                # web UI + sensor logger on :3000 (one process)
npm run overlay               # Electron live power overlay (needs server running)
npm run all                   # both; what the systemd service runs on the Pi
npm run db:clear              # DROPS both tables (recreated on next server start)
./stresstest.sh <seconds>     # CPU load via `stress`, to sanity check the sensor
```

No tests or linter. Dev `.env`: `DATABASE_URL=postgresql://web_user:web_password@localhost:5433/weaving_the_web`, `FAKE_SENSOR=true`, `CHROMIUM_PATH=<local chromium>`. Other env: `I2C_BUS`, `I2C_ADDRESS`, `INTERVAL_MS` (sample interval, default 50), `WARMUP_SECONDS` (default 5), `PORT`.

`create_wallpaper.py` / `set_wallpaper.sh` (Python, use `venv` + `requirements.txt`) generate the Pi desktop wallpaper; `server.js` runs it on startup when on a Pi. `install.sh` provisions a fresh Pi (Node, Postgres, I2C, X11/autologin, `performance` CPU governor via `cpu-performance.service`, disables/masks background services and timers that add noise (bluetooth, audio, cups, apt timers, etc.; keeps wifi and avahi for `analyzer.local`), ACT LED off, journald in RAM, analyzer service, optional Caddy, optional passwordless sudo). Safe to rerun; `-y` accepts defaults. The governor matters: with `ondemand` the CPU flips between 1.5 and 2.4 GHz and identical runs differ by up to ~300 mW.

## Architecture

Everything except the overlay runs in one Node process (`server.js`):

- `logger.js` is required by `server.js` and starts the sensor loop as a side effect of import. It samples the INA219 (or `FakeINA219`) every `INTERVAL_MS`, always emits `update` on the exported `overlayEmitter`, and inserts into `measurements` only while a test is active. Sensor connect retries forever so a missing sensor does not kill the web server. Every second it reads back the INA219 calibration/config registers and recalibrates (emitting `recalibrated`) if the chip reset; a reset chip reads 0 mW while bus voltage looks normal.
- Coupling between server and logger is event-based on `overlayEmitter`: `server.js` emits `startTest(id)` / `stopTest` through the `onRecordStart` / `onRecordStop` hooks of `runBrowserTest`, so only page load + dwell of each iteration is recorded (not browser launch/close); the logger holds a single global `testRunId`. Only one test runs at a time: `/api/start` returns 409 while another is starting or running.
- `browser.js` `runBrowserTest()` launches headed Chromium (`CHROMIUM_PATH`, default `/usr/bin/chromium-browser`), cache disabled, shows `public/getting-ready.html` for `WARMUP_SECONDS` unmeasured (Chromium draws extra power right after launch), then loops iterations: `goto(url, networkidle0)` (a 30s timeout is logged, not fatal) then wait/scroll for `duration` seconds. Between iterations it returns to the warm-up page and clears cookies and all storage for every origin the page requested, so each iteration is a first visit. Cursor is hidden via `evaluateOnNewDocument`. Uses `wmctrl` to re-raise the Electron overlay above Chromium.
- `/api/start` inserts a `test_runs` row (settings as JSONB), runs the browser test in a detached async block, and streams progress via a per-run EventEmitter exposed as SSE on `/api/status/:id` (kept 60s after finish). The emitter records its events in `history`, replayed to clients that connect late. At the end a warning is logged if all samples read 0 mW. `/api/overlay` is the SSE feed of live sensor data for `overlay.html`.
- Schema (`database.js`, created on startup): `test_runs(id, url, start_time, settings)` and `measurements(test_run_id, timestamp, power_mw, current_ma, voltage_v)`. `timestamp` is the DB default at insert time, not sample time. No aggregates are stored; averages, energy and peak are computed client-side in `public/results.html`.
- Frontend is static HTML in `public/` with inline JS, Chart.js from CDN. `index.html` starts runs (the "Measure Baseline" button sets URL `baseline` and scroll 0 and starts the run, keeping duration/iterations so baseline and site runs stay comparable); `results.html?id=N` shows stats and a chart with optional comparison runs; `history.html` lists runs. `/api/runs` includes `measurement_count` and `max_power_mw`; runs with no samples ("(no data)") or only 0 mW ("(zero power)") can't be compared.
- `/admin` (`public/admin.html`, no authentication): row counts and a clear button (`POST /api/admin/clear`, TRUNCATE + RESTART IDENTITY, refused with 409 while a test's browser runs). `npm run db:clear` instead DROPS the tables.
- `overlay.js` / `overlay.html`: frameless transparent always-on-top Electron window drawing a live power graph (hardcoded 3000 to 9000 mW scale) from `http://localhost:3000/api/overlay`.
- `ina219.js`: raw register driver (byte-swapped words, calibration for 0.1 ohm shunt, 0.1 mA current LSB, 2 mW power LSB, 32-sample averaging = 34 ms per shunt+bus conversion, keep `INTERVAL_MS` above that).
