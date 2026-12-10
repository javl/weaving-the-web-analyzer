require('dotenv').config();
const { exec } = require('child_process');
const express = require('express');
const cors = require('cors');
const path = require('path');
const { pool, initDB } = require('./database');
const { runBrowserTest, REFERENCE_VERSION, REFERENCE_SETTINGS } = require('./browser');
const { overlayEmitter, startRecording, stopRecording } = require('./logger');
const conditions = require('./conditions');

const app = express();
const PORT = process.env.PORT || 3000;
const fs = require('fs');


function isRaspberryPi() {
  try {
    const model = fs.readFileSync('/proc/device-tree/model', 'utf8');
    return model.includes('Raspberry Pi');
  } catch (err) {
    console.error('Error reading device model:', err);
    return false;
  }
}

const isPi = isRaspberryPi();
console.log(`Running on Raspberry Pi: ${isPi}`);

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static('public'));

const EventEmitter = require('events');
const activeTests = new Map();
let runningTestId = null; // Id of the test whose browser is currently running
let testStarting = false; // Set while /api/start creates the run, before runningTestId is known
const WARMUP_SECONDS = parseFloat(process.env.WARMUP_SECONDS ?? '5');
const BASELINE_SECONDS = parseFloat(process.env.BASELINE_SECONDS ?? '5');
const SETTLE_SECONDS = parseFloat(process.env.SETTLE_SECONDS ?? '2');

// Initialize DB on start
initDB();

// Serve overlay data via SSE
app.get('/api/overlay', (req, res) => {
  console.log('at /api/overlay endpoint');
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendUpdate = (data) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  overlayEmitter.on('update', sendUpdate);

  req.on('close', () => {
    overlayEmitter.off('update', sendUpdate);
  });
});

// Tell the running test (if any) that the sensor had to be recalibrated
overlayEmitter.on('recalibrated', () => {
  const emitter = activeTests.get(runningTestId);
  if (emitter) emitter.emit('log', 'Warning: INA219 lost its calibration and was recalibrated. Some samples may read 0 mW.');
});

// "baseline" as URL measures the getting-ready page. It is served by this
// server, so use localhost: the UI may be opened through another address.
const BASELINE_URL = `http://localhost:${PORT}/getting-ready.html`;
const REFERENCE_URL = `http://localhost:${PORT}/reference.html`;

app.post('/api/start', async (req, res) => {
  const { duration, iterations, auto_scroll, scroll_speed } = req.body;
  const include_reference = req.body.include_reference !== false;
  let { url } = req.body;

  if (!url) {
    return res.status(400).json({ error: 'URL is required' });
  }
  if (url.trim().toLowerCase() === 'baseline') url = BASELINE_URL;

  // The logger records for one test at a time, and two browsers would
  // disturb each other's measurements anyway
  if (testStarting || runningTestId !== null) {
    return res.status(409).json({ error: 'Another test is already running. Wait until it has finished.' });
  }
  testStarting = true;

  try {
    const settings = {
      duration, iterations, auto_scroll, scroll_speed,
      baseline_seconds: BASELINE_SECONDS,
      settle_seconds: SETTLE_SECONDS,
      warmup_seconds: WARMUP_SECONDS,
      reference: include_reference ? { version: REFERENCE_VERSION, ...REFERENCE_SETTINGS } : null,
    };
    // Segments are filled in while the run goes; saved at the end
    const runConditions = {
      app_commit: conditions.appCommit,
      start: await conditions.snapshot(),
      segments: [],
    };
    const result = await pool.query(
      'INSERT INTO test_runs (url, settings, conditions) VALUES ($1, $2, $3) RETURNING id',
      [url, settings, runConditions]
    );
    const testRunId = result.rows[0].id;

    // Record every status event so clients that connect late (the page
    // opens the SSE stream only after this request returns) still get the
    // first log lines and the final result. The recorder also keeps 'error'
    // from throwing when no client is listening.
    const emitter = new EventEmitter();
    emitter.history = [];
    for (const type of ['log', 'done', 'error']) {
      emitter.on(type, (data) => emitter.history.push({ type, data }));
    }
    activeTests.set(testRunId, emitter);

    // Start background process
    runningTestId = testRunId;
    testStarting = false;
    (async () => {
      let hasError = false; // Track error state

      try {
        emitter.emit('log', `Initializing test ID: ${testRunId}...`);

        try {
          // The logger only saves data between onRecordStart and onRecordStop,
          // i.e. during the measured segments, not during browser launch/close.
          await runBrowserTest(url, {
            duration, iterations, auto_scroll, scroll_speed,
            warmup_seconds: WARMUP_SECONDS,
            warmup_url: BASELINE_URL,
            reference_url: include_reference ? REFERENCE_URL : null,
            baseline_seconds: BASELINE_SECONDS,
            settle_seconds: SETTLE_SECONDS,
          }, (msg) => {
            console.log(`[Browser]: ${msg}`);
            emitter.emit('log', msg);
          }, {
            onBrowserVersion: (version) => { runConditions.browser = version; },
            onRecordStart: async (segment) => {
              segment.temp_start_c = conditions.readTempC();
              segment.cpuBefore = conditions.cpuTimes();
              segment.netBefore = conditions.netCounters();
              segment.start = new Date().toISOString();
              startRecording(testRunId, segment.seq);
            },
            onRecordStop: async (segment) => {
              segment.end = new Date().toISOString();
              segment.temp_end_c = conditions.readTempC();
              segment.cpu = conditions.cpuUsage(segment.cpuBefore, conditions.cpuTimes());
              segment.net = conditions.netUsage(segment.netBefore, conditions.netCounters());
              delete segment.cpuBefore;
              delete segment.netBefore;
              // Saving happens here, between segments, not while measuring
              segment.samples = await stopRecording();
              runConditions.segments.push(segment);
            },
          });
        } catch (err) {
          console.error('Browser test failed:', err);
          emitter.emit('log', `Browser Error: ${err.message}`);
          hasError = true;
        } finally {
          // Make sure the logger stops recording, also when the test failed
          await stopRecording().catch(err => console.error('Could not save samples:', err));
          console.log('Stopping logger...');
          emitter.emit('log', 'Stopping logger...');
          runConditions.end = await conditions.snapshot();
          await pool.query('UPDATE test_runs SET conditions = $2 WHERE id = $1', [testRunId, runConditions])
            .catch(err => console.error('Could not save run conditions:', err));
        }

        // A sensor that lost its calibration reads 0 mW for everything
        const check = await pool.query(
          'SELECT count(*)::int AS n, max(power_mw) AS max_power FROM measurements WHERE test_run_id = $1',
          [testRunId]
        );
        const { n, max_power } = check.rows[0];
        if (n > 0 && max_power <= 0) {
          emitter.emit('log', `Warning: all ${n} samples read 0 mW. The sensor probably lost its calibration; this run is not usable.`);
        }

        if (hasError) {
          emitter.emit('error', 'Test completed with errors. See logs above.');
        } else {
          emitter.emit('log', 'Test Complete.');
          emitter.emit('done');
        }

      } catch (err) {
        console.error(err);
        emitter.emit('log', `Critical Error: ${err.message}`);
        emitter.emit('error', err.message);
      } finally {
        if (runningTestId === testRunId) runningTestId = null;
        // Wait a moment before cleaning up
        setTimeout(() => activeTests.delete(testRunId), 60000);
      }
    })();

    res.json({ success: true, testRunId });

  } catch (err) {
    testStarting = false;
    console.error(err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

app.get('/api/status/:id', (req, res) => {
  const { id } = req.params;
  const emitter = activeTests.get(parseInt(id));

  if (!emitter) {
    // Either doesn't exist or expired
    return res.status(404).end();
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const send = (type, data) => {
    res.write(`data: ${JSON.stringify({ type, data })}\n\n`);
  };

  send('log', 'Connected to status stream...');

  // Replay what happened before this client connected
  for (const { type, data } of emitter.history) {
    if (type === 'done') {
      send('done', 'Test Finished');
      return res.end();
    }
    send(type, data);
    if (type === 'error') return res.end();
  }

  const logHandler = (msg) => send('log', msg);
  const doneHandler = () => {
    send('done', 'Test Finished');
    res.end();
  };
  const errorHandler = (err) => {
    send('error', err);
    res.end();
  };

  emitter.on('log', logHandler);
  emitter.on('done', doneHandler);
  emitter.on('error', errorHandler);

  req.on('close', () => {
    emitter.off('log', logHandler);
    emitter.off('done', doneHandler);
    emitter.off('error', errorHandler);
  });
});

// Per segment sample count, average and spread for the given runs, so the
// client can compute baseline-corrected results without every sample.
async function segmentStats(runIds) {
  const result = await pool.query(`
    SELECT test_run_id, segment, count(*)::int AS n,
      avg(power_mw) AS avg_mw, stddev_samp(power_mw) AS sd_mw
    FROM measurements
    WHERE test_run_id = ANY($1) AND segment IS NOT NULL
    GROUP BY test_run_id, segment`, [runIds]);
  const byRun = new Map(runIds.map(id => [id, []]));
  for (const row of result.rows) byRun.get(row.test_run_id).push(row);
  return byRun;
}

app.get('/api/runs', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
  try {
    const result = await pool.query(`
      SELECT r.*,
        (SELECT count(*) FROM measurements m WHERE m.test_run_id = r.id)::int AS measurement_count,
        (SELECT max(power_mw) FROM measurements m WHERE m.test_run_id = r.id) AS max_power_mw
      FROM test_runs r ORDER BY start_time DESC LIMIT $1`, [limit]);
    const stats = await segmentStats(result.rows.map(r => r.id));
    res.json(result.rows.map(r => ({ ...r, segment_stats: stats.get(r.id) })));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

app.get('/api/results/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const runRes = await pool.query('SELECT * FROM test_runs WHERE id = $1', [id]);
    if (runRes.rows.length === 0) return res.status(404).json({ error: 'Test run not found' });

    const measurementsRes = await pool.query(
      'SELECT * FROM measurements WHERE test_run_id = $1 ORDER BY timestamp ASC, id ASC',
      [id]
    );
    const stats = await segmentStats([runRes.rows[0].id]);

    res.json({
      run: { ...runRes.rows[0], segment_stats: stats.get(runRes.rows[0].id) },
      measurements: measurementsRes.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// Admin page (no authentication yet: anyone who can reach the server can use it)
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/api/admin/stats', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT (SELECT count(*) FROM test_runs)::int AS runs,
             (SELECT count(*) FROM measurements)::int AS measurements`);
    res.json({ ...result.rows[0], testRunning: testStarting || runningTestId !== null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// Delete all runs and measurements. Tables are kept, ids restart at 1.
app.post('/api/admin/clear', async (req, res) => {
  if (testStarting || runningTestId !== null) {
    return res.status(409).json({ error: 'A test is running. Wait until it has finished.' });
  }
  try {
    await pool.query('TRUNCATE measurements, test_runs RESTART IDENTITY');
    console.log('Database cleared from admin page');
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  if (isPi) {
    console.log('at pi');
    exec("/usr/bin/env python3 /home/pi/weaving-the-web-analyzer/create_wallpaper.py");
  }
});
