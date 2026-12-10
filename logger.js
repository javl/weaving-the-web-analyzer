const { pool } = require('./database');
const INA219 = require('./ina219');
const EventEmitter = require('events');

// Use I2C_BUS from .env if set, otherwise auto-detect the HyperPixel bus
const I2C_BUS = process.env.I2C_BUS
  ? parseInt(process.env.I2C_BUS, 10)
  : (INA219.detectBus() ?? 13);
// No radix, so both "64" and "0x40" work
const I2C_ADDRESS = process.env.I2C_ADDRESS ? parseInt(process.env.I2C_ADDRESS) : 0x40;
const INTERVAL_MS = parseInt(process.env.INTERVAL_MS || '50', 10);
const FAKE_SENSOR = process.env.FAKE_SENSOR === 'true';
const RETRY_MS = 5000; // Wait between sensor connection attempts
const CALIBRATION_CHECK_MS = 1000; // How often to check the INA219 kept its calibration

const overlayEmitter = new EventEmitter(); // Event emitter for overlay updates

// The segment being recorded, or null. Samples are kept in memory and written
// to the database in one go when the segment stops, so there are no database
// writes (CPU, SD card) while measuring.
let recording = null;

function startRecording(testRunId, segment) {
  recording = { testRunId, segment, samples: [] };
}

// Stops recording and saves the samples. Resolves with the number saved.
async function stopRecording() {
  const rec = recording;
  recording = null;
  if (!rec || rec.samples.length === 0) return 0;
  const cols = { t: [], v: [], c: [], p: [] };
  for (const s of rec.samples) {
    cols.t.push(s.time);
    cols.v.push(s.voltage);
    cols.c.push(s.current);
    cols.p.push(s.power);
  }
  await pool.query(
    `INSERT INTO measurements (test_run_id, segment, timestamp, voltage_v, current_ma, power_mw)
     SELECT $1, $2, * FROM unnest($3::timestamptz[], $4::float8[], $5::float8[], $6::float8[])`,
    [rec.testRunId, rec.segment, cols.t, cols.v, cols.c, cols.p]
  );
  return rec.samples.length;
}

class FakeINA219 {
  // Class for a fake INA219 sensor so we can test without a real sensor connected
  constructor() { }
  async connect() { console.log('Fake Sensor Connected'); }
  async close() { console.log('Fake Sensor Closed'); }
  async checkCalibration() { return false; }
  async getBusVoltage_V() { return 5.0 + (Math.random() - 0.5) * 0.1; }
  async getShuntVoltage_mV() { return 50 + (Math.random() - 0.5) * 5; }
  async getCurrent_mA() { return 500 + (Math.random() - 0.5) * 50; }
  async getPower_mW() { return (await this.getBusVoltage_V()) * (await this.getCurrent_mA()); }
}

// Keep trying to connect instead of exiting, so a missing or loose sensor
// doesn't take the web server (which runs in the same process) down with it.
async function connectWithRetry(ina219) {
  while (true) {
    try {
      await ina219.connect();
      return;
    } catch (err) {
      console.error(`Failed to connect to sensor (bus ${I2C_BUS}, address 0x${I2C_ADDRESS.toString(16)}): ${err.message}. Retrying in ${RETRY_MS / 1000}s...`);
      try { await ina219.close(); } catch { } // Release the bus before retrying
      ina219.bus = null;
      await new Promise(r => setTimeout(r, RETRY_MS));
    }
  }
}

async function main() {
  let ina219;
  if (FAKE_SENSOR) {
    ina219 = new FakeINA219();
  } else {
    console.log(`Using I2C bus ${I2C_BUS}`);
    ina219 = new INA219(I2C_BUS, I2C_ADDRESS);
  }

  try {
    await connectWithRetry(ina219);
    console.log(`Sensor connected (Fake: ${FAKE_SENSOR})`);

    let lastCalibrationCheck = 0;
    let busy = false; // Skip a tick if the previous one hasn't finished

    const loop = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        if (Date.now() - lastCalibrationCheck >= CALIBRATION_CHECK_MS) {
          lastCalibrationCheck = Date.now();
          if (await ina219.checkCalibration()) {
            overlayEmitter.emit('recalibrated');
          }
        }

        // Remember which segment this sample belongs to: recording may stop
        // while the sensor is being read
        const rec = recording;
        const time = new Date();
        const voltage = await ina219.getBusVoltage_V();
        const current = await ina219.getCurrent_mA();
        const power = await ina219.getPower_mW();

        // Emit data for overlay
        overlayEmitter.emit('update', { voltage, current, power });

        // Keep the sample only while a segment is being recorded
        if (rec && rec === recording) {
          rec.samples.push({ time, voltage, current, power });
        }
      } catch (err) {
        console.error('Error in measurement loop:', err);
      } finally {
        busy = false;
      }
    }, INTERVAL_MS);

    const cleanup = async () => {
      clearInterval(loop);
      console.log('Stopping logger...');
      try {
        await ina219.close();
        await pool.end();
        console.log('Logger stopped cleanly');
        process.exit(0);
      } catch (err) {
        console.error('Error during cleanup:', err);
        process.exit(1);
      }
    };

    process.on('SIGINT', cleanup);
    process.on('SIGTERM', cleanup);

  } catch (err) {
    // Don't exit: keep the web server running even if the logger fails
    console.error('Failed to start logger:', err);
  }
}

main();

module.exports = { overlayEmitter, startRecording, stopRecording };
