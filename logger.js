const { pool } = require('./database');
const INA219 = require('./ina219');
const EventEmitter = require('events');

const TEST_RUN_ID = process.env.TEST_RUN_ID;
const I2C_BUS = parseInt(process.env.I2C_BUS || '1', 10);
const I2C_ADDRESS = parseInt(process.env.I2C_ADDRESS || 0x40, 10);
const INTERVAL_MS = parseInt(process.env.INTERVAL_MS || '100', 10);
const FAKE_SENSOR = process.env.FAKE_SENSOR === 'true';

const overlayEmitter = new EventEmitter(); // Event emitter for overlay updates

class FakeINA219 {
  // Class for a fake INA219 sensor so we can test without a real sensor connected
  constructor() { }
  async connect() { console.log('Fake Sensor Connected'); }
  async close() { console.log('Fake Sensor Closed'); }
  async getBusVoltage_V() { return 5.0 + (Math.random() - 0.5) * 0.1; }
  async getShuntVoltage_mV() { return 50 + (Math.random() - 0.5) * 5; }
  async getCurrent_mA() { return 500 + (Math.random() - 0.5) * 50; }
  async getPower_mW() { return (await this.getBusVoltage_V()) * (await this.getCurrent_mA()); }
}

async function main() {
  let sensor;
  if (FAKE_SENSOR) {
    sensor = new FakeINA219();
  } else {
    sensor = new INA219(I2C_BUS, I2C_ADDRESS);
  }

  try {
    await sensor.connect();
    console.log(`Sensor connected (Fake: ${FAKE_SENSOR})`);

    let isTesting = false; // Flag to determine if a test is running

    const loop = setInterval(async () => {
      try {
        const voltage = await sensor.getBusVoltage_V();
        const current = await sensor.getCurrent_mA();
        const power = await sensor.getPower_mW();

        // Emit data for overlay
        overlayEmitter.emit('update', { voltage, current, power });

        // Save to database only if a test is running
        if (isTesting && TEST_RUN_ID) {
          await pool.query(
            'INSERT INTO measurements (test_run_id, voltage_v, current_ma, power_mw) VALUES ($1, $2, $3, $4)',
            [TEST_RUN_ID, voltage, current, power]
          );
        }
      } catch (err) {
        console.error('Error in measurement loop:', err);
      }
    }, INTERVAL_MS);

    const cleanup = async () => {
      clearInterval(loop);
      console.log('Stopping logger...');
      try {
        await sensor.close();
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

    // Listen for test start/stop events
    overlayEmitter.on('startTest', () => {
      isTesting = true;
      console.log('Test started, saving data to database.');
    });

    overlayEmitter.on('stopTest', () => {
      isTesting = false;
      console.log('Test stopped, no longer saving data to database.');
    });

  } catch (err) {
    console.error('Failed to start logger:', err);
    process.exit(1);
  }
}

main();

module.exports = overlayEmitter; // Export the emitter for use in the server
