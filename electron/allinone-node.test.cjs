const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const express = require('express');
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

function allInOneBuilderConfig() {
  const loadedModule = { exports: {} };
  const configPath = path.join(__dirname, '..', 'electron-builder.allinone.cjs');
  vm.runInNewContext(fs.readFileSync(configPath, 'utf8'), {
    require: name => {
      if (name === 'node:fs') return { existsSync: () => true };
      if (name === 'node:path') return path;
      throw new Error(`Unexpected require: ${name}`);
    },
    __dirname: path.resolve(__dirname, '..'),
    module: loadedModule,
    process: { env: {} },
    URL
  });
  return loadedModule.exports;
}

test('All-in-One package includes wallet routes and their shared source dependencies', () => {
  const config = allInOneBuilderConfig();
  const projectRoot = path.resolve(__dirname, '..');

  assert.ok(fs.existsSync(path.join(projectRoot, 'server/routes/walletRoutes.js')));
  assert.ok(config.files.includes('server/**/*'));
  assert.ok(config.files.includes('src/utils/numistaAddress.js'));
  assert.ok(config.files.includes('src/components/sprites.js'));
  assert.ok(config.files.includes('server/l2-solana/**/*'));
  assert.ok(config.asarUnpack.includes('server/l2-solana/**/*'));
});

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
      fetchImpl: async (url, options) => {
        if (url.endsWith('/stop_daemon')) {
          child.exitCode = 0;
          child.emit('exit', 0, null);
          return restResponse({ status: 'OK' });
        }
        return response({ height: 12, target_height: 12 });
      },
      startupTimeoutMs: 1000
    });

    assert.deepEqual(await node.getStatus(), {
      online: false,
      state: 'stopped',
      error: null,
      height: 0,
      targetHeight: 0,
      incomingPeers: 0,
      outgoingPeers: 0,
      peers: 0,
      networkHashrate: 0,
      hashrate: 0,
      miningThreads: 0,
      blocksFound: 0,
      isMining: false,
      logs: []
    });
    await node.start();
    assert.equal(node.chainDir, path.join(root, 'user-data', 'numista-chain'));
    assert.equal(calls[0][0], path.join(binaryDir, 'monerod.exe'));
    assert.deepEqual(calls[0][1], [
      '--non-interactive',
      '--numista-mainnet',
      '--data-dir', node.chainDir,
      '--rpc-bind-ip=127.0.0.1',
      '--rpc-bind-port=48081',
      '--add-priority-node=79.72.95.24:48080'
    ]);
    assert.equal(calls[0][1].includes('--restricted-rpc'), false);
    assert.equal(calls[0][2].cwd, node.chainDir);

    assert.equal((await node.getStatus()).state, 'running');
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

test('an existing loopback daemon is adopted without spawning or stopping it', async () => {
  const root = tempDirectory();
  let spawnCalls = 0;
  try {
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      platform: 'win32',
      spawnProcess: () => { spawnCalls += 1; throw new Error('Should not spawn'); },
      fetchImpl: async (url, options) => {
        if (url.endsWith('/get_info') && !options?.method) {
          return restResponse({ status: 'OK' });
        }
        if (url.endsWith('/json_rpc')) {
          return response({
            status: 'OK',
            height: 12,
            target_height: 12,
            difficulty: 1200,
            target: 120,
            incoming_connections_count: 0,
            outgoing_connections_count: 0
          });
        }
        if (url.endsWith('/mining_status')) return restResponse({ active: false });
        throw new Error(`Unexpected daemon request: ${url}`);
      }
    });

    assert.deepEqual(await node.start(), { started: true, external: true });
    assert.equal((await node.getStatus()).online, true);
    assert.deepEqual(await node.stop(), { stopped: true, external: true });
    assert.equal(spawnCalls, 0);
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
      fetchImpl: async () => {
        const error = new Error('ECONNREFUSED');
        error.code = 'ECONNREFUSED';
        throw error;
      },
      startupTimeoutMs: 1000
    });

    await node.start();
    await new Promise(resolve => setImmediate(resolve));
    const status = await node.getStatus();
    assert.equal(status.state, 'stopped');
    assert.match(status.error, /Node exited \(code 1\)/);
    assert.match(status.logs.join('\n'), /unrecognised option '--numista-mainnet'/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a starting node can be stopped through the REST endpoint and becomes stopped', async () => {
  const root = tempDirectory();
  try {
    createBinaries(root);
    const child = new EventEmitter();
    child.exitCode = null;
    child.kill = () => {
      child.exitCode = 0;
      child.emit('exit', 0, null);
      return true;
    };
    const requests = [];
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      projectRoot: root,
      platform: 'win32',
      spawnProcess: () => child,
      fetchImpl: async (url, options) => {
        requests.push({ url, options });
        if (url.endsWith('/stop_daemon')) {
          child.exitCode = 0;
          child.emit('exit', 0, null);
          return restResponse({ status: 'OK' });
        }
        const error = new Error('ECONNREFUSED');
        error.code = 'ECONNREFUSED';
        throw error;
      }
    });

    await node.start();
    assert.equal((await node.getStatus()).state, 'starting');
    assert.deepEqual(await node.stop(), { stopped: true });
    assert.equal(requests[0].url, 'http://127.0.0.1:48081/get_info');
    assert.equal(requests[2].url, 'http://127.0.0.1:48081/stop_daemon');
    assert.equal(requests[2].options.method, 'POST');
    assert.equal(requests[2].options.body, '{}');
    assert.equal((await node.getStatus()).state, 'stopped');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('status reports node and REST mining state, and mining uses bounded REST parameters', async () => {
  const root = tempDirectory();
  const requests = [];
  let nodeInfo = {
    height: 44,
    target_height: 50,
    difficulty: 1200,
    target: 120,
    incoming_connections_count: 2,
    outgoing_connections_count: 3
  };
  try {
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      platform: 'win32',
      startupTimeoutMs: 1000,
      cpuCount: 4,
      fetchImpl: async (url, options) => {
        const body = JSON.parse(options.body);
        requests.push({ url, method: options.method, body });
        if (url.endsWith('/json_rpc') && body.method === 'get_info') {
          return response(nodeInfo);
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
      state: 'running',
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

    nodeInfo = { ...nodeInfo, height: 50, target_height: 50 };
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
      fetchImpl: async url => url.endsWith('/json_rpc')
        ? response({ height: 10, target_height: 10 })
        : restResponse({ status: 'Failed, wrong address' })
    });
    node.nodeProcess = new EventEmitter();
    node.nodeExit = null;

    await assert.rejects(node.startMining(rewardAddress, 1), /Failed, wrong address/);
    await assert.rejects(node.stopMining(), /Failed, wrong address/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('mining is rejected while the local node is stopped or syncing', async () => {
  const root = tempDirectory();
  try {
    let nodeInfo = { height: 8, target_height: 10 };
    const node = new LocalNodeController({
      userDataPath: path.join(root, 'user-data'),
      platform: 'win32',
      fetchImpl: async url => {
        if (url.endsWith('/json_rpc')) return response(nodeInfo);
        return restResponse({ status: 'OK' });
      }
    });

    await assert.rejects(node.startMining(rewardAddress, 1), /Start the local node/);
    node.nodeProcess = new EventEmitter();
    node.nodeExit = null;
    await assert.rejects(node.startMining(rewardAddress, 1), /Sync the local node before mining \(height 8 of 10\)/);
    nodeInfo = { height: 10, target_height: 10 };
    assert.deepEqual(await node.startMining(rewardAddress, 1), { started: true });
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
      spawnProcess: (executable, args, options) => {
        seen.executable = executable;
        seen.args = args;
        if (args.includes('--generate-new-wallet')) seen.creationStdio = options.stdio;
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
    assert.equal(seen.args[seen.args.indexOf('--mnemonic-language') + 1], 'English');
    assert.equal(seen.args[seen.args.indexOf('--command') + 1], 'exit');
    assert.deepEqual(seen.creationStdio, ['ignore', 'pipe', 'pipe']);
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
  let startupErrorListener;
  let removedStartupErrorListener;
  const calls = [];
  vm.runInNewContext(source, {
    require: name => {
      assert.equal(name, 'electron');
      return {
        contextBridge: { exposeInMainWorld: (key, api) => { exposed = { key, api }; } },
        ipcRenderer: {
          invoke: (...args) => { calls.push(args); return Promise.resolve(); },
          on: (channel, listener) => {
            assert.equal(channel, 'allinone:startup-error');
            startupErrorListener = listener;
          },
          removeListener: (channel, listener) => {
            assert.equal(channel, 'allinone:startup-error');
            removedStartupErrorListener = listener;
          }
        }
      };
    }
  });

  assert.equal(exposed.key, 'numistaDesktop');
  assert.deepEqual(Object.keys(exposed.api), [
    'getApiBaseUrl', 'chooseNetwork', 'onStartupError', 'openNetworkLoader', 'getNetworkMode',
    'getGpuSidecarStatus', 'getNodeStatus', 'startNode', 'stopNode', 'restartNode',
    'startMining', 'stopMining', 'listWallets', 'openLocalWallet',
    'createLocalWallet', 'getLocalWalletStatus', 'getOpenLocalWalletStatus',
    'getWalletSeed', 'sendLocalCoins'
  ]);
  let startupError;
  const unsubscribe = exposed.api.onStartupError(message => { startupError = message; });
  startupErrorListener({}, 'Server failed to start.');
  assert.equal(startupError, 'Server failed to start.');
  unsubscribe();
  assert.equal(removedStartupErrorListener, startupErrorListener);
  await exposed.api.getApiBaseUrl();
  await exposed.api.chooseNetwork('testnet');
  await exposed.api.openNetworkLoader();
  await exposed.api.getNetworkMode();
  await exposed.api.getGpuSidecarStatus();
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
  await exposed.api.getOpenLocalWalletStatus();
  await exposed.api.getWalletSeed('wallet', 'password');
  await exposed.api.sendLocalCoins('wallet', 'password', rewardAddress, 1);
  assert.deepEqual(calls, [
    ['allinone:get-api-base-url'],
    ['allinone:choose-network', 'testnet'],
    ['allinone:open-network-loader'],
    ['allinone:get-network-mode'],
    ['numista:get-gpu-sidecar-status'],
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
    ['numista:get-open-wallet-status'],
    ['numista:get-recovery-seed', 'wallet', 'password'],
    ['numista:send-num', 'wallet', 'password', rewardAddress, 1]
  ]);
});

test('All-in-One app opens the hosted game without starting the local node', async () => {
  let nodeStartCalls = 0;
  let mainLoaded = false;
  let menuTemplate;
  const env = { NUMISTA_ALL_IN_ONE: '1' };
  class StubNodeController {
    constructor() {}
    start() { nodeStartCalls += 1; }
    stop() { return Promise.resolve({ stopped: true }); }
    getStatus() { return Promise.resolve({ state: 'stopped' }); }
  }
  const electron = {
    app: {
      getPath: () => '/tmp/worldtycoon-user-data',
      isPackaged: false,
      whenReady: () => Promise.resolve(),
      requestSingleInstanceLock: () => true,
      on: () => {},
      relaunch: () => assert.fail('Unexpected network relaunch'),
      quit: () => {}
    },
    Menu: {
      buildFromTemplate: template => { menuTemplate = template; return template; },
      setApplicationMenu: () => {}
    },
    BrowserWindow: class {},
    dialog: { showErrorBox: message => assert.fail(message) },
    ipcMain: { handle: () => {} }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'allinone.cjs'), 'utf8'), {
    require: name => {
      if (name === 'electron') return electron;
      if (name === 'node:child_process') return { spawn: () => assert.fail('Unexpected process spawn') };
      if (name === 'node:crypto') return require('node:crypto');
      if (name === 'node:fs') return fs;
      if (name === 'node:net') return require('node:net');
      if (name === 'node:path') return path;
      if (name === './allinone-node.cjs') return {
        LocalNodeController: StubNodeController,
        assertAddress,
        assertWalletInput: () => {}
      };
      if (name === './l2-runtime.cjs') return { L2RuntimeController: class {} };
      if (name === './startup-log.cjs') return { writeStartupLog: () => {} };
      if (name === '../package.json') return { worldtycoonServerUrl: 'https://me.tail6f9a35.ts.net:10000' };
      if (name === './gpu-sidecar.cjs') return { getSidecarStatus: async () => ({}), preflightStratumPorts: async () => ({ cpu: {}, gpu: {} }) };
      if (name === './main.cjs') {
        return { startGame: async () => { mainLoaded = true; } };
      }
      throw new Error(`Unexpected require: ${name}`);
    },
    process: { env, argv: ['electron', 'app', '--worldtycoon-network=mainnet'], resourcesPath: '/tmp/resources' },
    __dirname,
    URL,
    console
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodeStartCalls, 0);
  assert.equal(mainLoaded, true);
  assert.equal(env.PORT, undefined);
  assert.equal(env.NUMISTA_DAEMON_RPC, undefined);
  assert.equal(env.L2_RPC_URL, undefined);
  assert.equal(env.WORLD_TYCOON_SERVER_URL, 'https://me.tail6f9a35.ts.net:10000');
  assert.match(menuTemplate[0].submenu[0].label, /Mainnet/);
});

async function verifyLoaderToGameWindow(mode) {
  const root = tempDirectory();
  const handlers = new Map();
  let loader;
  let loadedMain = false;
  let l2Options;
  let l2Started = false;
  const hostedChecks = [];
  let localServerStarts = 0;
  let gameWindow;
  let gameWindowReadyWhenLoaderClosed = false;
  const env = { NUMISTA_ALL_IN_ONE: '1' };
  class StubBrowserWindow {
    constructor() {
      this.webContents = { id: 21 };
      this.listeners = {};
      loader = this;
    }
    on(name, callback) { this.listeners[name] = callback; }
    loadFile() { return Promise.resolve(); }
    close() {
      gameWindowReadyWhenLoaderClosed = Boolean(gameWindow?.shown && gameWindow?.focused);
      this.listeners.closed?.();
    }
    isDestroyed() { return false; }
    focus() {}
  }
  const electron = {
    app: {
      getPath: name => path.join(root, name),
      isPackaged: false,
      whenReady: () => Promise.resolve(),
      requestSingleInstanceLock: () => true,
      on: () => {},
      quit: () => {}
    },
    BrowserWindow: StubBrowserWindow,
    Menu: { buildFromTemplate: template => template, setApplicationMenu: () => {} },
    dialog: { showErrorBox: message => assert.fail(message) },
    ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }
  };
  const gameWindowElectron = {
    app: {
      getPath: name => path.join(root, name),
      on: () => {}
    },
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super();
        this.options = options;
        this.webContents = new EventEmitter();
        this.webContents.setWindowOpenHandler = () => {};
        gameWindow = this;
      }
      async loadURL(url) {
        if (mode === 'mainnet') assert.deepEqual(hostedChecks, ['https://game.example.com/']);
        if (mode === 'testnet') assert.equal(l2Started, true);
        this.url = url;
        process.nextTick(() => this.emit('ready-to-show'));
      }
      show() { this.shown = true; }
      focus() { this.focused = true; }
      isDestroyed() { return false; }
      destroy() { this.destroyed = true; }
    },
    shell: { openExternal: () => Promise.resolve() },
    dialog: { showErrorBox: message => assert.fail(message) }
  };
  const gameModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), {
    require: name => {
      if (name === 'electron') return gameWindowElectron;
      if (name === 'node:crypto') return require('node:crypto');
      if (name === 'node:fs') return fs;
      if (name === 'node:net') return require('node:net');
      if (name === 'node:path') return path;
      if (name === './startup-log.cjs') return require('./startup-log.cjs');
      throw new Error(`Unexpected main process require: ${name}`);
    },
    process: { env, platform: 'linux' },
    module: gameModule,
    __dirname,
    URL,
    AbortSignal,
    fetch,
    setTimeout,
    clearTimeout,
    console
  });
  let expressServer;
  try {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'allinone.cjs'), 'utf8'), {
      require: name => {
        if (name === 'electron') return electron;
        if (name === 'node:child_process') return { spawn: () => assert.fail('Unexpected process spawn') };
        if (name === 'node:crypto') return require('node:crypto');
        if (name === 'node:fs') return fs;
        if (name === 'node:net') return require('node:net');
        if (name === 'node:path') return path;
        if (name === './allinone-node.cjs') return {
          LocalNodeController: class {},
          assertAddress,
          assertWalletInput: () => {}
        };
        if (name === './l2-runtime.cjs') return {
          L2RuntimeController: class {
            constructor(options) { l2Options = options; }
            async start() { l2Started = true; }
            async stop() { return { stopped: true }; }
          }
        };
        if (name === './startup-log.cjs') return { writeStartupLog: () => {} };
        if (name === '../package.json') return { worldtycoonServerUrl: 'https://game.example.com' };
        if (name === './gpu-sidecar.cjs') return {
          getSidecarStatus: async () => ({}),
          preflightStratumPorts: async () => mode === 'testnet'
            ? assert.fail('Testnet must not preflight Mainnet Stratum ports')
            : ({ cpu: {}, gpu: {} })
        };
        if (name === './main.cjs') {
          return {
            startGame: options => {
                assert.equal(options.hostedServiceUrl, mode === 'mainnet' ? 'https://game.example.com' : undefined);
                return gameModule.exports.startGame({
                  ...options,
                  startServer: () => {
                    localServerStarts += 1;
                    if (mode === 'mainnet') assert.fail('Mainnet must not start a local Express server');
                    assert.equal(l2Started, true, 'Testnet L2 must be ready before starting the local game server');
                    return new Promise(resolve => {
                      const distDir = path.join(root, 'dist');
                      fs.mkdirSync(distDir, { recursive: true });
                      fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><title>Worldtycoon packaged UI</title>');
                      const app = express();
                      app.use(express.static(distDir));
                      expressServer = app.listen(Number(env.PORT), '127.0.0.1', resolve);
                    });
                  },
                  fetchImpl: mode === 'mainnet' ? async url => {
                    hostedChecks.push(url);
                    assert.equal(url, 'https://game.example.com/');
                    return { ok: true, status: 200 };
                  } : async (...args) => {
                    const response = await fetch(...args);
                    assert.equal(response.status, 200);
                    assert.match(await response.clone().text(), /Worldtycoon packaged UI/);
                    return response;
                  }
                }).then(() => { loadedMain = true; });
            }
          };
        }
        throw new Error(`Unexpected require: ${name}`);
      },
      process: { env, argv: ['electron', 'app'], resourcesPath: path.join(root, 'resources') },
      __dirname,
      URL,
      console
    });

    await new Promise(resolve => setImmediate(resolve));
    const choose = handlers.get('allinone:choose-network');
    await assert.rejects(choose({ sender: { id: 99 } }, mode), /trusted loader/);
    await choose({ sender: loader.webContents }, mode);

    const testnetDir = path.join(root, 'appData', 'Worldtycoon', 'l2-testnet');
    assert.equal(l2Started, mode === 'testnet');
    if (mode === 'testnet') {
      assert.equal(l2Options.dataDir, path.join(testnetDir, 'runtime'));
      assert.equal(l2Options.startupLogPath, path.join(root, 'userData', 'allinone-startup.log'));
      assert.equal(env.NUMISTA_NETWORK, 'testnet');
      assert.equal(env.NUMISTA_CHAIN_MODE, 'simulate');
      assert.equal(env.NUMISTA_DATA_DIR, path.join(testnetDir, 'game-data'));
      assert.match(fs.readFileSync(path.join(testnetDir, 'player-secret'), 'utf8'), /^[a-f0-9]{64}\n$/);
      assert.equal(fs.existsSync(path.join(root, 'userData', 'data')), false);
    } else {
      assert.equal(env.NUMISTA_NETWORK, 'mainnet');
      assert.equal(env.NUMISTA_CHAIN_MODE, 'live');
      assert.equal(env.WORLD_TYCOON_SERVER_URL, 'https://game.example.com');
      assert.equal(env.NUMISTA_DAEMON_RPC, undefined);
      assert.equal(env.L2_RPC_URL, undefined);
      assert.equal(l2Options, undefined);
      assert.deepEqual(hostedChecks, ['https://game.example.com/']);
      assert.equal(localServerStarts, 0);
      assert.equal(env.PORT, undefined);
    }
    if (mode === 'testnet') {
      assert.ok(Number(env.PORT) > 0 && Number(env.PORT) <= 65535);
      assert.equal(localServerStarts, 1);
      assert.deepEqual(hostedChecks, []);
    }
    assert.equal(env.NUMISTA_STARTUP_LOG, path.join(root, 'userData', 'allinone-startup.log'));
    assert.equal(loadedMain, true);
    assert.equal(gameWindow.shown, true);
    assert.equal(gameWindow.focused, true);
    assert.equal(gameWindow.options.show, true);
    assert.equal(new URL(gameWindow.url).origin, mode === 'testnet'
      ? `http://127.0.0.1:${env.PORT}`
      : 'https://game.example.com');
    assert.equal(new URL(gameWindow.url).search, mode === 'testnet' ? '?network=testnet' : '');
    const sender = { mainFrame: { url: gameWindow.url } };
    const apiBaseUrl = await handlers.get('allinone:get-api-base-url')({
      sender,
      senderFrame: sender.mainFrame
    });
    assert.equal(apiBaseUrl, mode === 'testnet'
      ? `http://127.0.0.1:${env.PORT}`
      : 'https://game.example.com');
    assert.equal(l2Started, mode === 'testnet');
    assert.equal(gameWindowReadyWhenLoaderClosed, true);
  } finally {
    if (expressServer?.listening) await new Promise(resolve => expressServer.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('network loader verifies hosted Mainnet service before opening the game window', () =>
  verifyLoaderToGameWindow('mainnet'));

test('network loader verifies local L2 before starting the isolated Testnet game server', () =>
  verifyLoaderToGameWindow('testnet'));
