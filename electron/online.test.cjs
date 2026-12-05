const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const configPath = require.resolve('../electron-builder.online.cjs');
const apiClientModule = import('../src/apiClient.js');
const miningAddressModule = import('../src/desktopMiningAddress.js');

function configFor(value) {
  if (value === undefined) delete process.env.WORLD_TYCOON_SERVER_URL;
  else process.env.WORLD_TYCOON_SERVER_URL = value;
  delete require.cache[configPath];
  return require(configPath);
}

test('online installer embeds an HTTPS server origin', () => {
  const config = configFor('https://game.example.com:8443/');
  assert.equal(config.extraMetadata.worldtycoonServerUrl, 'https://game.example.com:8443');
  assert.equal(config.extraMetadata.main, 'electron/online.cjs');
});

test('online installer rejects missing or unsafe server URLs', () => {
  for (const value of [undefined, 'http://example.com', 'https://user:pass@example.com',
    'https://example.com/game', 'https://example.com/?token=secret', 'https://example.com/#fragment']) {
    assert.throws(() => configFor(value), /WORLD_TYCOON_SERVER_URL/);
  }
});

test('online window loads the shared server and keeps other origins out', async () => {
  const handlers = {};
  const opened = [];
  let window;
  let permissionHandler;
  class BrowserWindow {
    constructor(options) {
      this.options = options;
      this.webContents = {
        on: (event, handler) => { handlers[event] = handler; },
        setWindowOpenHandler: handler => { handlers.open = handler; }
      };
      window = this;
    }
    async loadURL(url) { this.url = url; }
  }
  const electron = {
    app: { whenReady: () => Promise.resolve(), on: () => {}, quit: () => {} },
    BrowserWindow,
    dialog: { showErrorBox: () => assert.fail('Unexpected error dialog') },
    shell: { openExternal: async url => { opened.push(url); } },
    session: { defaultSession: { setPermissionRequestHandler: handler => { permissionHandler = handler; } } }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./online.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron : { worldtycoonServerUrl: 'https://me.tail6f9a35.ts.net:10000' },
    URL
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(window.url, 'https://me.tail6f9a35.ts.net:10000');
  assert.equal(window.options.webPreferences.nodeIntegration, false);
  let deniedPermission;
  permissionHandler(null, 'camera', value => { deniedPermission = value; });
  assert.equal(deniedPermission, false);
  let prevented = false;
  const event = { preventDefault: () => { prevented = true; } };
  handlers['will-navigate'](event, 'https://me.tail6f9a35.ts.net:10000/play');
  assert.equal(prevented, false);
  handlers['will-redirect'](event, 'https://checkout.example.com/');
  assert.equal(prevented, true);
  assert.equal(opened[0], 'https://checkout.example.com/');
  assert.equal(handlers.open({ url: 'https://other.example.com/' }).action, 'deny');
});

test('API requests use the configured server origin and safely decode JSON responses', async () => {
  const { createApiFetch, installApiClient, readApiJson, resolveApiBaseUrl } = await apiClientModule;
  assert.equal(resolveApiBaseUrl({
    desktopApiBaseUrl: 'https://game.example.com:10000/',
    pageOrigin: 'http://127.0.0.1:3000'
  }), 'https://game.example.com:10000');
  assert.throws(() => resolveApiBaseUrl({
    desktopApiBaseUrl: 'https://game.example.com/game',
    pageOrigin: 'http://127.0.0.1:3000'
  }), /must be an HTTP\(S\) origin/);

  const requests = [];
  const apiFetch = createApiFetch({
    apiBaseUrl: 'https://game.example.com:10000',
    pageOrigin: 'http://127.0.0.1:49152',
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({ username: 'test-player' }), {
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });
  const response = await apiFetch('/api/auth/register?source=desktop', { method: 'POST' });
  assert.equal(requests[0].url, 'https://game.example.com:10000/api/auth/register?source=desktop');
  assert.equal(requests[0].init.method, 'POST');
  assert.deepEqual(await readApiJson(response), { username: 'test-player' });

  const rendererWindow = {
    location: { origin: 'http://127.0.0.1:49152' },
    numistaDesktop: {},
    fetch: async url => {
      requests.push({ url });
      return new Response('[]', { headers: { 'Content-Type': 'application/json' } });
    }
  };
  installApiClient(rendererWindow, 'https://game.example.com:10000');
  await rendererWindow.fetch('/api/plots');
  assert.equal(requests.at(-1).url, 'https://game.example.com:10000/api/plots');
});

test('API client converts HTML and malformed JSON into clear errors', async () => {
  const { createApiFetch, readApiJson } = await apiClientModule;
  const apiFetch = createApiFetch({
    apiBaseUrl: 'https://game.example.com',
    pageOrigin: 'http://127.0.0.1:49152',
    fetchImpl: async () => new Response('<html>not an API</html>', {
      headers: { 'Content-Type': 'text/html' }
    })
  });
  const response = await apiFetch('/api/auth/register');
  assert.equal(response.status, 502);
  await assert.rejects(readApiJson(response), /non-JSON response/);

  const invalidJsonClient = createApiFetch({
    apiBaseUrl: 'https://game.example.com',
    pageOrigin: 'http://127.0.0.1:49152',
    fetchImpl: async () => new Response('{not json', {
      headers: { 'Content-Type': 'application/json' }
    })
  });
  const invalidJsonResponse = await invalidJsonClient('/api/auth/register');
  await assert.rejects(readApiJson(invalidJsonResponse), /invalid JSON/);
});

test('API client reports server errors and unreachable origins clearly', async () => {
  const { createApiFetch, readApiJson } = await apiClientModule;
  const failingClient = createApiFetch({
    apiBaseUrl: 'https://game.example.com',
    pageOrigin: 'http://127.0.0.1:49152',
    fetchImpl: async () => new Response(JSON.stringify({ error: 'Registration is disabled' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    })
  });
  const response = await failingClient('/api/auth/register');
  await assert.rejects(readApiJson(response), error => {
    assert.match(error.message, /Registration is disabled/);
    assert.equal(error.status, 403);
    return true;
  });

  const offlineClient = createApiFetch({
    apiBaseUrl: 'https://game.example.com',
    pageOrigin: 'http://127.0.0.1:49152',
    fetchImpl: async () => { throw new TypeError('network down'); }
  });
  await assert.rejects(offlineClient('/api/auth/register'), /Unable to reach the Worldtycoon API/);
});

test('solo-mining accepts S primary addresses and rejects U deposit subaddresses', async () => {
  const { isPrimaryMiningAddress } = await miningAddressModule;
  assert.equal(isPrimaryMiningAddress(`S${'1'.repeat(94)}`), true);
  assert.equal(isPrimaryMiningAddress(`U${'1'.repeat(94)}`), false);
  assert.equal(isPrimaryMiningAddress('S-not-an-address'), false);
});

test('All-in-One wallet IPC uses wallet RPC, converts atomic balances, and stops its process', async () => {
  const handlers = {};
  const expectedAddress = `S${'1'.repeat(94)}`;
  const expectedSubaddress = `U${'2'.repeat(94)}`;
  const recoveryPhrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual adapt';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worldtycoon-wallet-rpc-'));
  const walletDir = path.join(root, 'user-data', 'numista-wallets');
  const binaryPath = path.join(root, 'resources', 'bin', 'win', 'monero-wallet-rpc.exe');
  fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
  fs.writeFileSync(binaryPath, '');
  const calls = [];
  const child = new EventEmitter();
  child.exitCode = null;
  child.kill = signal => {
    child.exitCode = 0;
    child.emit('exit', 0, signal);
    return true;
  };
  const responses = {
    get_version: { version: 1 },
    create_wallet: {},
    open_wallet: {},
    get_address: { address: expectedAddress },
    query_key: { key: recoveryPhrase },
    refresh: {},
    get_balance: {
      balance: 12500000000000,
      unlocked_balance: 4250000000000,
      blocks_to_unlock: 60
    },
    transfer: { tx_hash: 'a'.repeat(64) },
    close_wallet: {}
  };
  const rpcOverrides = new Map();
  let lockCalls = 0;
  const appListeners = {};
  const electron = {
    app: {
      getPath: () => path.join(root, 'user-data'),
      isPackaged: true,
      whenReady: () => Promise.resolve(),
      requestSingleInstanceLock: () => { lockCalls += 1; return true; },
      on: (event, handler) => { appListeners[event] = handler; },
      quit: () => {}
    },
    Menu: {
      buildFromTemplate: template => template,
      setApplicationMenu: () => {}
    },
    BrowserWindow: class {},
    dialog: { showErrorBox: message => assert.fail(message) },
    ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; } }
  };
  try {
    vm.runInNewContext(fs.readFileSync(require.resolve('./allinone.cjs'), 'utf8'), {
      require: name => {
        if (name === 'electron') return electron;
        if (name === 'node:child_process') return { spawn: (...args) => { calls.push({ spawn: args }); return child; } };
        if (name === 'node:crypto') return require('node:crypto');
        if (name === 'node:fs') return fs;
        if (name === 'node:net') return require('node:net');
        if (name === 'node:path') return path;
        if (name === './allinone-node.cjs') return {
          LocalNodeController: class {
            constructor() {}
            stop() { return Promise.resolve({ stopped: true }); }
          },
          assertAddress: address => assert.match(address, /^S[1-9A-HJ-NP-Za-km-z]{49,119}$/),
          assertWalletInput: (name, password) => {
            assert.match(name, /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/);
            assert.equal(password, 'wallet-password');
          }
        };
        if (name === './l2-runtime.cjs') return { L2RuntimeController: class {} };
        if (name === './startup-log.cjs') return { writeStartupLog: () => {} };
        if (name === '../package.json') return { worldtycoonServerUrl: 'https://game.example.com' };
        if (name === './gpu-sidecar.cjs') return { getSidecarStatus: async () => ({}), preflightStratumPorts: async () => ({ cpu: {}, gpu: {} }) };
        if (name === './main.cjs') return { startGame: async () => {} };
        throw new Error(`Unexpected require: ${name}`);
      },
      process: { env: { PORT: '49152' }, argv: ['electron', 'app', '--worldtycoon-network=mainnet'], resourcesPath: path.join(root, 'resources') },
      __dirname: path.dirname(require.resolve('./allinone.cjs')),
      AbortSignal,
      setTimeout,
      clearTimeout,
      fetch: async (url, options) => {
        assert.equal(url, 'http://127.0.0.1:48084/json_rpc');
        const request = JSON.parse(options.body);
        calls.push({ request });
        if (request.method === 'create_wallet') {
          fs.writeFileSync(path.join(walletDir, `${request.params.filename}.keys`), 'keys');
        }
        const payload = rpcOverrides.has(request.method)
          ? rpcOverrides.get(request.method)
          : { result: responses[request.method] };
        return {
          ok: true,
          status: 200,
          text: async () => typeof payload === 'string' ? payload : JSON.stringify(payload)
        };
      },
      URL,
      console
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(lockCalls, 1);
    const sender = { mainFrame: { url: 'https://game.example.com/' } };
    const event = { sender, senderFrame: sender.mainFrame };
    const result = await handlers['numista:create-wallet'](
      event,
      `${path.join(root, 'outside-directory', 'test-player.keys')}`,
      'wallet-password'
    );
    assert.deepEqual({ ...result }, {
      name: 'test-player',
      address: expectedAddress,
      balance: 12.5,
      unlockedBalance: 4.25,
      blocks_to_unlock: 60,
      recoveryPhrase
    });
    assert.deepEqual(handlers['numista:list-wallets'](event), ['test-player']);
    const status = await handlers['numista:get-wallet-status'](event, 'test-player', 'wallet-password');
    assert.equal(status.blocks_to_unlock, 60);
    const sent = await handlers['numista:send-num'](event, 'test-player', 'wallet-password', expectedAddress, 0.125);
    assert.deepEqual({ ...sent }, { submitted: true, txHash: 'a'.repeat(64) });
    const sentPadded = await handlers['numista:send-num'](event, 'test-player', 'wallet-password', `  ${expectedAddress}\n`, 0.125);
    assert.equal(sentPadded.txHash, 'a'.repeat(64));
    const sentToSubaddress = await handlers['numista:send-num'](
      event,
      'test-player',
      'wallet-password',
      expectedSubaddress,
      0.25
    );
    assert.deepEqual({ ...sentToSubaddress }, { submitted: true, txHash: 'a'.repeat(64) });
    for (const invalidAddress of [
      'not-an-address',
      `T${'1'.repeat(94)}`,
      `U${'0'.repeat(94)}`,
      `U${'1'.repeat(93)}`
    ]) {
      await assert.rejects(
        handlers['numista:send-num'](event, 'test-player', 'wallet-password', invalidAddress, 0.125),
        /valid Numista mainnet address starting with S or U/
      );
    }
    assert.equal((await handlers['numista:get-open-wallet-status'](event)).address, expectedAddress);
    fs.writeFileSync(path.join(walletDir, 'existing.keys'), 'keys');
    const opened = await handlers['numista:open-wallet'](
      event,
      `C:\\wallets\\existing.keys`,
      'wallet-password'
    );
    assert.equal(opened.name, 'existing');
    const seed = await handlers['numista:get-wallet-seed'](event, 'existing', 'wallet-password');
    assert.equal(seed.recoveryPhrase, recoveryPhrase);
    const recoverySeed = await handlers['numista:get-recovery-seed'](event, 'existing', 'wallet-password');
    assert.equal(recoverySeed.recoveryPhrase, recoveryPhrase);
    rpcOverrides.set('query_key', { key: recoveryPhrase });
    assert.equal(
      (await handlers['numista:get-recovery-seed'](event, 'existing', 'wallet-password')).recoveryPhrase,
      recoveryPhrase
    );
    rpcOverrides.set('query_key', JSON.stringify({ result: { key: ` ${recoveryPhrase} ` } }));
    assert.equal(
      (await handlers['numista:get-recovery-seed'](event, 'existing', 'wallet-password')).recoveryPhrase,
      recoveryPhrase
    );
    rpcOverrides.set('query_key', 'not valid JSON');
    await assert.rejects(
      handlers['numista:get-recovery-seed'](event, 'existing', 'wallet-password'),
      /Wallet RPC query_key returned invalid JSON/
    );
    rpcOverrides.set('query_key', {
      error: { code: -1, message: 'Wallet is view-only and has no recovery seed.' }
    });
    await assert.rejects(
      handlers['numista:get-recovery-seed'](event, 'existing', 'wallet-password'),
      /Wallet RPC query_key failed: Wallet is view-only and has no recovery seed/
    );
    rpcOverrides.delete('query_key');
    const requests = calls.filter(call => call.request).map(call => call.request);
    assert.ok(requests.some(request => request.method === 'refresh'));
    const createIndex = requests.findIndex(request => request.method === 'create_wallet');
    assert.deepEqual(requests.slice(createIndex, createIndex + 4).map(request => request.method), [
      'create_wallet', 'refresh', 'get_balance', 'get_address'
    ]);
    assert.deepEqual(requests[createIndex].params, {
      filename: 'test-player',
      password: 'wallet-password',
      language: 'English'
    });
    assert.deepEqual(requests.filter(request => request.method === 'query_key').map(request => request.params), [
      { key_type: 'mnemonic' },
      { key_type: 'mnemonic' },
      { key_type: 'mnemonic' },
      { key_type: 'mnemonic' },
      { key_type: 'mnemonic' },
      { key_type: 'mnemonic' },
      { key_type: 'mnemonic' }
    ]);
    const openIndex = requests.findIndex(request => request.method === 'open_wallet');
    assert.deepEqual(requests.slice(openIndex, openIndex + 4).map(request => request.method), [
      'open_wallet', 'refresh', 'get_balance', 'get_address'
    ]);
    assert.equal(requests[openIndex].params.filename, 'existing');
    assert.deepEqual(requests.filter(request => request.method === 'transfer').map(request => request.params.destinations), [
      [{ address: expectedAddress, amount: 125000000000 }],
      [{ address: expectedAddress, amount: 125000000000 }],
      [{ address: expectedSubaddress, amount: 250000000000 }]
    ]);
    const spawned = calls.find(call => call.spawn).spawn;
    assert.equal(spawned[0], binaryPath);
    assert.deepEqual(Array.from(spawned[1]), [
      '--rpc-bind-ip=127.0.0.1',
      '--rpc-bind-port=48084',
      '--disable-rpc-login',
      '--wallet-dir', walletDir,
      '--daemon-address', '127.0.0.1:48081',
      '--numista-mainnet'
    ]);
    let prevented = false;
    appListeners['before-quit']({ preventDefault: () => { prevented = true; } });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(prevented, true);
    assert.equal(child.exitCode, 0);
    assert.equal(spawned[2].stdio[1], 'ignore');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Numista mainnet recipient validation accepts S and u addresses', async () => {
  const { isNumistaMainnetAddress, addressProblem, withdrawProblem } = await import('../src/utils/numistaAddress.js');
  const body = '1'.repeat(94);
  assert.equal(isNumistaMainnetAddress(`  S${body}  `), true);
  assert.equal(isNumistaMainnetAddress(`U${body}`), true);
  assert.equal(isNumistaMainnetAddress('UGM74XJMaxyQWdouZDCxdQfXk2GngMDEm75qESw9QJ6yeZXXosM8a6iHwhzQYiixNb8QQixPHAJ19V98ZrPxfW6P1KqWmQdgp'), true);
  assert.equal(isNumistaMainnetAddress(`S${'1'.repeat(105)}`), true);
  assert.equal(isNumistaMainnetAddress(`T${body}`), false);
  assert.equal(isNumistaMainnetAddress(`S${'1'.repeat(93)}`), false);
  assert.equal(isNumistaMainnetAddress(`S${'0'.repeat(94)}`), false);
  assert.match(addressProblem(`T${body}`), /start with S/);
  const address = `U${body}`;
  assert.equal(withdrawProblem({ address, amount: '1', balance: 5 }), null);
  assert.match(withdrawProblem({ address, amount: '0', balance: 5 }), /greater than 0/);
  assert.match(withdrawProblem({ address, amount: '9', balance: 5 }), /exceeds/);
  assert.match(withdrawProblem({ address, amount: '1', balance: 5, ready: false }), /unlocked/);
});
