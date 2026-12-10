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

// Wifi power save makes the radio doze and wake at random, which adds
// ~450 mW jumps to the measurements. install.sh turns it off.
async function readWifiPowerSave(iface) {
  for (const iw of ['/usr/sbin/iw', 'iw']) {
    const out = await run(iw, ['dev', iface, 'get', 'power_save']);
    if (out) return /:\s*on/i.test(out) ? 'on' : 'off';
  }
  return null;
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

// CPU time counters, to see per segment how busy the CPU was and which
// processes used it. A jump in a baseline without a CPU jump points at
// something else (radio, display, USB).
function cpuTimes() {
  const stat = readFile('/proc/stat');
  if (!stat) return null;
  const cols = stat.split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
  const idle = cols[3] + (cols[4] || 0); // idle + iowait
  const total = cols.reduce((a, b) => a + b, 0);
  const procs = new Map();
  let pids = [];
  try { pids = fs.readdirSync('/proc').filter(f => /^\d+$/.test(f)); } catch { }
  for (const pid of pids) {
    const raw = readFile(`/proc/${pid}/stat`);
    if (!raw) continue;
    // comm is in parentheses and may contain spaces
    const close = raw.lastIndexOf(')');
    const comm = raw.slice(raw.indexOf('(') + 1, close);
    const f = raw.slice(close + 2).split(' ');
    procs.set(pid, { comm, ticks: Number(f[11]) + Number(f[12]) }); // utime + stime
  }
  return { total, idle, procs };
}

// Busy % over the interval (of all cores together, 100 = all cores busy) and
// the processes that used most of it
function cpuUsage(before, after, top = 3) {
  if (!before || !after) return null;
  const total = after.total - before.total;
  if (total <= 0) return null;
  const byComm = new Map();
  for (const [pid, p] of after.procs) {
    const prev = before.procs.get(pid);
    // Kernel workers rename themselves after their current job
    const ticks = p.ticks - (prev ? prev.ticks : 0);
    const comm = p.comm.startsWith('kworker') ? 'kworker' : p.comm;
    if (ticks > 0) byComm.set(comm, (byComm.get(comm) || 0) + ticks);
  }
  const pct = (ticks) => Math.round(ticks / total * 1000) / 10;
  return {
    busy_pct: pct(total - (after.idle - before.idle)),
    top: [...byComm].sort((a, b) => b[1] - a[1]).slice(0, top).map(([comm, ticks]) => ({ comm, pct: pct(ticks) })),
  };
}

// Network traffic counters of all non-loopback interfaces. Radio traffic
// costs power without showing up as CPU use.
function netCounters() {
  const out = { rx_packets: 0, tx_packets: 0, rx_bytes: 0, tx_bytes: 0 };
  let ifaces = [];
  try { ifaces = fs.readdirSync('/sys/class/net').filter(i => i !== 'lo'); } catch { return null; }
  for (const iface of ifaces) {
    for (const key of Object.keys(out)) {
      const v = readFile(`/sys/class/net/${iface}/statistics/${key}`);
      if (v !== null) out[key] += Number(v);
    }
  }
  return out;
}

function netUsage(before, after) {
  if (!before || !after) return null;
  return Object.fromEntries(Object.keys(before).map(k => [k, after[k] - before[k]]));
}

async function snapshot() {
  return {
    time: new Date().toISOString(),
    temp_c: readTempC(),
    throttled: await readThrottled(),
    cpu: readCpu(),
    load_1m: Math.round(os.loadavg()[0] * 100) / 100,
    wifi: await (async () => {
      const wifi = readWifi();
      if (wifi) wifi.power_save = await readWifiPowerSave(wifi.interface);
      return wifi;
    })(),
  };
}

module.exports = { readTempC, snapshot, appCommit, cpuTimes, cpuUsage, netCounters, netUsage };
