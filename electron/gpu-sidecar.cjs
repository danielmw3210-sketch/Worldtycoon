const net = require('node:net');

const DEFAULT_CPU_STRATUM_PORT = 3333;
const DEFAULT_GPU_STRATUM_PORT = 3334;
// monerod P2P (default), monerod RPC and monero-wallet-rpc used by the All-in-One bundle.
const BUNDLED_PORTS = Object.freeze({ monerodP2p: 48080, monerodRpc: 48081, walletRpc: 48084 });

function parsePort(value, fallback) {
  const port = Number(value === undefined || value === '' ? fallback : value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
}

function resolveStratumPorts(env = process.env) {
  return {
    cpu: parsePort(env.NUMISTA_STRATUM_PORT, DEFAULT_CPU_STRATUM_PORT),
    gpu: parsePort(env.GPU_STRATUM_PORT, DEFAULT_GPU_STRATUM_PORT)
  };
}

function isPortFree(port, host = '0.0.0.0') {
  return new Promise(resolve => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}

function isListening(port, host = '127.0.0.1', timeoutMs = 750) {
  return new Promise(resolve => {
    const socket = net.connect({ port, host });
    const finish = result => { socket.destroy(); resolve(result); };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

// Runs before the embedded Express server boots. A Stratum port that is invalid, shared with the
// bundled monerod / wallet RPC ports, or already bound is switched off so the desktop app still
// starts cleanly instead of competing for the port.
async function preflightStratumPorts(env = process.env, { portFree = isPortFree } = {}) {
  const ports = resolveStratumPorts(env);
  const reserved = new Set(Object.values(BUNDLED_PORTS));
  const report = { ports, gpu: { port: ports.gpu, enabled: env.GPU_STRATUM_ENABLED !== '0', reason: null },
    cpu: { port: ports.cpu, enabled: env.NUMISTA_DISABLE_STRATUM !== '1', reason: null } };

  const check = async (entry, disable) => {
    if (!entry.enabled) return;
    let reason = null;
    if (entry.port === null) reason = 'invalid port';
    else if (reserved.has(entry.port)) reason = `port ${entry.port} is reserved by the bundled Numista node/wallet`;
    else if (ports.gpu === ports.cpu && entry === report.gpu) reason = `port ${entry.port} is also the CPU Stratum port`;
    else if (!(await portFree(entry.port))) reason = `port ${entry.port} is already in use`;
    if (reason) {
      entry.enabled = false;
      entry.reason = reason;
      disable();
    }
  };
  await check(report.cpu, () => { env.NUMISTA_DISABLE_STRATUM = '1'; });
  await check(report.gpu, () => { env.GPU_STRATUM_ENABLED = '0'; });
  return report;
}

async function getSidecarStatus(report, probe = isListening) {
  const gpuPort = report?.gpu?.port ?? resolveStratumPorts().gpu;
  const cpuPort = report?.cpu?.port ?? resolveStratumPorts().cpu;
  return {
    gpu: {
      port: gpuPort,
      enabled: report?.gpu?.enabled ?? true,
      listening: gpuPort ? await probe(gpuPort) : false,
      reason: report?.gpu?.reason || null
    },
    cpu: {
      port: cpuPort,
      enabled: report?.cpu?.enabled ?? true,
      listening: cpuPort ? await probe(cpuPort) : false,
      reason: report?.cpu?.reason || null
    }
  };
}

module.exports = {
  BUNDLED_PORTS,
  DEFAULT_CPU_STRATUM_PORT,
  DEFAULT_GPU_STRATUM_PORT,
  getSidecarStatus,
  isListening,
  isPortFree,
  preflightStratumPorts,
  resolveStratumPorts
};
