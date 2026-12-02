const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { LocalNodeController, assertAddress, assertThreads } = require('./allinone-node.cjs');

const rewardAddress = `S${'1'.repeat(94)}`;
const recoveryPhrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual adapt';

function response(result) {
  return { ok: true, json: async () => ({ result }) };
}

function restResponse(body) {
  return { ok: true, json: async () => body };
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
      '--add-priority-node=79.72.95.24:48080',
      '--numista-mainnet',
      '--rpc-bind-ip=127.0.0.1',
      '--rpc-bind-port=48081'
    ]);
    assert.equal(calls[0][1].includes('--restricted-rpc'), false);
    assert.equal(calls[0][2].cwd, node.chainDir);

    assert.deepEqual(await node.stop(), { stopped: true });
    await node.restart();
    assert.equal(calls.length, 2);
    assert.deepEqual(await node.stop(), { stopped: true });
    const stoppedStatus = await node.getStatus();
    assert.equal(stoppedStatus.online, false);
    assert.equal(stoppedStatus.error, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('startup failure includes the daemon diagnostic output', async () => {
  const root = tempDirectory();
  try {
    createBinaries(root);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      projectRoot: root,
      platform: 'win32',
      spawnProcess: () => {
        setTimeout(() => {
          child.stderr.emit('data', Buffer.from("Failed to parse arguments: unrecognised option '--numista-mainnet'\n"));
          child.emit('exit', 1, null);
        }, 0);
        return child;
      },
      fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
      startupTimeoutMs: 1000
    });

    await assert.rejects(
      node.start(),
      /Numista node exited before RPC became available \(code 1\)\.[\s\S]*unrecognised option '--numista-mainnet'/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('status reports node and REST mining state, and mining uses bounded REST parameters', async () => {
  const root = tempDirectory();
  const requests = [];
  try {
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      platform: 'win32',
      startupTimeoutMs: 1000,
      fetchImpl: async (url, options) => {
        const body = JSON.parse(options.body);
        requests.push({ url, method: options.method, body });
        if (url.endsWith('/json_rpc') && body.method === 'get_info') {
          return response({
            height: 44,
            target_height: 50,
            difficulty: 1200,
            target: 120,
            incoming_connections_count: 2,
            outgoing_connections_count: 3
          });
        }
        if (url.endsWith('/mining_status')) {
          return restResponse({ active: true, speed: 45, threads_count: 3 });
        }
        if (url.endsWith('/start_mining') || url.endsWith('/stop_mining')) {
          return restResponse({ status: 'OK' });
        }
        throw new Error(`Unexpected daemon request: ${url}`);
      }
    });
    node.nodeProcess = new EventEmitter();
    node.nodeExit = null;
    node._appendLog('Found block at height 45', 'stdout');

    const status = await node.getStatus();
    const { logs, ...statusWithoutLogs } = status;
    assert.deepEqual(statusWithoutLogs, {
      online: true,
      height: 44,
      targetHeight: 50,
      incomingPeers: 2,
      outgoingPeers: 3,
      peers: 5,
      networkHashrate: 10,
      hashrate: 45,
      miningThreads: 3,
      blocksFound: 1,
      isMining: true,
      miningError: null
    });
    assert.equal(logs.length, 1);
    assert.match(logs[0], /\[stdout\] Found block at height 45/);
    assert.deepEqual(requests[1], {
      url: 'http://127.0.0.1:48081/mining_status',
      method: 'POST',
      body: {}
    });

    await node.startMining(rewardAddress, 3);
    assert.deepEqual(requests.at(-1), {
      url: 'http://127.0.0.1:48081/start_mining',
      method: 'POST',
      body: {
        miner_address: rewardAddress,
        threads_count: 3,
        do_background_mining: false,
        ignore_battery: true
      }
    });
    await node.stopMining();
    assert.deepEqual(requests.at(-1), {
      url: 'http://127.0.0.1:48081/stop_mining',
      method: 'POST',
      body: {}
    });
    await assert.rejects(node.startMining('not-an-address', 2), /valid Numista mainnet address/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('mining REST failures are surfaced instead of reported as successful', async () => {
  const root = tempDirectory();
  try {
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      platform: 'win32',
      fetchImpl: async () => restResponse({ status: 'Failed, wrong address' })
    });

    await assert.rejects(node.startMining(rewardAddress, 1), /Failed, wrong address/);
    await assert.rejects(node.stopMining(), /Failed, wrong address/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('mining status endpoint failures are included in node status', async () => {
  const root = tempDirectory();
  try {
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      platform: 'win32',
      fetchImpl: async url => {
        if (url.endsWith('/json_rpc')) {
          return response({
            height: 44,
            target_height: 50,
            incoming_connections_count: 0,
            outgoing_connections_count: 1
          });
        }
        return { ok: false, status: 404 };
      }
    });
    node.nodeProcess = new EventEmitter();

    const status = await node.getStatus();
    assert.equal(status.online, true);
    assert.equal(status.isMining, false);
    assert.match(status.miningError, /mining_status endpoint returned HTTP 404/);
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
        const passwordFile = args[args.indexOf('--password-file') + 1];
        seen.passwordFile = passwordFile;
        seen.passwordContents = fs.readFileSync(passwordFile, 'utf8');
        const generateIndex = args.indexOf('--generate-new-wallet');
        const walletIndex = args.indexOf('--wallet-file');
        seen.walletPath = generateIndex >= 0 ? args[generateIndex + 1] : args[walletIndex + 1];
        const command = args[args.indexOf('--command') + 1];

        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.stdin = { write: value => { seen.stdin = value; }, end: () => {} };
        child.kill = () => true;
        process.nextTick(() => {
          if (generateIndex >= 0) {
            fs.writeFileSync(`${seen.walletPath}.keys`, 'keys');
            fs.writeFileSync(`${seen.walletPath}.address.txt`, rewardAddress);
            child.stdout.emit('data', Buffer.from(`Address: ${rewardAddress}\nMnemonic seed: ${recoveryPhrase}\n`));
          } else if (command === 'get_balance') {
            child.stdout.emit('data', Buffer.from('Balance: 12.5000, unlocked balance: 4.2500\n'));
          } else if (command.startsWith('transfer ')) {
            child.stdout.emit('data', Buffer.from(`Transaction ID: ${'a'.repeat(64)}\n`));
          } else if (command === 'seed') {
            child.stdout.emit('data', Buffer.from(`Mnemonic seed: ${recoveryPhrase}\n`));
          }
          child.emit('close', 0);
        });
        return child;
      }
    });

    const wallet = await node.createLocalWallet('launch_wallet', 'do-not-log-this');
    assert.deepEqual(wallet, { name: 'launch_wallet', address: rewardAddress, recoveryPhrase, recoveryPhraseError: null });
    assert.equal(seen.executable, path.join(binaryDir, 'monero-wallet-cli.exe'));
    assert.equal(seen.passwordContents, 'do-not-log-this\n');
    assert.equal(seen.args.includes('do-not-log-this'), false);
    assert.equal(fs.existsSync(seen.passwordFile), false);
    assert.deepEqual(node.listWallets(), ['launch_wallet']);
    assert.deepEqual(await node.getLocalWalletStatus('launch_wallet', 'do-not-log-this'), {
      name: 'launch_wallet',
      address: rewardAddress,
      balance: 12.5,
      unlockedBalance: 4.25
    });
    const sent = await node.sendLocalCoins('launch_wallet', 'do-not-log-this', rewardAddress, 0.125);
    assert.deepEqual(sent, { submitted: true, txHash: 'a'.repeat(64) });
    assert.equal(seen.stdin, 'y\n');
    await assert.rejects(node.sendLocalCoins('launch_wallet', 'do-not-log-this', 'bad', 1), /valid Numista mainnet address/);
    await assert.rejects(node.sendLocalCoins('launch_wallet', 'do-not-log-this', rewardAddress, 0), /amount greater than zero/);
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
    'getApiBaseUrl', 'getNodeStatus', 'startNode', 'stopNode', 'restartNode',
    'startMining', 'stopMining', 'listWallets', 'openLocalWallet',
    'createLocalWallet', 'getLocalWalletStatus', 'getWalletSeed', 'sendLocalCoins'
  ]);
  await exposed.api.getApiBaseUrl();
  await exposed.api.getNodeStatus();
  await exposed.api.startNode();
  await exposed.api.stopNode();
  await exposed.api.restartNode();
  await exposed.api.startMining(rewardAddress, 2);
  await exposed.api.stopMining();
  await exposed.api.listWallets();
  await exposed.api.openLocalWallet('wallet', 'password');
  await exposed.api.createLocalWallet('wallet', 'password');
  await exposed.api.getLocalWalletStatus('wallet', 'password');
  await exposed.api.getWalletSeed('wallet', 'password');
  await exposed.api.sendLocalCoins('wallet', 'password', rewardAddress, 1);
  assert.deepEqual(calls, [
    ['numista:get-api-base-url'],
    ['numista:get-node-status'],
    ['numista:start-node'],
    ['numista:stop-node'],
    ['numista:restart-node'],
    ['numista:start-mining', rewardAddress, 2],
    ['numista:stop-mining'],
    ['numista:list-wallets'],
    ['numista:open-wallet', 'wallet', 'password'],
    ['numista:create-wallet', 'wallet', 'password'],
    ['numista:get-wallet-status', 'wallet', 'password'],
    ['numista:get-wallet-seed', 'wallet', 'password'],
    ['numista:send-coins', 'wallet', 'password', rewardAddress, 1]
  ]);
});
