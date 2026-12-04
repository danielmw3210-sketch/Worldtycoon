const assert = require('node:assert/strict');
const net = require('node:net');
const test = require('node:test');
const { getSidecarStatus, isListening, preflightStratumPorts, resolveStratumPorts } = require('./gpu-sidecar.cjs');

test('Stratum ports default to 3333 and 3334 and honour overrides', () => {
  assert.deepEqual(resolveStratumPorts({}), { cpu: 3333, gpu: 3334 });
  assert.deepEqual(resolveStratumPorts({ GPU_STRATUM_PORT: '4444', NUMISTA_STRATUM_PORT: 'bad' }), { cpu: null, gpu: 4444 });
});

test('preflight keeps free ports enabled', async () => {
  const env = {};
  const report = await preflightStratumPorts(env, { portFree: async () => true });
  assert.equal(report.gpu.enabled, true);
  assert.equal(report.cpu.enabled, true);
  assert.deepEqual(env, {});
});

test('preflight disables a busy GPU port, and ports reserved by the bundled node and wallet', async () => {
  const env = { GPU_STRATUM_PORT: '3334' };
  const busy = await preflightStratumPorts(env, { portFree: async port => port !== 3334 });
  assert.equal(busy.gpu.enabled, false);
  assert.match(busy.gpu.reason, /already in use/);
  assert.equal(env.GPU_STRATUM_ENABLED, '0');
  assert.equal(busy.cpu.enabled, true);

  const reservedEnv = { GPU_STRATUM_PORT: '48081', NUMISTA_STRATUM_PORT: '48084' };
  const reserved = await preflightStratumPorts(reservedEnv, { portFree: async () => true });
  assert.match(reserved.gpu.reason, /reserved/);
  assert.match(reserved.cpu.reason, /reserved/);
  assert.equal(reservedEnv.NUMISTA_DISABLE_STRATUM, '1');
});

test('preflight rejects a GPU port equal to the CPU Stratum port', async () => {
  const env = { GPU_STRATUM_PORT: '3333' };
  const report = await preflightStratumPorts(env, { portFree: async () => true });
  assert.equal(report.cpu.enabled, true);
  assert.match(report.gpu.reason, /CPU Stratum port/);
});

test('sidecar status reports whether the GPU port is accepting connections', async () => {
  const server = net.createServer(socket => socket.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    assert.equal(await isListening(port), true);
    const status = await getSidecarStatus({ gpu: { port, enabled: true }, cpu: { port: 1, enabled: false, reason: 'x' } },
      candidate => isListening(candidate));
    assert.equal(status.gpu.listening, true);
    assert.equal(status.cpu.enabled, false);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  assert.equal(await isListening(port), false);
});
