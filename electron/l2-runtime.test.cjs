const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { L2RuntimeController } = require('./l2-runtime.cjs');

test('isolated L2 runtime pins experimental ports, mock L1, and persistent node state', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldtycoon-l2-runtime-'));
  const calls = [];
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = signal => {
    child.emit('exit', 0, signal);
    return true;
  };
  const controller = new L2RuntimeController({
    dataDir,
    startupLogPath: path.join(dataDir, 'allinone-startup.log'),
    spawnProcess: (...args) => { calls.push(args); return child; },
    fetchImpl: async url => {
      assert.equal(url, 'http://127.0.0.1:58899/api/l2/status');
      child.stdout.emit('data', Buffer.from('runtime booted\n'));
      child.stderr.emit('data', Buffer.from('diagnostic\n'));
      return { ok: true, status: 200 };
    }
  });

  try {
    await controller.start();
    const [executable, args, options] = calls[0];
    assert.equal(executable, process.execPath);
    assert.deepEqual(args, [path.join(__dirname, '..', 'server', 'l2-solana', 'server.js')]);
    assert.equal(options.env.L1_MODE, 'mock');
    assert.equal(options.env.L2_RPC_PORT, '58899');
    assert.equal(options.env.L2_STRATUM_PORT, '3335');
    assert.equal(options.env.L2_DB_PATH, path.join(dataDir, 'runtime', 'l2-solana.sqlite'));
    assert.equal(options.env.L2_GAME_DB_PATH, path.join(dataDir, 'runtime', 'l2GameState.sqlite'));
    assert.equal(options.env.L2_FAUCET, 'false');
    assert.equal(options.env.L2_KEYS_FILE, path.join(dataDir, 'runtime', 'keys.json'));
    assert.equal(options.env.ELECTRON_RUN_AS_NODE, '1');
    await new Promise(resolve => setImmediate(resolve));
    const startupLog = fs.readFileSync(path.join(dataDir, 'allinone-startup.log'), 'utf8');
    assert.match(startupLog, /\[l2-testnet:stdout\] runtime booted/);
    assert.match(startupLog, /\[l2-testnet:stderr\] diagnostic/);
    assert.match(startupLog, /L2 runtime is ready/);
    await controller.stop();

    const next = new L2RuntimeController({
      dataDir,
      spawnProcess: (...spawnArgs) => { calls.push(spawnArgs); return child; },
      fetchImpl: async () => ({ ok: true, status: 200 })
    });
    await next.start();
    assert.equal(calls[1][2].env.L2_KEYS_FILE, options.env.L2_KEYS_FILE);
    await next.stop();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('L2 startup timeout is reported and written to the All-in-One log', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'worldtycoon-l2-timeout-'));
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = signal => {
    child.emit('exit', 1, signal);
    return true;
  };
  const startupLogPath = path.join(dataDir, 'allinone-startup.log');
  const controller = new L2RuntimeController({
    dataDir,
    startupLogPath,
    startupTimeoutMs: 20,
    spawnProcess: () => child,
    fetchImpl: async () => {
      child.stderr.emit('data', Buffer.from('bind failed\n'));
      return { ok: false, status: 500 };
    }
  });

  try {
    await assert.rejects(controller.start(), /did not become ready within 20ms.*allinone-startup\.log/);
    const startupLog = fs.readFileSync(startupLogPath, 'utf8');
    assert.match(startupLog, /\[l2-testnet:stderr\] bind failed/);
    assert.match(startupLog, /\[l2-testnet:startup-error\] L2 runtime did not become ready/);
    assert.match(startupLog, /\[l2-testnet:exit\] code=1/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('packaged L2 runtime resolves its unpacked script and reports spawn errors', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worldtycoon-l2-packaged-'));
  const resourcesPath = path.join(root, 'resources');
  const unpackedRuntime = path.join(resourcesPath, 'app.asar.unpacked', 'server', 'l2-solana');
  fs.mkdirSync(unpackedRuntime, { recursive: true });
  fs.writeFileSync(path.join(unpackedRuntime, 'server.js'), '');
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  const startupLogPath = path.join(root, 'userData', 'allinone-startup.log');
  const controller = new L2RuntimeController({
    dataDir: path.join(root, 'testnet'),
    isPackaged: true,
    resourcesPath,
    startupLogPath,
    startupTimeoutMs: 50,
    spawnProcess: (executable, args, options) => {
      assert.equal(executable, process.execPath);
      assert.deepEqual(args, [path.join(unpackedRuntime, 'server.js')]);
      assert.equal(options.env.ELECTRON_RUN_AS_NODE, '1');
      process.nextTick(() => child.emit('error', new Error('spawn denied')));
      return child;
    },
    fetchImpl: async () => ({ ok: false, status: 500 })
  });
  try {
    await assert.rejects(controller.start(), /Could not start L2 runtime: spawn denied/);
    assert.match(fs.readFileSync(startupLogPath, 'utf8'), /spawn denied/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
