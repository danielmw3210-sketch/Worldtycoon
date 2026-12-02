const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { LocalNodeController, assertAddress, assertThreads } = require('./allinone-node.cjs');

const rewardAddress = `S${'1'.repeat(94)}`;

function response(result) {
  return { ok: true, json: async () => ({ result }) };
}

function tempDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'worldtycoon-allinone-'));
}

function createBinaries(root) {
  const binaryDir = path.join(root, 'resources', 'bin', 'win');
  fs.mkdirSync(binaryDir, { recursive: true });
  fs.writeFileSync(path.join(binaryDir, 'monerod.exe'), '');
  fs.writeFileSync(path.join(binaryDir, 'monero-wallet-cli.exe'), '');
  return binaryDir;
}

test('mining inputs reject invalid addresses and thread counts', () => {
  assertAddress(rewardAddress);
  assert.throws(() => assertAddress('S-not-an-address'), /valid Numista mainnet address/);
  assertThreads(2, 4);
  assert.throws(() => assertThreads(0, 4), /between 1 and 4/);
  assert.throws(() => assertThreads(5, 4), /between 1 and 4/);
});

test('node starts with persistent chain data and binds its RPC to loopback', async () => {
  const root = tempDirectory();
  try {
    const binaryDir = createBinaries(root);
    const calls = [];
    const child = new EventEmitter();
    child.exitCode = null;
    child.kill = signal => {
      child.exitCode = 0;
      child.emit('exit', 0, signal);
      return true;
    };
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      projectRoot: root,
      platform: 'win32',
      spawnProcess: (...args) => {
        calls.push(args);
        return child;
      },
      fetchImpl: async (_url, options) => {
        const request = JSON.parse(options.body);
        if (request.method === 'stop_daemon') {
          child.exitCode = 0;
          child.emit('exit', 0, null);
        }
        return response({ height: 12, target_height: 20 });
      },
      startupTimeoutMs: 1000
    });

    await node.start();
    assert.equal(node.chainDir, path.join(root, 'user-data', 'numista-chain'));
    assert.equal(calls[0][0], path.join(binaryDir, 'monerod.exe'));
    assert.deepEqual(calls[0][1], [
      '--non-interactive',
      '--data-dir', node.chainDir,
      '--rpc-bind-ip=127.0.0.1',
      '--rpc-bind-port=48081'
    ]);
    assert.equal(calls[0][2].cwd, node.chainDir);

    await node.stop();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('status reports node height and peers, and mining uses bounded RPC parameters', async () => {
  const root = tempDirectory();
  const requests = [];
  try {
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      platform: 'win32',
      fetchImpl: async (_url, options) => {
        const request = JSON.parse(options.body);
        requests.push(request);
        if (request.method === 'get_info') {
          return response({
            height: 44,
            target_height: 50,
            incoming_connections_count: 2,
            outgoing_connections_count: 3
          });
        }
        if (request.method === 'mining_status') return response({ active: true });
        if (request.method === 'start_mining') return response({ status: 'OK' });
        return response({ status: 'OK' });
      }
    });

    const status = await node.getStatus();
    assert.deepEqual(status, {
      online: true,
      height: 44,
      targetHeight: 50,
      peers: 5,
      isMining: true,
      miningError: null
    });

    await node.startMining(rewardAddress, 3);
    assert.deepEqual(requests.at(-1), {
      jsonrpc: '2.0',
      id: 'worldtycoon',
      method: 'start_mining',
      params: {
        miner_address: rewardAddress,
        threads_count: 3,
        do_background_mining: false,
        ignore_battery: false
      }
    });
    await assert.rejects(node.startMining('not-an-address', 2), /valid Numista mainnet address/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('mining RPC failures are surfaced instead of reported as successful', async () => {
  const root = tempDirectory();
  try {
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      platform: 'win32',
      fetchImpl: async () => response({ status: 'Failed, wrong address' })
    });

    await assert.rejects(node.startMining(rewardAddress, 1), /Failed, wrong address/);
    await assert.rejects(node.stopMining(), /Failed, wrong address/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('wallet creation stores the password in a temporary file, not process arguments', async () => {
  const root = tempDirectory();
  try {
    const binaryDir = createBinaries(root);
    const seen = {};
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      projectRoot: root,
      platform: 'win32',
      fetchImpl: async () => response({ height: 1 }),
      spawnProcess: (executable, args) => {
        seen.executable = executable;
        seen.args = args;
        seen.passwordFile = args[args.indexOf('--password-file') + 1];
        seen.passwordContents = fs.readFileSync(seen.passwordFile, 'utf8');
        seen.walletPath = args[args.indexOf('--generate-new-wallet') + 1];

        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.kill = () => true;
        process.nextTick(() => {
          fs.writeFileSync(`${seen.walletPath}.keys`, 'keys');
          fs.writeFileSync(`${seen.walletPath}.address.txt`, rewardAddress);
          child.emit('close', 0);
        });
        return child;
      }
    });

    const wallet = await node.createLocalWallet('launch_wallet', 'do-not-log-this');
    assert.deepEqual(wallet, { name: 'launch_wallet', address: rewardAddress });
    assert.equal(seen.executable, path.join(binaryDir, 'monero-wallet-cli.exe'));
    assert.equal(seen.passwordContents, 'do-not-log-this\n');
    assert.equal(seen.args.includes('do-not-log-this'), false);
    assert.equal(fs.existsSync(seen.passwordFile), false);
    await assert.rejects(node.createLocalWallet('../outside', 'password'), /Wallet name/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preload exposes only the narrow desktop IPC methods', async () => {
  const source = fs.readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8');
  let exposed;
  const calls = [];
  vm.runInNewContext(source, {
    require: name => {
      assert.equal(name, 'electron');
      return {
        contextBridge: { exposeInMainWorld: (key, api) => { exposed = { key, api }; } },
        ipcRenderer: { invoke: (...args) => { calls.push(args); return Promise.resolve(); } }
      };
    }
  });

  assert.equal(exposed.key, 'numistaDesktop');
  assert.deepEqual(Object.keys(exposed.api), [
    'getNodeStatus', 'startMining', 'stopMining', 'createLocalWallet'
  ]);
  await exposed.api.getNodeStatus();
  await exposed.api.startMining(rewardAddress, 2);
  await exposed.api.stopMining();
  await exposed.api.createLocalWallet('wallet', 'password');
  assert.deepEqual(calls, [
    ['numista:get-node-status'],
    ['numista:start-mining', rewardAddress, 2],
    ['numista:stop-mining'],
    ['numista:create-local-wallet', 'wallet', 'password']
  ]);
});
