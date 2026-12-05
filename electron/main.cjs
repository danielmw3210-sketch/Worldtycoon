const { app, BrowserWindow, dialog, shell } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { writeStartupLog } = require('./startup-log.cjs');

if (process.env.NUMISTA_PACKAGED_SMOKE_TEST === '1') {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('no-sandbox');
}

function reservePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(error => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForApi(origin, fetchImpl = fetch) {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetchImpl(`${origin}/`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
      lastError = new Error(`Local game server returned HTTP ${response.status}.`);
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`The local game server did not start in time${lastError ? `: ${lastError.message}` : '.'}`);
}

function configuredHostedGameUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('WORLD_TYCOON_SERVER_URL must be a public HTTPS origin.');
  }
  if (url.protocol !== 'https:' || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) {
    throw new Error('WORLD_TYCOON_SERVER_URL must be a public HTTPS origin without credentials, a path, query or fragment.');
  }
  return url.origin;
}

async function waitForHostedService(origin, fetchImpl = fetch) {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetchImpl(`${origin}/`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
      lastError = new Error(`Hosted game service returned HTTP ${response.status}.`);
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error(`The hosted game service did not become available${lastError ? `: ${lastError.message}` : '.'}`);
}

async function smokeTestPackagedRenderer(window, startupLogPath) {
  const deadline = Date.now() + 45000;
  let lastState = 'The renderer did not expose a document.';
  while (Date.now() < deadline && !window.isDestroyed()) {
    try {
      const state = await window.webContents.executeJavaScript(`(() => {
        const root = document.querySelector('#root');
        const button = [...(root?.querySelectorAll('button') || [])]
          .find(item => item.textContent.includes('L2 Fast Solana Mode'));
        const rect = button?.getBoundingClientRect();
        const style = button && getComputedStyle(button);
        return {
          text: root?.innerText || '',
          hasContent: Boolean(root?.children.length && root.innerText.trim()),
          testnet: document.documentElement.dataset.desktopNetworkMode === 'testnet',
          visibleL2Control: Boolean(button && rect.width > 0 && rect.height > 0 &&
            style.visibility !== 'hidden' && style.display !== 'none')
        };
      })()`);
      lastState = JSON.stringify(state);
      if (state.hasContent && state.testnet && state.visibleL2Control &&
          state.text.includes('Solana L2 Hub')) {
        writeStartupLog(startupLogPath, 'renderer-smoke', 'status', 'Packaged renderer smoke test passed: visible L2 UI rendered.');
        setImmediate(() => app.quit());
        return true;
      }
    } catch (error) {
      lastState = error.message;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  writeStartupLog(startupLogPath, 'renderer-smoke', 'error', `Packaged renderer smoke test failed: ${lastState}`);
  process.exitCode = 1;
  app.quit();
  return false;
}

async function startGame({
  startServer = () => import('../server/index.js'),
  fetchImpl = fetch,
  hostedServiceUrl = process.env.WORLD_TYCOON_SERVER_URL
} = {}) {
  const startupLogPath = process.env.NUMISTA_STARTUP_LOG || path.join(app.getPath('userData'), 'allinone-startup.log');
  process.env.WORLD_TYCOON_DESKTOP = '1';
  const isHostedMainnet = process.env.NUMISTA_ALL_IN_ONE === '1' &&
    process.env.WORLD_TYCOON_NETWORK_MODE === 'mainnet';
  let origin;
  let gameUrl;

  if (isHostedMainnet) {
    origin = configuredHostedGameUrl(hostedServiceUrl);
    writeStartupLog(startupLogPath, 'game-server', 'status', `Checking hosted game service at ${origin}.`);
    try {
      await waitForHostedService(origin, fetchImpl);
      writeStartupLog(startupLogPath, 'game-server', 'status', 'Hosted game service is ready.');
    } catch (error) {
      writeStartupLog(startupLogPath, 'game-server', 'error', error.stack || error.message);
      throw new Error(`Could not connect to the hosted game service: ${error.message}. See ${startupLogPath} for details.`);
    }
    gameUrl = origin;
  } else {
    const dataDir = process.env.NUMISTA_DATA_DIR || path.join(app.getPath('userData'), 'data');
    writeStartupLog(startupLogPath, 'game-server', 'status', 'Preparing local game data directory.');
    fs.mkdirSync(dataDir, { recursive: true });

    process.env.NUMISTA_DATA_DIR = dataDir;
    process.env.NUMISTA_NETWORK ||= 'testnet';
    process.env.NUMISTA_CHAIN_MODE ||= 'simulate';
    process.env.NUMISTA_SESSION_SECRET ||= crypto.randomBytes(32).toString('hex');
    process.env.PORT = String(await reservePort());

    origin = `http://127.0.0.1:${process.env.PORT}`;
    writeStartupLog(startupLogPath, 'game-server', 'status', `Starting Express server at ${origin}; waiting for readiness.`);
    try {
      await startServer();
      await waitForApi(origin, fetchImpl);
      writeStartupLog(startupLogPath, 'game-server', 'status', 'Express server is ready.');
    } catch (error) {
      writeStartupLog(startupLogPath, 'game-server', 'error', error.stack || error.message);
      throw new Error(`Game server failed to start: ${error.message}. See ${startupLogPath} for details.`);
    }
    gameUrl = process.env.WORLD_TYCOON_NETWORK_MODE === 'testnet'
      ? `${origin}/?network=testnet`
      : origin;
  }

  writeStartupLog(startupLogPath, 'game-window', 'status', `Creating game window for ${gameUrl}.`);
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: 'Worldtycoon',
    autoHideMenuBar: true,
    backgroundColor: '#0b0e14',
    show: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: true,
      ...(process.env.NUMISTA_ALL_IN_ONE === '1'
        ? { preload: path.join(__dirname, 'preload.cjs') }
        : {})
    }
  });

  if (process.env.NUMISTA_PACKAGED_SMOKE_TEST === '1') {
    window.webContents.on('console-message', (_event, ...details) => {
      writeStartupLog(startupLogPath, 'renderer-console', 'message', JSON.stringify(details));
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      writeStartupLog(startupLogPath, 'renderer', 'gone', JSON.stringify(details));
    });
    window.webContents.on('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
      writeStartupLog(startupLogPath, 'renderer', 'load-error',
        `mainFrame=${isMainFrame} code=${code} url=${validatedUrl}: ${description}`);
    });
  }

  if (process.env.NUMISTA_DEBUG === '1' || process.env.NODE_ENV === 'development') {
    window.webContents.openDevTools();
  }

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === origin) return;
    event.preventDefault();
    if (url.startsWith('https://')) shell.openExternal(url);
  });

  try {
    const readyToShow = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Game window did not become ready to show within 30 seconds.')), 30000);
      window.once('ready-to-show', () => {
        clearTimeout(timer);
        resolve();
      });
      window.webContents.once('did-fail-load', (_event, code, description, validatedUrl, isMainFrame) => {
        if (!isMainFrame) return;
        clearTimeout(timer);
        reject(new Error(`Game window failed to load ${validatedUrl} (${code}): ${description}`));
      });
    });
    writeStartupLog(startupLogPath, 'game-window', 'status', `Loading ${gameUrl}.`);
    await Promise.all([window.loadURL(gameUrl), readyToShow]);
    window.show();
    window.focus();
    writeStartupLog(startupLogPath, 'game-window', 'status', 'Game window shown and focused.');
    if (process.env.NUMISTA_PACKAGED_SMOKE_TEST === '1') {
      await smokeTestPackagedRenderer(window, startupLogPath);
    }
  } catch (error) {
    writeStartupLog(startupLogPath, 'game-window', 'error', error.stack || error.message);
    if (!window.isDestroyed()) window.destroy();
    throw new Error(`${error.message} See ${startupLogPath} for details.`);
  }
}

if (process.env.NUMISTA_ALL_IN_ONE !== '1') {
  app.whenReady().then(startGame).catch(error => {
    writeStartupLog(
      process.env.NUMISTA_STARTUP_LOG || path.join(app.getPath('userData'), 'allinone-startup.log'),
      'game-server', 'error', error.stack || error.message
    );
    dialog.showErrorBox('Worldtycoon could not start', error.message);
    app.quit();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

module.exports = { startGame };