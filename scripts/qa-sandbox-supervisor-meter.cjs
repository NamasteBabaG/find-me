const fs = require('node:fs');

const directory = '/dev/shm/findme-qa-traffic-v1';
const counters = '/sys/class/net/eth0/statistics';
const combinedCap = 12_000_000_000;
const combinedDrainAt = 9_000_000_000;
const drainSeconds = 360;
const counter = value => Number.isSafeInteger(value) && value >= 0;
const validBounds = ({ deadline, drainAt, cap }) => counter(deadline) &&
  counter(drainAt) && counter(cap) && drainAt > 0 && drainAt < cap && cap <= 3_500_000_000;

// The supervisor has its own hard cutoff. The soft limits only close purchase
// admission. Existing answers, database writes and notifications can finish.
function stopReason(bounds, now, sent, received, sample, starting = false) {
  if (!validBounds(bounds) || !counter(sent) || !counter(received) || !counter(sent + received))
    return 'infrastructure-meter-unavailable';
  if (now >= bounds.deadline) return 'infrastructure-deadline';
  if (sent >= bounds.cap || sent + received >= combinedCap) return 'infrastructure-hard-cutoff';
  if (sample?.version !== 2 || sample.deadline !== bounds.deadline ||
      sample.outboundDrainAt !== bounds.drainAt || sample.outboundCap !== bounds.cap ||
      sample.drainAt !== combinedDrainAt || sample.cap !== combinedCap || sample.drainLeadSeconds !== drainSeconds ||
      !counter(sample.at) || sample.at > now || now - sample.at > 5 ||
      !counter(sample.outboundBytes) || sample.outboundBytes > sent ||
      !counter(sample.bytes) || sample.bytes < sample.outboundBytes ||
      sample.bytes - sample.outboundBytes > received ||
      sample.draining !== (sample.bytes >= combinedDrainAt || sample.outboundBytes >= bounds.drainAt ||
        bounds.deadline - sample.at <= drainSeconds)) return 'infrastructure-meter-unavailable';
  if (starting && (sample.draining || sent >= bounds.drainAt || sent + received >= combinedDrainAt ||
      bounds.deadline - now <= drainSeconds)) return 'infrastructure-already-draining';
  return null;
}

function readGuardSample() {
  const parent = fs.lstatSync(directory);
  if (!parent.isDirectory() || parent.uid !== 0 || (parent.mode & 0o022)) return null;
  const fd = fs.openSync(directory + '/sample.json', fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const file = fs.fstatSync(fd);
    if (!file.isFile() || file.uid !== 0 || (file.mode & 0o022) || file.size > 768) return null;
    const data = Buffer.alloc(768);
    const length = fs.readSync(fd, data, 0, data.length, 0);
    return length === file.size ? JSON.parse(data.subarray(0, length).toString('utf8')) : null;
  } finally { fs.closeSync(fd); }
}

function readCounter(name) {
  const value = fs.readFileSync(counters + '/' + name, 'utf8').trim();
  return /^\d+$/.test(value) ? Number(value) : NaN;
}

function checkQaSandboxSupervisor(bounds, starting = false) {
  try {
    const sample = readGuardSample();
    return stopReason(bounds, Math.floor(Date.now() / 1000), readCounter('tx_bytes'), readCounter('rx_bytes'), sample, starting);
  } catch { return 'infrastructure-meter-unavailable'; }
}

if (require.main === module) {
  const [deadline, drainAt, cap] = process.argv.slice(2).map(Number);
  const reason = checkQaSandboxSupervisor({ deadline, drainAt, cap }, true);
  process.stdout.write((reason ?? 'qa-meter-verified') + '\n');
  if (reason) process.exitCode = 2;
}

module.exports = { checkQaSandboxSupervisor, stopReason };
