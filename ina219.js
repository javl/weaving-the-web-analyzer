const i2c = require('i2c-bus');
const fs = require('fs');

// Find the HyperPixel's software I2C bus (named "i2c@0"). Its bus number
// can change between reboots, so look it up in sysfs instead of hardcoding.
function detectBus() {
  try {
    for (const dev of fs.readdirSync('/sys/bus/i2c/devices')) {
      if (!/^i2c-\d+$/.test(dev)) continue;
      const name = fs.readFileSync(`/sys/bus/i2c/devices/${dev}/name`, 'utf8').trim();
      if (name === 'i2c@0') return parseInt(dev.slice(4), 10);
    }
  } catch (err) {
    console.error('Error detecting I2C bus:', err.message);
  }
  return null;
}

const REG_CONFIG = 0x00;
const REG_SHUNT_VOLTAGE = 0x01;
const REG_BUS_VOLTAGE = 0x02;
const REG_POWER = 0x03;
const REG_CURRENT = 0x04;
const REG_CALIBRATION = 0x05;

class INA219 {
  constructor(busNumber = 13, address = 0x40) {
    this.busNumber = busNumber;
    this.address = address;
    this.bus = null;
    this.calibration = 0;
    this.currentDivider_mA = 0;
    this.powerMultiplier_mW = 0;
  }

  async connect() {
    this.bus = await i2c.openPromisified(this.busNumber);
    await this.calibrate32V2A(); // Default calibration
  }

  async close() {
    if (this.bus) await this.bus.close();
  }

  async writeRegister(register, value) {
    // Swap the bytes (big-endian to little-endian)
    const swappedValue = ((value & 0xff) << 8) | ((value >> 8) & 0xff);
    await this.bus.writeWord(this.address, register, swappedValue);
  }

  async readRegister(register) {
    const value = await this.bus.readWord(this.address, register);
    // Swap the bytes (little-endian to big-endian)
    return ((value & 0xff) << 8) | ((value >> 8) & 0xff);
  }

  async calibrate32V2A() {
    // Calibration for 32V, 2A with 0.1 ohm shunt
    // VBUS_MAX = 32V
    // VSHUNT_MAX = 0.32V (320mV)
    // RSHUNT = 0.1
    // MaxPossibleCurrent = 3.2A. MaxExpectedCurrent = 2.0A
    // LSB = MaxExpectedCurrent / 32767 = 0.000061 (61uA) -> Let's choose 0.1mA (100uA)
    // Current_LSB = 100uA
    // Cal = 0.04096 / (Current_LSB * RSHUNT) = 0.04096 / (0.0001 * 0.1) = 4096

    this.currentDivider_mA = 10; // Current LSB = 0.1mA. Register value is in 0.1mA units. So /10 to get mA? No.
    // Wait, if LSB is 0.1mA, then Raw 1 = 0.1mA.
    // The standard library logic often returns raw values.
    // Let's stick to standard calculations.

    // Calibration Value = 4096 (0x1000)
    this.calValue = 4096;

    // Write Calibration
    await this.writeRegister(REG_CALIBRATION, this.calValue);

    // Config: BVOLTAGERANGE=32V, GAIN=8(320mV), BADC/SADC=32 samples averaged,
    // MODE=SandBContinuous: 001 11 1101 1101 111 -> 0x3EEF
    // A single 12-bit sample covers only 532us, so with a 50ms sample interval
    // most of the signal was never seen. 32 samples take 17ms per channel
    // (34ms for shunt + bus), which still fits in the default INTERVAL_MS.
    this.configValue = 0x3EEF;
    await this.writeRegister(REG_CONFIG, this.configValue);

    this.currentLSB = 0.1; // mA
    this.powerLSB = 2.0; // 20 * CurrentLSB = 2.0 mW
  }

  // The chip resets to calibration 0 after e.g. a power glitch. Current and
  // power then read 0 while bus voltage still looks fine. Read the registers
  // back and recalibrate if they changed. Returns true if it recalibrated.
  async checkCalibration() {
    const cal = await this.readRegister(REG_CALIBRATION);
    const config = await this.readRegister(REG_CONFIG);
    if (cal === this.calValue && config === this.configValue) return false;
    console.warn(`INA219 lost its settings (calibration 0x${cal.toString(16)}, config 0x${config.toString(16)}), recalibrating`);
    await this.calibrate32V2A();
    return true;
  }

  async getBusVoltage_V() {
    const value = await this.readRegister(REG_BUS_VOLTAGE);
    // Shift right 3, multiply by 4mV (0.004V)
    return (value >> 3) * 0.004;
  }

  async getShuntVoltage_mV() {
    const value = await this.readRegister(REG_SHUNT_VOLTAGE);
    // LSB = 10uV = 0.01mV.
    // Sign extend 16 bit
    let signed = value;
    if (value > 32767) signed -= 65536;
    return signed * 0.01;
  }

  async getCurrent_mA() {
    // Sometimes we need to rewrite calibration to be sure
    // await this.writeRegister(REG_CALIBRATION, this.calValue);
    const value = await this.readRegister(REG_CURRENT);
    let signed = value;
    if (value > 32767) signed -= 65536;
    return signed * this.currentLSB;
  }

  async getPower_mW() {
    // await this.writeRegister(REG_CALIBRATION, this.calValue);
    const value = await this.readRegister(REG_POWER);
    let signed = value;
    // Power is unsigned? Datasheet says positive.
    return signed * this.powerLSB;
  }
}

module.exports = INA219;
module.exports.detectBus = detectBus;
