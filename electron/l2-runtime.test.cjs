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
    spawnProcess: (...args) => { calls.push(args); return child; },
    fetchImpl: async url => {
      assert.equal(url, 'http://127.0.0.1:58899/api/l2/status');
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
