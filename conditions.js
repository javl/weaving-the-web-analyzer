// System conditions recorded with every run, so runs that disagree can be
// checked for a changed environment (temperature, throttling, wifi, versions)
// instead of a changed website. Everything is best effort: a value that can't
// be read (e.g. on a dev machine) is null.
const fs = require('fs');
const os = require('os');
const { execFileSync, execFile } = require('child_process');

function readFile(path) {
  try {
    return fs.readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
}

// SoC temperature in degrees C. A warmer chip leaks more current, so the
// same work costs more power.
function readTempC() {
  const raw = readFile('/sys/class/thermal/thermal_zone0/temp');
  return raw === null ? null : Math.round(parseInt(raw, 10) / 100) / 10;
}

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 2000 }, (err, stdout) => resolve(err ? null : stdout.trim()));
  });
}

// "throttled=0x0": any bit set means undervoltage, capping or throttling
// happened (now or since boot)
async function readThrottled() {
  const out = await run('vcgencmd', ['get_throttled']);
  const match = out && out.match(/throttled=(0x[0-9a-f]+)/i);
  return match ? match[1] : null;
}

// Signal level of the first wireless interface, from /proc/net/wireless
function readWifi() {
  const raw = readFile('/proc/net/wireless');
  if (!raw) return null;
  const line = raw.split('\n').slice(2).find(l => l.includes(':'));
  if (!line) return null;
  const [iface, rest] = line.split(':');
  const cols = rest.trim().split(/\s+/);
  return {
    interface: iface.trim(),
    link_quality: parseFloat(cols[1]),
    signal_dbm: parseFloat(cols[2]),
  };
}

function readCpu() {
  const base = '/sys/devices/system/cpu/cpu0/cpufreq';
  const khz = readFile(`${base}/scaling_cur_freq`);
  return {
    governor: readFile(`${base}/scaling_governor`),
    freq_mhz: khz === null ? null : Math.round(parseInt(khz, 10) / 1000),
  };
}

// Commit of the analyzer code, read once at startup
let appCommit = null;
try {
  appCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: __dirname, timeout: 2000 })
    .toString().trim();
} catch { }

async function snapshot() {
  return {
    time: new Date().toISOString(),
    temp_c: readTempC(),
    throttled: await readThrottled(),
    cpu: readCpu(),
    load_1m: Math.round(os.loadavg()[0] * 100) / 100,
    wifi: readWifi(),
  };
}

module.exports = { readTempC, snapshot, appCommit };
