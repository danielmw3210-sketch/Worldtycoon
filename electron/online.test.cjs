const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const configPath = require.resolve('../electron-builder.online.cjs');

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
    require: name => name === 'electron' ? electron : { worldtycoonServerUrl: 'https://game.example.com' },
    URL
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(window.url, 'https://game.example.com');
  assert.equal(window.options.webPreferences.nodeIntegration, false);
  let deniedPermission;
  permissionHandler(null, 'camera', value => { deniedPermission = value; });
  assert.equal(deniedPermission, false);
  let prevented = false;
  const event = { preventDefault: () => { prevented = true; } };
  handlers['will-navigate'](event, 'https://game.example.com/play');
  assert.equal(prevented, false);
  handlers['will-redirect'](event, 'https://checkout.example.com/');
  assert.equal(prevented, true);
  assert.equal(opened[0], 'https://checkout.example.com/');
  assert.equal(handlers.open({ url: 'https://other.example.com/' }).action, 'deny');
});
