const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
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

test('solo-mining accepts S primary addresses and rejects u deposit subaddresses', async () => {
  const { isPrimaryMiningAddress } = await miningAddressModule;
  assert.equal(isPrimaryMiningAddress(`S${'1'.repeat(94)}`), true);
  assert.equal(isPrimaryMiningAddress(`u${'1'.repeat(94)}`), false);
  assert.equal(isPrimaryMiningAddress('S-not-an-address'), false);
});

test('All-in-One create-wallet IPC returns the generated S primary address', async () => {
  const handlers = {};
  const expectedAddress = `S${'1'.repeat(94)}`;
  class StubNodeController {
    constructor() {}
    stop() { return Promise.resolve({ stopped: true }); }
    createLocalWallet(name, password) {
      return Promise.resolve({ name, password, address: expectedAddress });
    }
  }
  const electron = {
    app: {
      getPath: () => '/tmp/worldtycoon-user-data',
      isPackaged: false,
      whenReady: () => Promise.resolve(),
      on: () => {},
      quit: () => {}
    },
    dialog: { showErrorBox: message => assert.fail(message) },
    ipcMain: { handle: (channel, handler) => { handlers[channel] = handler; } }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./allinone.cjs'), 'utf8'), {
    require: name => {
      if (name === 'electron') return electron;
      if (name === './allinone-node.cjs') return { LocalNodeController: StubNodeController };
      if (name === '../package.json') return { worldtycoonServerUrl: 'https://game.example.com' };
      if (name === './main.cjs') return {};
      throw new Error(`Unexpected require: ${name}`);
    },
    process: { env: { PORT: '49152' }, resourcesPath: '/tmp/resources' },
    URL,
    console
  });
  await new Promise(resolve => setImmediate(resolve));
  const sender = { mainFrame: { url: 'http://127.0.0.1:49152/' } };
  const result = await handlers['numista:create-wallet'](
    { sender, senderFrame: sender.mainFrame },
    'test-player',
    'wallet-password'
  );
  assert.equal(result.address, expectedAddress);
  assert.equal(result.name, 'test-player');
});
